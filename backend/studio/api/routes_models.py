"""Model registry, capabilities, benchmarks, downloads, load/unload."""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from studio.api.deps import current_device, get_db
from studio.api.downloads import download_dict, manager
from studio.api.errors import ApiError
from studio.api.routes_system import worker_status
from studio.api.schemas import (
    ERROR_RESPONSES,
    BenchmarkList,
    Capabilities,
    DownloadList,
    DownloadOut,
    DownloadStarted,
    JobRef,
    ModelList,
    ModelOut,
    Ok,
    RemovedFiles,
    Requested,
)
from studio.auth import audit
from studio.config import REPO_ROOT, get_settings
from studio.db import Device, Download, Job, get_setting, set_setting
from studio.extend import overlap_for
from studio.inference.templates import load_template
from studio.jobqueue import TASK_INPUTS, enqueue, job_dict
from studio.model_manager.downloader import DownloadError, file_status, missing_bytes
from studio.model_manager.registry import get_registry

router = APIRouter(prefix="/api/v1", tags=["models"], responses=ERROR_RESPONSES)


def _bench(model_id: str) -> list[dict[str, Any]]:
    p = REPO_ROOT / "benchmarks" / "results.json"
    if not p.exists():
        return []
    rows = json.loads(p.read_text("utf-8"))
    return [{k: r.get(k) for k in ("case", "preset", "params", "cold_start", "start_state", "ok", "total_s",
                                    "stage_s", "telemetry", "timestamp", "error")}
            for r in rows if r.get("model") == model_id]


def model_dict(model_id: str, db: Session, detail: bool = False) -> dict[str, Any]:
    reg, s = get_registry(), get_settings()
    m = reg.model(model_id)
    files = reg.files_for(model_id)
    states = {f.filename: file_status(reg, f, s.models_path) for f in files}
    installed = all(v in ("verified", "present") for v in states.values())
    defaults = {k for k, v in reg.defaults.items() if v == model_id}
    user_default = get_setting(db, f"default_model_{m.kind}", None)
    w = worker_status(db)
    # Pipelines built from the same files (Qwen-Image 2.1 and its Fix, Change and Extract clothes; LTX fast and
    # best) share one copy in GPU memory, so all of them are "in memory" when any one of them is loaded.
    last = w.get("last_model")
    resident = bool(w.get("online") and w.get("models_resident") and last in reg.models
                    and set(reg.model(last).files) == set(m.files))
    dl = db.scalar(select(Download).where(Download.model_id == model_id).order_by(Download.created_at.desc()))
    out: dict[str, Any] = {
        "id": m.id, "name": m.name, "kind": m.kind, "version": m.version, "provider": m.provider,
        "license": m.license, "license_url": m.license_url, "description": m.description,
        "quantization": m.quantization, "tasks": m.tasks,
        "installed": installed,
        "resident": resident,
        "is_default": (user_default == m.id) if user_default else bool(defaults & {m.kind}),
        "registry_defaults": sorted(defaults),
        "download_bytes": sum(f.size for f in files),
        "missing_bytes": missing_bytes(reg, files, s.models_path),
        "download": download_dict(dl) if dl else None,
        # Static registry data; clients build the Create form from it, so the list carries it too.
        "capabilities": capabilities(model_id),
    }
    if detail:
        out["files"] = [{"name": f.filename, "dest": f.dest, "bytes": f.size, "sha256": f.sha256,
                         "status": states[f.filename], "source": reg.sources[f.source].repo,
                         "revision": reg.sources[f.source].revision} for f in files]
    return out


# Input images each task takes, in order (try_on: the person, then the clothes).
INPUT_IMAGES = {t: most for t, (kind, _, most) in TASK_INPUTS.items() if kind == "image"}
# Pipelines with their own button or screen (and the film's steps): never the default for plain generation.
SPECIAL_TASKS = {"image_fix", "video_extend", "video_to_video", "try_on", "extract_clothes", "image_expand",
                 "describe_image",
                 "storyboard", "scene_keyframe", "prompt_expand", "shot_plan", "shot_check", "persona_look",
                 "persona_write", "persona_write_safe", "persona_shot", "dreamer_load", "dreamer_chat"}


def capabilities(model_id: str) -> dict[str, Any]:
    m = get_registry().model(model_id)
    return {
        "model_id": m.id, "kind": m.kind, "tasks": {
            t: {"params": {k: v.model_dump(exclude_none=True) for k, v in m.params_for(t).items()},
                "needs_input_image": INPUT_IMAGES.get(t, 0) > 0,
                "needs_input_video": t in ("video_extend", "video_to_video"),
                "input_images": INPUT_IMAGES.get(t, 0),
                "overlap_frames": overlap_for(load_template(m.templates[t]).bindings) if t == "video_extend" else None}
            for t in m.tasks
        },
        "supports_negative_prompt": m.supports_negative_prompt,
        "presets": m.presets,
        # Honest capability flags: only what the installed workflows actually do.
        "features": {
            "seed": True, "batch": "batch_size" in m.params, "lora": False, "controlnet": False,
            "camera_control": "prompt_only" if m.kind == "video" else None,
            "audio": False, "first_last_frame": False,
        },
    }


