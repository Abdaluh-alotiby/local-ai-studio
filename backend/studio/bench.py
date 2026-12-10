"""Real-inference benchmark runner.

    python -m studio.bench --case zimage-balanced --case wan5b-i2v-draft

For each case it runs the real workflow on the GPU through ComfyUI and records, from actual
measurements only:

* wall time per stage (from ComfyUI execution events) and total time
* "unloaded" (all models freed from VRAM first) vs "warm" (models resident) runs, each with a fresh
  seed so ComfyUI's output cache cannot serve a result; a run with no observed sampler steps is
  recorded as failed (``no_execution_observed``)
* device VRAM peak and idle baseline (NVML, 10 Hz), GPU utilization/power/temperature
* system RAM peak and ComfyUI process-tree RSS peak
* output verification: image size via Pillow, video codec/resolution/frame count via ffprobe

Samples are copied to ``benchmarks/samples/`` and results appended to
``benchmarks/results.json``; ``benchmarks/results.md`` is regenerated from that file.
"""

from __future__ import annotations

import argparse
import asyncio
import datetime as dt
import json
import platform
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

from PIL import Image

from studio.config import REPO_ROOT, get_settings
from studio.inference.base import OutOfMemory, ProgressEvent, RunRequest
from studio.inference.comfyui import ComfyRuntime, ComfyUIProvider
from studio.inference.templates import build_graph, resolve_params, template_for
from studio.model_manager.downloader import file_status
from studio.model_manager.registry import get_registry
from studio.monitoring.gpu import PeakSampler, gpu_snapshot, memory_snapshot

BENCH_DIR = REPO_ROOT / "benchmarks"
SAMPLES = BENCH_DIR / "samples"
INPUTS = BENCH_DIR / "inputs"

PROMPT_IMG = (
    "A cinematic photograph of an elderly fisherman mending a red net on a wooden pier at golden hour, "
    "weathered hands, soft rim light, shallow depth of field, harbor boats in the background, 50mm lens"
)
PROMPT_TEXT = (
    'A vintage travel poster for a coffee festival. Large bold headline "SUNSET COFFEE FESTIVAL", below it '
    '"Old Harbor · 12-14 June", and at the bottom small text "Live music · Free tasting". An illustrated brass '
    "coffee pot pouring into a small cup against an orange and teal sunset, clean flat shapes, centered layout"
)
PROMPT_VID = (
    "The fisherman pulls the red net slowly through his hands, gentle sea breeze moving his hair, "
    "water shimmering behind him, the camera slowly pushes in, natural motion, cinematic"
)

