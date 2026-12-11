"""Local native sprite inference on the same worker and persistent job state."""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import subprocess
import tempfile
import time
from pathlib import Path

from PIL import Image

from studio.config import Settings
from studio.db import Job, Setting, session_scope
from studio.inference.pixel_runner import ANIM_FILES, ANIMATION_CYCLE_FRAMES, CANVAS_FILES, CONTINUATION_FRAMES
from studio.jobqueue import finish, set_progress
from studio.media import ingest_output
from studio.model_manager.registry import ModelSpec, ParamSpec
from studio.pixel import PROJECT_PREFIX, PixelDocument, composite, pixel_job_key

log = logging.getLogger("studio.pixel")
NATIVE_MODELS = {"pixelsprite-canvas-v2": "canvas", "pixelsprite-animgpt": "anim"}
NATIVE_TEMPLATES = {f"pixel_{mode}" for mode in NATIVE_MODELS.values()}
CARDINAL_AZIMUTH = {"front": 0, "left": 90, "back": 180, "right": 270}
CONTINUATION_AZIMUTH = {**CARDINAL_AZIMUTH, "front-left": 45, "back-left": 135, "back-right": 225, "front-right": 315}
MOTIONS = {"view": 0, "walk": 1, "punch": 2}
RUNNER = Path(__file__).with_name("pixel_runner.py")


def pixel_root(settings: Settings) -> Path:
    return settings.models_path / "pixel-art"


def pixel_python(settings: Settings) -> Path:
    executable = Path("Scripts/python.exe") if os.name == "nt" else Path("bin/python")
    return settings.pixel_python or settings.data_dir / "runtime" / "pixelsprite" / ".venv" / executable


def pixel_ready(settings: Settings, mode: str) -> bool:
    folder = pixel_root(settings) / mode
    files = CANVAS_FILES if mode == "canvas" else ANIM_FILES
    return pixel_python(settings).is_file() and (folder / "installed.json").is_file() and all(
        (folder / name).is_file() for name in files
    )


def pixel_model(model_id: str) -> ModelSpec:
    mode = NATIVE_MODELS[model_id]
    params = {"size": ParamSpec(type="int", min=16, max=32, multiple_of=16)}
    if mode == "anim":
        params.update(azimuth=ParamSpec(type="int", min=0, max=315, multiple_of=45),
                      motion=ParamSpec(type="int", min=0, max=2))
    return ModelSpec(
        id=model_id, name="Canvas v2" if mode == "canvas" else "AnimGPT", kind="image",
        version="native RGBA", provider="pixelsprite", license="CC BY-NC 4.0",
        license_url="https://creativecommons.org/licenses/by-nc/4.0/",
        description="Native pixel art", quantization="FP32", files=[], tasks=["text_to_image"],
        templates={"text_to_image": f"pixel_{mode}"}, params=params,
    )


def setup(settings: Settings, mode: str) -> int:
    python = pixel_python(settings)
    if not python.is_file():
        raise RuntimeError(f"Pixel runtime Python was not found at {python}. See docs/PIXEL_ART_STUDIO.md")
    print("Installing Canvas v2 and AnimGPT from Hugging Face (CC BY-NC 4.0)", flush=True)
    return subprocess.run([str(python), "-u", str(RUNNER), "install", str(pixel_root(settings)), mode],
                          check=False).returncode


def _references(job: Job, stage: Path) -> None:
    context = job.params["_pixel"]
    with session_scope() as db:
        if context.get("continuation"):
            link = db.get(Setting, pixel_job_key(context["project_id"], job.id))
            if link is None or not link.value.get("reference_rgba"):
                raise ValueError("The selected sprite frame is unavailable")
            size = job.params["size"]
            Image.frombytes("RGBA", (size, size), base64.b64decode(link.value["reference_rgba"], validate=True)).save(
                stage / "master.png", "PNG",
            )
            return
        row = db.get(Setting, f"{PROJECT_PREFIX}{context['project_id']}")
        if row is None:
            raise ValueError("The job's pixel project no longer exists")
        assets = {a.id: a for a in PixelDocument.model_validate(row.value["document"]).assets}
    for field, filename in (("master_id", "master.png"), ("reference_id", "approved-view.png")):
        key = context.get(field)
        if key is None and field == "reference_id":
            continue
        asset = assets.get(key)
        if asset is None or not asset.approved:
            raise ValueError("The approved sprite reference is unavailable")
        composite(asset, asset.frames[0]).save(stage / filename, "PNG")