@router.get("/models", response_model=ModelList)
def list_models(db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    reg = get_registry()
    return {"items": [model_dict(mid, db) for mid in reg.models], "defaults": reg.defaults}


@router.get("/models/{model_id}", response_model=ModelOut)
def get_model(model_id: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    _check(model_id)
    return model_dict(model_id, db, detail=True)


@router.get("/models/{model_id}/capabilities", response_model=Capabilities)
def get_capabilities(model_id: str, _: Device = Depends(current_device)) -> dict:
    _check(model_id)
    return capabilities(model_id)


@router.get("/models/{model_id}/benchmarks", response_model=BenchmarkList)
def get_benchmarks(model_id: str, _: Device = Depends(current_device)) -> dict:
    _check(model_id)
    return {"items": _bench(model_id)}


class DownloadBody(BaseModel):
    confirm: bool = False


@router.post("/models/{model_id}/download", status_code=202, response_model=DownloadStarted)
def start_download(model_id: str, body: DownloadBody, db: Session = Depends(get_db),
                   dev: Device = Depends(current_device)) -> dict:
    _check(model_id)
    reg, s = get_registry(), get_settings()
    need = missing_bytes(reg, reg.files_for(model_id), s.models_path)
    if not body.confirm:
        raise ApiError("confirmation_required", "Confirm the download size and license first", 409,
                       {"download_bytes": need, "license": reg.model(model_id).license,
                        "license_url": reg.model(model_id).license_url})
    try:
        did = manager.start(model_id)
    except DownloadError as e:
        raise ApiError("insufficient_disk_space", str(e), 507) from e
    audit(db, "model.download", device_id=dev.id, target=model_id, bytes=need)
    return {"download_id": did}


@router.post("/models/{model_id}/load", status_code=202, response_model=JobRef)
def load(model_id: str, db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> dict:
    """Warm up a model by running a minimal real generation (outputs discarded), so the next job
    starts without load time. Only text-to-image models can be warmed without an input image."""
    _check(model_id)
    m = get_registry().model(model_id)
    if "text_to_image" not in m.tasks and "text_to_video" not in m.tasks:
        raise ApiError("not_supported", "this model loads on first use (it needs an input image)", 409)
    task = "text_to_image" if "text_to_image" in m.tasks else "text_to_video"
    params = {"prompt": "warm-up", "seed": 1}
    for k in ("width", "height"):
        if k in m.params:
            params[k] = int(m.params[k].min)
    if "frames" in m.params:
        params["frames"] = int(m.params["frames"].min)
    if "steps" in m.params:
        params["steps"] = int(m.params["steps"].min)
    job, _ = enqueue(db, device_id=dev.id, task=task, model_id=model_id, params=params, priority=50)
    job.kind = "warmup"
    return {"job": job_dict(job)}


@router.post("/models/{model_id}/unload", response_model=Requested)
def unload(model_id: str, db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> dict:
    _check(model_id)
    import datetime as dt

    set_setting(db, "unload_requested", dt.datetime.now(dt.UTC).isoformat())
    audit(db, "model.unload", device_id=dev.id, target=model_id)
    return {"requested": True, "note": "Models are unloaded when the worker is idle."}


@router.post("/models/{model_id}/default", response_model=ModelOut)
def set_default(model_id: str, db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> dict:
    _check(model_id)
    m = get_registry().model(model_id)
    if not set(m.tasks) - SPECIAL_TASKS:
        raise ApiError("not_supported", "the image-fix pipeline can't be the default generation model", 409)
    set_setting(db, f"default_model_{m.kind}", model_id)
    return model_dict(model_id, db)


@router.delete("/models/{model_id}", response_model=RemovedFiles)
def remove(model_id: str, db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> dict:
    """Delete this model's weight files, keeping files shared with other installed models."""
    _check(model_id)
    reg, s = get_registry(), get_settings()
    if db.scalar(select(Job).where(Job.model_id == model_id, Job.status.notin_(
            ("completed", "failed", "cancelled", "interrupted")))):
        raise ApiError("model_in_use", "this model has queued or running jobs", 409)
    shared = {fid for mid, mm in reg.models.items() if mid != model_id for fid in mm.files}
    removed = []
    for f in reg.files_for(model_id):
        if f.id in shared:
            continue
        p = reg.local_path(f, s.models_path)
        if p.exists():
            p.unlink()
            removed.append(f.filename)
    audit(db, "model.removed", device_id=dev.id, target=model_id, files=removed)
    return {"removed_files": removed}


@router.get("/downloads", response_model=DownloadList)
def downloads(db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    rows = db.scalars(select(Download).order_by(Download.created_at.desc()).limit(50)).all()
    return {"items": [download_dict(d) for d in rows]}


@router.get("/downloads/{did}", response_model=DownloadOut)
def get_download(did: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    d = db.get(Download, did)
    if not d:
        raise ApiError("not_found", "download not found", 404)
    return download_dict(d)


@router.post("/downloads/{did}/cancel", response_model=Ok)
def cancel_download(did: str, _: Device = Depends(current_device)) -> dict:
    manager.cancel(did)
    return {"ok": True}


@router.post("/downloads/{did}/pause", response_model=Ok)
def pause_download(did: str, _: Device = Depends(current_device)) -> dict:
    manager.pause(did)
    return {"ok": True}


@router.post("/downloads/{did}/resume", response_model=Ok)
def resume_download(did: str, _: Device = Depends(current_device)) -> dict:
    manager.resume(did)
    return {"ok": True}


def _check(model_id: str) -> None:
    try:
        get_registry().model(model_id)
    except KeyError:
        raise ApiError("unknown_model", f"unknown model {model_id!r}", 404) from None