CASES: dict[str, dict[str, Any]] = {
    "zimage-draft": {"model": "z-image-turbo", "task": "text_to_image", "preset": "draft", "prompt": PROMPT_IMG},
    "zimage-balanced": {"model": "z-image-turbo", "task": "text_to_image", "preset": "balanced", "prompt": PROMPT_IMG},
    "zimage-high": {"model": "z-image-turbo", "task": "text_to_image", "preset": "high", "prompt": PROMPT_IMG},
    "zimage-ultra": {"model": "z-image-turbo", "task": "text_to_image", "preset": "ultra", "prompt": PROMPT_IMG},
    "zimage-i2i": {"model": "z-image-turbo", "task": "image_to_image", "preset": "balanced",
                   "prompt": PROMPT_IMG + ", oil painting style", "input": "sample_image"},
    "wan5b-i2v-draft": {"model": "wan2.2-ti2v-5b", "task": "image_to_video", "preset": "draft",
                        "prompt": PROMPT_VID, "input": "sample_image"},
    "wan5b-i2v-balanced": {"model": "wan2.2-ti2v-5b", "task": "image_to_video", "preset": "balanced",
                           "prompt": PROMPT_VID, "input": "sample_image"},
    "wan14b-i2v-draft": {"model": "wan2.2-i2v-14b", "task": "image_to_video", "preset": "draft",
                         "prompt": PROMPT_VID, "input": "sample_image"},
    "wan14b-i2v-balanced": {"model": "wan2.2-i2v-14b", "task": "image_to_video", "preset": "balanced",
                            "prompt": PROMPT_VID, "input": "sample_image"},
    "ltx23-t2v-draft": {"model": "ltx-2.3", "task": "text_to_video", "preset": "draft", "prompt": PROMPT_VID},
    "ltx23-t2v-balanced": {"model": "ltx-2.3", "task": "text_to_video", "preset": "balanced", "prompt": PROMPT_VID},
    "ltx25-t2v-draft": {"model": "ltx-2.5", "task": "text_to_video", "preset": "draft", "prompt": PROMPT_VID},
    "ltx25-t2v-balanced": {"model": "ltx-2.5", "task": "text_to_video", "preset": "balanced", "prompt": PROMPT_VID},
    "ltx25-i2v-balanced": {"model": "ltx-2.5", "task": "image_to_video", "preset": "balanced",
                           "prompt": PROMPT_VID, "input": "sample_image"},
    "ltx25hq-t2v-balanced": {"model": "ltx-2.5-hq", "task": "text_to_video", "preset": "balanced",
                             "prompt": PROMPT_VID},
    "ltx25hq-i2v-balanced": {"model": "ltx-2.5-hq", "task": "image_to_video", "preset": "balanced",
                             "prompt": PROMPT_VID, "input": "sample_image"},
    "h3-t2v-balanced": {"model": "minimax-h3", "task": "text_to_video", "preset": "balanced", "prompt": PROMPT_VID},
    "h3turbo-t2v-balanced": {"model": "minimax-h3-turbo", "task": "text_to_video", "preset": "balanced",
                             "prompt": PROMPT_VID},
    "fix-balanced": {"model": "qwen-image-2.1-fix", "task": "image_fix", "preset": "balanced", "prompt": "",
                     "input": "sample_image"},
    # The three large image models side by side: the same photo prompt, then a poster with words in it.
    "qwen21-balanced": {"model": "qwen-image-2.1", "task": "text_to_image", "preset": "balanced", "prompt": PROMPT_IMG},
    "qwen21-text": {"model": "qwen-image-2.1", "task": "text_to_image", "preset": "balanced", "prompt": PROMPT_TEXT},
    "ming-balanced": {"model": "ming-image-0.2", "task": "text_to_image", "preset": "balanced", "prompt": PROMPT_IMG},
    "ming-high": {"model": "ming-image-0.2", "task": "text_to_image", "preset": "high", "prompt": PROMPT_IMG},
    "ming-text": {"model": "ming-image-0.2", "task": "text_to_image", "preset": "balanced", "prompt": PROMPT_TEXT},
    "h3img-balanced": {"model": "minimax-h3-image", "task": "text_to_image", "preset": "balanced",
                       "prompt": PROMPT_IMG},
    "h3img-high": {"model": "minimax-h3-image", "task": "text_to_image", "preset": "high", "prompt": PROMPT_IMG},
    "h3img-text": {"model": "minimax-h3-image", "task": "text_to_image", "preset": "balanced", "prompt": PROMPT_TEXT},
}


def environment() -> dict[str, Any]:
    g = gpu_snapshot()
    s = get_settings()
    torch_ver = subprocess.run(
        [str(ComfyRuntime(s).python), "-c", "import torch;print(torch.__version__, torch.version.cuda)"],
        capture_output=True, text=True, check=False,
    ).stdout.strip()
    return {
        "gpu": g.name, "driver": g.driver, "cuda_driver": g.cuda_driver, "vram_total_mb": g.mem_total_mb,
        "power_limit_w": g.power_limit_w, "torch": torch_ver, "os": platform.platform(),
        "cpu": platform.processor(), "ram_total_mb": memory_snapshot()["total_mb"],
    }


def probe_video(p: Path) -> dict[str, Any]:
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-count_frames",
         "-show_entries", "stream=codec_name,pix_fmt,width,height,nb_read_frames,r_frame_rate:format=duration",
         "-of", "json", str(p)],
        capture_output=True, text=True, check=True,
    )
    j = json.loads(r.stdout)
    st = j["streams"][0]
    num, den = st["r_frame_rate"].split("/")
    return {
        "codec": st["codec_name"], "pix_fmt": st["pix_fmt"], "width": st["width"], "height": st["height"],
        "frames": int(st["nb_read_frames"]), "fps": round(int(num) / int(den), 3),
        "duration_s": round(float(j["format"]["duration"]), 3),
    }


