"""Generation jobs. Every submission returns a job immediately; inference runs in the worker."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Header, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from studio.api.deps import current_device, get_db
from studio.api.errors import ApiError
from studio.api.schemas import ERROR_RESPONSES, JobCreated, JobList, JobOut, JobRef
from studio.config import get_settings
from studio.db import Device, Job
from studio.jobqueue import enqueue, job_dict, queue_position, request_cancel, retry
from studio.model_manager.registry import get_registry

router = APIRouter(prefix="/api/v1", tags=["jobs"], responses=ERROR_RESPONSES)

Task = Literal["text_to_image", "image_to_image", "image_to_video", "text_to_video"]


class JobBody(BaseModel):
    task: Task
    model_id: str | None = None
    params: dict[str, Any] = Field(default_factory=dict)
    preset: str | None = None
    input_media_ids: list[str] = Field(default_factory=list, max_length=4)
    priority: int = Field(default=0, ge=0, le=10)


class GenerateBody(BaseModel):
    model_id: str | None = None
    params: dict[str, Any] = Field(default_factory=dict)
    preset: str | None = None
    input_media_ids: list[str] = Field(default_factory=list, max_length=4)


def _default_model(task: str) -> str:
    reg = get_registry()
    key = "image" if task in ("text_to_image", "image_to_image") else "video"
    mid = reg.defaults[key]
    if task not in reg.model(mid).tasks:
        mid = next(m for m, spec in reg.models.items() if task in spec.tasks)
    return mid


def _submit(db: Session, dev: Device, body: JobBody, idem: str | None) -> dict:
    model_id = body.model_id or _default_model(body.task)
    job, created = enqueue(
        db, device_id=dev.id, task=body.task, model_id=model_id, params=body.params, preset=body.preset,
        input_media_ids=body.input_media_ids, idempotency_key=idem, priority=body.priority,
    )
    return {"job": job_dict(job, queue_position(db, job)), "created": created}


@router.post("/jobs", status_code=202, response_model=JobCreated)
def create_job(body: JobBody, db: Session = Depends(get_db), dev: Device = Depends(current_device),
               idempotency_key: str | None = Header(default=None, max_length=100)) -> dict:
    return _submit(db, dev, body, idempotency_key)


@router.post("/generate/image", status_code=202, response_model=JobCreated)
def generate_image(body: GenerateBody, db: Session = Depends(get_db), dev: Device = Depends(current_device),
                   idempotency_key: str | None = Header(default=None, max_length=100)) -> dict:
    task = "image_to_image" if body.input_media_ids else "text_to_image"
    return _submit(db, dev, JobBody(task=task, **body.model_dump()), idempotency_key)


@router.post("/generate/video", status_code=202, response_model=JobCreated)
def generate_video(body: GenerateBody, db: Session = Depends(get_db), dev: Device = Depends(current_device),
                   idempotency_key: str | None = Header(default=None, max_length=100)) -> dict:
    task = "image_to_video" if body.input_media_ids else "text_to_video"
    return _submit(db, dev, JobBody(task=task, **body.model_dump()), idempotency_key)


@router.post("/generate/{task}", status_code=501)
def generate_unavailable(task: Literal["edit", "inpaint", "outpaint", "upscale", "interpolate"],
                         _: Device = Depends(current_device)) -> dict:
    raise ApiError("capability_unavailable",
                   f"'{task}' needs a model that is not installed yet. See GET /api/v1/models for installed "
                   "capabilities.", 501)


@router.get("/jobs", response_model=JobList)
def list_jobs(status: str | None = Query(None), limit: int = Query(50, ge=1, le=200),
              before: str | None = Query(None, description="ISO created_at cursor"),
              db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    q = select(Job).where(Job.kind == "generate").order_by(Job.created_at.desc()).limit(limit + 1)
    if status:
        statuses = status.split(",")
        q = q.where(Job.status.in_(statuses))
    if before:
        import datetime as dt

        q = q.where(Job.created_at < dt.datetime.fromisoformat(before))
    rows = db.scalars(q).all()
    items = [job_dict(j, queue_position(db, j)) for j in rows[:limit]]
    return {"items": items, "next_cursor": rows[limit - 1].created_at.isoformat() if len(rows) > limit else None}


def _job(db: Session, job_id: str) -> Job:
    job = db.get(Job, job_id)
    if not job:
        raise ApiError("not_found", "job not found", 404)
    return job


@router.get("/jobs/{job_id}", response_model=JobOut)
def get_job(job_id: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    job = _job(db, job_id)
    return job_dict(job, queue_position(db, job))


@router.post("/jobs/{job_id}/cancel", response_model=JobOut)
def cancel_job(job_id: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    return job_dict(request_cancel(db, job_id))


@router.post("/jobs/{job_id}/retry", status_code=202, response_model=JobRef)
def retry_job(job_id: str, db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> dict:
    job = retry(db, job_id, dev.id)
    return {"job": job_dict(job, queue_position(db, job))}


@router.get("/jobs/{job_id}/preview")
def job_preview(job_id: str, _: Device = Depends(current_device)) -> FileResponse:
    if not job_id.isalnum():
        raise ApiError("not_found", "no preview", 404)
    p = get_settings().media_path / "tmp" / "previews" / f"{job_id}.jpg"
    if not p.exists():
        raise ApiError("not_found", "no preview available for this job right now", 404)
    return FileResponse(p, media_type="image/jpeg", headers={"Cache-Control": "no-store"})