def _frames(stage: Path) -> list[Path]:
    return sorted(stage.glob("frame-*.png"))


async def run_pixel_job(settings: Settings, job: Job) -> None:
    mode = NATIVE_MODELS[job.model_id]
    if not pixel_ready(settings, mode):
        with session_scope() as db:
            finish(db, job.id, "failed", error_code="model_not_installed",
                   error_message="Run python -m studio.model_manager pixel-download on the Studio PC")
        return
    continuation = bool(job.params.get("_pixel", {}).get("continuation"))
    num_frames = 1
    if mode == "anim" and job.params["motion"]:
        num_frames = CONTINUATION_FRAMES if continuation else ANIMATION_CYCLE_FRAMES
    started = time.monotonic()
    scratch = settings.media_path / "tmp"
    scratch.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="pixel-", dir=scratch) as temp:
        stage = Path(temp)
        try:
            if mode == "anim":
                _references(job, stage)
            params = {k: v for k, v in job.params.items() if k != "_pixel"}
            if continuation:
                params["continue_from_reference"] = True
            (stage / "input.json").write_text(json.dumps(params), encoding="utf-8")
            with session_scope() as db:
                set_progress(db, job.id, stage="loading_model")
            proc = await asyncio.create_subprocess_exec(
                str(pixel_python(settings)), "-u", str(RUNNER), mode, str(pixel_root(settings)), str(stage),
                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
            )
            wait = asyncio.create_task(proc.communicate())
            last_count = -1
            try:
                while not wait.done():
                    await asyncio.sleep(0.5)
                    count = len(await asyncio.to_thread(_frames, stage))
                    with session_scope() as db:
                        current = db.get(Job, job.id)
                        if current and current.cancel_requested:
                            if proc.returncode is None:
                                proc.kill()
                            await wait
                            finish(db, job.id, "cancelled")
                            return
                        if count != last_count and count:
                            set_progress(db, job.id, stage="generating", progress=count / num_frames,
                                         step=count, total_steps=num_frames)
                    last_count = count
                    if time.monotonic() - started > 1800:
                        raise TimeoutError("Pixel inference exceeded 30 minutes")
                _, error = await wait
            finally:
                if proc.returncode is None:
                    proc.kill()
                    await wait
            if proc.returncode != 0:
                log.warning("Native pixel runtime returned exit code %s on %s", proc.returncode, job.id)
                tail = error.decode("utf-8", errors="replace").strip().splitlines()[-1:]
                raise ValueError(f"Native model failed. {' '.join(tail)[:180]}")
            stats = json.loads((stage / "stats.json").read_text("utf-8"))
            paths = await asyncio.to_thread(_frames, stage)
            if len(paths) != num_frames:
                raise ValueError(f"Model returned {len(paths)} frames, expected {num_frames}")
            distinct_pixels: set[bytes] = set()
            for path in paths:
                with Image.open(path) as frame:
                    if frame.mode != "RGBA" or frame.size != (params["size"], params["size"]):
                        raise ValueError("Model output did not match the native RGBA canvas")
                    if continuation:
                        if frame.getchannel("A").getbbox() is None:
                            raise ValueError("AnimGPT returned a blank frame. Retry or use a clearer sprite reference.")
                        distinct_pixels.add(frame.tobytes())
            if continuation and len(distinct_pixels) < 2:
                raise ValueError("AnimGPT returned a still image. Retry or choose another reference pose.")
            with session_scope() as db:
                set_progress(db, job.id, stage="saving")
                kept = [ingest_output(db, path, "image", job_id=job.id, model_id=job.model_id, prompt=params["prompt"],
                                      source_media_ids=[], meta={**stats, "pixel_frame": i}).id
                        for i, path in enumerate(paths)]
                finish(db, job.id, "completed", result_media_ids=kept,
                       timings={"total": round(time.monotonic() - started, 3)})
        except (OSError, ValueError, KeyError) as e:
            with session_scope() as db:
                finish(db, job.id, "failed", error_code="pixel_inference_failed", error_message=str(e)[:300])
