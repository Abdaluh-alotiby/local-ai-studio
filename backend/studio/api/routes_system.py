"""System status, telemetry and server controls."""

from __future__ import annotations

import datetime as dt
import platform
import re

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from studio import __version__
from studio.api.deps import current_device, get_db
from studio.api.schemas import (
    ERROR_RESPONSES,
    Gpu,
    Health,
    Logs,
    Memory,
    Paused,
    Requested,
    ServerSettings,
    ServerSettingsPatch,
    StorageEntry,
    SystemInfo,
    Version,
)
from studio.auth import audit
from studio.config import get_settings
from studio.db import Device, Job, get_setting, set_setting
from studio.inference.comfyui import ComfyUIProvider
from studio.jobqueue import ACTIVE, emit
from studio.monitoring.gpu import gpu_snapshot, memory_snapshot, storage_snapshot

router = APIRouter(prefix="/api/v1", tags=["system"], responses=ERROR_RESPONSES)
SECRET_PATTERNS = [
    (re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._~+/=-]+"), r"\1[REDACTED]"),
    (re.compile(r"(?i)(token|authorization|password|secret|hf_[a-z]*)([\"'=: ]+)[^\s\"',]+"), r"\1\2[REDACTED]"),
    (re.compile(r"hf_[A-Za-z0-9]{20,}"), "[REDACTED]"),
]


def worker_status(db: Session) -> dict:
    hb = get_setting(db, "worker_heartbeat", None)
    if not hb:
        return {"online": False}
    age = (dt.datetime.now(dt.UTC) - dt.datetime.fromisoformat(hb["at"])).total_seconds()
    return {**hb, "online": age < 20, "heartbeat_age_s": round(age, 1)}


def queue_summary(db: Session) -> dict:
    counts = dict(db.execute(select(Job.status, func.count()).group_by(Job.status)).all())
    return {
        "queued": counts.get("queued", 0),
        "running": sum(counts.get(s, 0) for s in ACTIVE),
        "paused": bool(get_setting(db, "queue_paused", False)),
    }


@router.get("/health", response_model=Health)
def health() -> dict:
    """Unauthenticated liveness check. Reveals nothing but the API version."""
    return {"status": "ok", "version": __version__}


@router.get("/system/version", response_model=Version)
def version(_: Device = Depends(current_device)) -> dict:
    return {"api": __version__, "api_versions": ["v1"], "python": platform.python_version()}


@router.get("/system/info", response_model=SystemInfo)
async def info(db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    comfy = await ComfyUIProvider().health()
    return {
        "server": {"version": __version__, "hostname": platform.node(), "os": platform.platform(),
                   "cpu": platform.processor()},
        "gpu": gpu_snapshot().__dict__, "memory": memory_snapshot(),
        "worker": worker_status(db), "inference": {"comfyui": comfy}, "queue": queue_summary(db),
    }


@router.get("/system/gpu", response_model=Gpu)
def gpu(_: Device = Depends(current_device)) -> dict:
    return gpu_snapshot().__dict__


@router.get("/system/memory", response_model=Memory)
def memory(_: Device = Depends(current_device)) -> dict:
    return memory_snapshot()


@router.get("/system/storage", response_model=dict[str, StorageEntry])
def storage(_: Device = Depends(current_device)) -> dict:
    s = get_settings()
    return storage_snapshot({"models": s.models_path, "media": s.media_path, "database": s.database_path.parent})


@router.post("/system/queue/pause", response_model=Paused)
def pause_queue(db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> dict:
    set_setting(db, "queue_paused", True)
    emit(db, "jobs", "queue.paused")
    audit(db, "queue.paused", device_id=dev.id)
    return {"paused": True}


@router.post("/system/queue/resume", response_model=Paused)
def resume_queue(db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> dict:
    set_setting(db, "queue_paused", False)
    emit(db, "jobs", "queue.resumed")
    audit(db, "queue.resumed", device_id=dev.id)
    return {"paused": False}


@router.post("/system/unload", response_model=Requested)
def unload(db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> dict:
    """Ask the worker to unload all models and free VRAM when it is idle."""
    set_setting(db, "unload_requested", dt.datetime.now(dt.UTC).isoformat())
    audit(db, "models.unload_requested", device_id=dev.id)
    return {"requested": True}


@router.get("/system/settings", response_model=ServerSettings)
def get_server_settings(db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    return {"idle_unload_minutes": get_setting(db, "idle_unload_minutes", 10),
            "queue_paused": bool(get_setting(db, "queue_paused", False))}


@router.patch("/system/settings", response_model=ServerSettings)
def patch_server_settings(body: ServerSettingsPatch, db: Session = Depends(get_db),
                          dev: Device = Depends(current_device)) -> dict:
    changed = body.model_dump(exclude_none=True)
    if "idle_unload_minutes" in changed:
        set_setting(db, "idle_unload_minutes", changed["idle_unload_minutes"])
    audit(db, "settings.changed", device_id=dev.id, keys=list(changed))
    return get_server_settings(db, dev)


@router.get("/system/logs", response_model=Logs)
def logs(source: str = Query("worker", pattern="^(worker|gateway|comfyui)$"), lines: int = Query(200, le=2000),
         _: Device = Depends(current_device)) -> dict:
    path = get_settings().logs_path / f"{source}.log"
    if not path.exists():
        return {"source": source, "lines": []}
    with path.open("rb") as fh:
        fh.seek(0, 2)
        size = fh.tell()
        fh.seek(max(0, size - 512 * 1024))
        text = fh.read().decode("utf-8", errors="replace")
    out = text.splitlines()[-lines:]
    for pat, rep in SECRET_PATTERNS:
        out = [pat.sub(rep, ln) for ln in out]
    return {"source": source, "lines": out}