async def run_case(name: str, case: dict[str, Any], cold: bool, provider: ComfyUIProvider,
                   runtime: ComfyRuntime, input_ref: str | None) -> dict[str, Any]:
    reg = get_registry()
    model = reg.model(case["model"])
    # A different seed on every run: ComfyUI caches node outputs, so an identical graph would
    # "complete" instantly without touching the GPU and produce a fake timing.
    raw = {"prompt": case["prompt"], "seed": 424242 + (time.time_ns() // 1000) % 1_000_000}
    params = resolve_params(model, case["task"], raw, case.get("preset"))
    tpl = template_for(model.id, case["task"])
    params["filename_prefix"] = f"bench/{name}"
    if input_ref:
        params["input_image"] = input_ref
    graph = build_graph(tpl, params)

    if cold:
        await provider.free_memory(unload_models=True)
        await asyncio.sleep(2)

    stages: dict[str, float] = {}
    last = {"stage": None, "t": time.monotonic()}
    steps_seen: list[tuple[int, int]] = []

    async def on_progress(ev: ProgressEvent) -> None:
        now = time.monotonic()
        if ev.preview_jpeg:
            return
        if ev.stage != last["stage"]:
            if last["stage"]:
                stages[last["stage"]] = stages.get(last["stage"], 0) + now - last["t"]
            last["stage"], last["t"] = ev.stage, now
        if ev.step is not None and ev.total_steps:
            steps_seen.append((ev.step, ev.total_steps))

    req = RunRequest(job_id=f"bench-{name}-{time.time_ns()}", template_id=tpl.id, graph=graph,
                     sampler_nodes=tpl.progress["sampler_nodes"], output_node=tpl.output["node"],
                     output_kind=tpl.output["kind"])
    t0 = time.monotonic()
    error = None
    outputs = []
    with PeakSampler(interval=0.1, pid=runtime.pid()) as sampler:
        try:
            outputs = await provider.run(req, on_progress)
        except OutOfMemory as e:
            error = {"code": "out_of_memory", "detail": e.detail}
        except Exception as e:  # noqa: BLE001 - recorded in the report, never hidden
            error = {"code": type(e).__name__, "message": str(e), "detail": getattr(e, "detail", None)}
    total = time.monotonic() - t0
    if last["stage"]:
        stages[last["stage"]] = stages.get(last["stage"], 0) + time.monotonic() - last["t"]
    if error is None and not steps_seen:
        error = {"code": "no_execution_observed",
                 "message": "no sampler steps were reported; ComfyUI likely served a cached result"}
    # "unloaded": all models freed from VRAM before the run (weights may still be in the Windows
    # file cache, so this is not a from-disk cold start). "warm": models already resident.
    start_state = "unloaded" if cold else "warm"

    result: dict[str, Any] = {
        "case": name, "model": model.id, "model_version": model.version, "quantization": model.quantization,
        "task": case["task"], "preset": case.get("preset"), "template": f"{tpl.id}@v{tpl.version}",
        "params": {k: v for k, v in params.items() if k not in ("prompt", "negative_prompt", "filename_prefix")},
        "cold_start": cold, "start_state": start_state, "seed": params["seed"], "ok": error is None, "error": error,
        "total_s": round(total, 2), "stage_s": {k: round(v, 2) for k, v in stages.items()},
        "sampler_steps_observed": len(steps_seen),
        "telemetry": sampler.peaks.as_dict(),
        "timestamp": dt.datetime.now(dt.UTC).isoformat(timespec="seconds"),
    }
    if outputs:
        SAMPLES.mkdir(parents=True, exist_ok=True)
        saved = []
        for i, o in enumerate(outputs):
            dest = SAMPLES / f"{name}{'-cold' if cold else ''}{f'-{i}' if i else ''}{o.path.suffix}"
            shutil.copy2(o.path, dest)
            info: dict[str, Any] = {"file": dest.relative_to(REPO_ROOT).as_posix(), "bytes": dest.stat().st_size}
            if o.kind == "image":
                with Image.open(dest) as im:
                    info.update(width=im.width, height=im.height, mode=im.mode)
            else:
                info.update(probe_video(dest))
            saved.append(info)
        result["outputs"] = saved
        if model.kind == "video" and saved:
            v = saved[0]
            if v["frames"] != params["frames"] or (v["width"], v["height"]) != (params["width"], params["height"]):
                result["verification_warning"] = (
                    f"expected {params['width']}x{params['height']}x{params['frames']}, "
                    f"got {v['width']}x{v['height']}x{v['frames']}"
                )
    return result


def write_markdown(results: list[dict[str, Any]], env: dict[str, Any]) -> None:
    lines = [
        "# Benchmark results",
        "",
        "Measured on real hardware by `python -m studio.bench`. Every number below is a measurement;",
        "nothing is estimated. VRAM is device-wide (NVML cannot attribute VRAM per process on Windows),",
        "so the idle baseline is listed too. Cold runs unload all models first.",
        "",
        "## Environment",
        "",
        *[f"- **{k}**: {v}" for k, v in env.items()],
        "",
        "## Results",
        "",
        "Start: `unloaded` = every model freed from VRAM before the run (weights may still be in the "
        "Windows file cache); `warm` = models already resident. Each run uses a fresh seed.",
        "",
        "| Case | Model | Res × frames | Steps | Start | Total s | Generate s | Peak VRAM MB (baseline) | "
        "Peak sys RAM MB | ComfyUI RSS MB | Peak W | Max °C | Output |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for r in results:
        t, p = r["telemetry"], r["params"]
        res = f"{p.get('width')}×{p.get('height')}" + (f"×{p['frames']}" if "frames" in p else "")
        out = (r.get("outputs") or [{}])[0]
        status = out.get("file", "") if r["ok"] else f"FAILED: {r['error'].get('code')}"
        lines.append(
            f"| {r['case']} | {r['model']} | {res} | {p.get('steps', '')} | "
            f"{r.get('start_state') or ('unloaded' if r['cold_start'] else 'warm')} | "
            f"{r['total_s']} | {r['stage_s'].get('generating', '')} | "
            f"{t.get('vram_peak_mb')} ({t.get('vram_baseline_mb')}) | "
            f"{t.get('sys_ram_used_peak_mb')} | {t.get('proc_rss_peak_mb')} | {t.get('power_peak_w')} | "
            f"{t.get('temp_peak_c')} | {status} |"
        )
    lines += ["", "Full per-stage timings and telemetry are in `results.json`.", ""]
    (BENCH_DIR / "results.md").write_text("\n".join(lines), encoding="utf-8")


async def main_async(case_names: list[str], warm: bool) -> int:
    s = get_settings()
    s.ensure_dirs()
    reg = get_registry()
    runtime = ComfyRuntime(s)
    await runtime.ensure_running()
    provider = ComfyUIProvider(s)
    env = environment()

    results_path = BENCH_DIR / "results.json"
    results: list[dict[str, Any]] = json.loads(results_path.read_text("utf-8")) if results_path.exists() else []

    input_ref = None
    sample_src = SAMPLES / "zimage-balanced.png"
    for name in case_names:
        case = CASES[name]
        missing = [f.filename for f in reg.files_for(case["model"])
                   if file_status(reg, f, s.models_path) not in ("verified", "present")]
        if missing:
            print(f"SKIP {name}: model files not downloaded: {missing}")
            continue
        if case.get("input") == "sample_image":
            src = sample_src if sample_src.exists() else (INPUTS / "sample.png")
            if not src.exists():
                print(f"SKIP {name}: needs an input image; run zimage-balanced first")
                continue
            input_ref = await provider.upload_input(src)
        runs = [True, False] if warm else [True]
        for cold in runs:
            print(f"RUN  {name} ({'unloaded' if cold else 'warm'}) ...", flush=True)
            r = await run_case(name, case, cold, provider, runtime, input_ref if case.get("input") else None)
            r["environment"] = env
            results.append(r)
            t = r["telemetry"]
            print(f"     ok={r['ok']} total={r['total_s']}s stages={r['stage_s']} "
                  f"vram_peak={t.get('vram_peak_mb')}MB ram_peak={t.get('sys_ram_used_peak_mb')}MB "
                  f"err={r['error']}", flush=True)
            results_path.write_text(json.dumps(results, indent=2), encoding="utf-8")
            write_markdown(results, env)
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(prog="studio.bench")
    ap.add_argument("--case", action="append", choices=sorted(CASES), required=True)
    ap.add_argument("--warm", action="store_true", help="also run each case a second time with models loaded")
    args = ap.parse_args()
    return asyncio.run(main_async(args.case, args.warm))


if __name__ == "__main__":
    sys.exit(main())
