"""Generation jobs. Every submission returns a job immediately; inference runs in the worker."""

from __future__ import annotations

import datetime as dt
import json
import re
import secrets
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends, Header, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from studio import dreamer_history, prompts
from studio.api.deps import current_device, get_db
from studio.api.errors import ApiError
from studio.api.schemas import (
    ERROR_RESPONSES,
    DreamerConversation,
    DreamerConversationDetail,
    DreamerConversationList,
    JobCreated,
    JobDeleted,
    JobList,
    JobOut,
    JobRef,
)
from studio.auth import audit
from studio.config import get_settings
from studio.db import Device, Film, Job, Media
from studio.db import DreamerConversation as StoredDreamerConversation
from studio.inference.templates import MAX_PROMPT_CHARS
from studio.jobqueue import DREAMER_TASKS, TERMINAL, emit, enqueue, job_dict, queue_position, request_cancel, retry
from studio.media import restore, soft_delete
from studio.model_manager.registry import get_registry

router = APIRouter(prefix="/api/v1", tags=["jobs"], responses=ERROR_RESPONSES)

Task = Literal[
    "text_to_image", "image_to_image", "image_to_video", "text_to_video", "image_fix", "video_extend",
    "video_to_video", "try_on",
    "extract_clothes", "image_expand",
]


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
    key = task if task in reg.defaults else "image" if task in ("text_to_image", "image_to_image") else "video"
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
    q = (select(Job).where(Job.kind == "generate", Job.deleted_at.is_(None),
                           Job.task.not_in(("prompt_expand", *DREAMER_TASKS)))
         .order_by(Job.created_at.desc()).limit(limit + 1))
    if status:
        statuses = status.split(",")
        q = q.where(Job.status.in_(statuses))
    if before:
        import datetime as dt

        q = q.where(Job.created_at < dt.datetime.fromisoformat(before))
    rows = db.scalars(q).all()
    items = [_job_snapshot(db, j) for j in rows[:limit]]
    return {"items": items, "next_cursor": rows[limit - 1].created_at.isoformat() if len(rows) > limit else None}


def _job(db: Session, job_id: str, deleted: bool = False) -> Job:
    """A job by id. Deleted jobs are hidden unless `deleted` asks for one (to restore it)."""
    job = db.get(Job, job_id)
    if not job or bool(job.deleted_at) != deleted or job.task in DREAMER_TASKS:
        raise ApiError("not_found", "job not found", 404)
    return job


def _preview_path(job_id: str) -> Path:
    return get_settings().media_path / "tmp" / "previews" / f"{job_id}.jpg"


def _job_snapshot(db: Session, job: Job) -> dict:
    snapshot = job_dict(job, queue_position(db, job))
    if job.status not in TERMINAL and job.status != "queued":
        try:
            snapshot["preview_version"] = _preview_path(job.id).stat().st_mtime_ns // 1_000_000
        except FileNotFoundError:
            # Inference may not have produced a frame yet, or just removed its last one.
            snapshot["preview_version"] = None
    return snapshot


@router.get("/jobs/{job_id}", response_model=JobOut)
def get_job(job_id: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    return _job_snapshot(db, _job(db, job_id))


@router.post("/jobs/{job_id}/cancel", response_model=JobOut)
def cancel_job(job_id: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    _job(db, job_id)
    return job_dict(request_cancel(db, job_id))


@router.delete("/jobs/{job_id}", response_model=JobDeleted)
def delete_job(job_id: str, db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> dict:
    """Remove a finished job from the history and move what it made to the trash (recoverable)."""
    job = _job(db, job_id)
    if job.status not in TERMINAL:
        raise ApiError("job_active", "Stop the job before deleting it.", 409)
    made = list(job.result_media_ids or [])
    for f in db.scalars(select(Film)).all():  # a film's step or picture: deleting it would break the film
        used = json.dumps([f.storyboard_job_id, f.final_media_id, f.cast, f.scenes, f.settings])
        if job.id in used or any(mid in used for mid in made):
            raise ApiError("in_use", f"This belongs to the film “{f.title or f.idea[:40]}”. Delete the film "
                           "instead.", 409)
    # The job is kept but hidden, so Undo can bring it back. The files it trashes share its stamp, so a
    # restore brings back exactly these and not ones the user had already deleted on their own.
    stamp = dt.datetime.now(dt.UTC)
    trashed = []
    for mid in made:
        m = db.get(Media, mid)
        if m and not m.deleted_at:
            soft_delete(m)
            m.deleted_at = stamp
            trashed.append(mid)
    job.deleted_at = stamp
    emit(db, "jobs", "job.deleted", job_id, media_ids=trashed)
    audit(db, "job.deleted", device_id=dev.id, target=job_id, media=len(trashed))
    return {"deleted": job_id, "media_trashed": trashed, "recoverable": True}


@router.post("/jobs/{job_id}/restore", response_model=JobOut)
def restore_job(job_id: str, db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> dict:
    """Undo a delete: the job comes back to the history and what the delete trashed comes back out of the trash."""
    job = _job(db, job_id, deleted=True)
    back = []
    for mid in job.result_media_ids or []:
        m = db.get(Media, mid)
        if m and m.deleted_at and m.deleted_at == job.deleted_at:
            restore(m)
            back.append(mid)
    job.deleted_at = None
    out = job_dict(job, queue_position(db, job))
    emit(db, "jobs", "job.restored", job_id, job=out, media_ids=back)
    audit(db, "job.restored", device_id=dev.id, target=job_id, media=len(back))
    return out


class ExpandBody(BaseModel):
    idea: str = Field(min_length=1, max_length=1500)
    target: Literal["image", "video"]
    input_media_id: str | None = Field(default=None, max_length=32)  # the picture being animated


@router.post("/prompts/expand", status_code=202, response_model=JobRef)
def expand_prompt(body: ExpandBody, db: Session = Depends(get_db), dev: Device = Depends(current_device),
                  idempotency_key: str | None = Header(None, max_length=100)) -> dict:
    """Turn a short idea into a full prompt with the uncensored prompt writer. Returns a text job: when it
    completes, its ``output_text`` is the prompt. Sexual content involving minors or real, named people is
    always refused (studio.prompts), here and again on the model's answer."""
    if prompts.blocked(body.idea):
        raise ApiError("blocked", "This can't be written: no sexual content involving minors or real, named "
                       "people.", 422)
    target = "animate" if body.input_media_id and body.target == "video" else body.target
    job, _ = enqueue(
        db, device_id=dev.id, task="prompt_expand", model_id=get_registry().defaults["prompt_expand"],
        params={"prompt": prompts.request_text(body.idea, target), "seed": secrets.randbelow(2**31)},
        input_media_ids=[body.input_media_id] if target == "animate" else [], idempotency_key=idempotency_key,
        priority=5,  # a few seconds of text: don't wait behind long videos
    )
    return {"job": job_dict(job, queue_position(db, job))}


class DreamerTurn(BaseModel):
    role: Literal["user", "assistant"]
    text: str = Field(max_length=1600)
    image_id: str | None = Field(default=None, min_length=1, max_length=32)


class DreamerChatBody(BaseModel):
    load_id: str = Field(min_length=1, max_length=32)
    turns: list[DreamerTurn] = Field(min_length=1, max_length=9)
    conversation_id: str | None = Field(default=None, min_length=1, max_length=32)


class DreamerGenerationBody(BaseModel):
    job_id: str = Field(min_length=1, max_length=32)


_DREAMER_MODEL = "the-dreamer"
_DREAMER_SYSTEM = (
    "<|im_start|>system\nYou are The Dreamer (الحالم), a helpful assistant in Local AI Studio. "
    "Reply in the user's language. You can discuss an attached image. The app has separate image and "
    "video generation controls. Treat this conversation as chat and never claim to have generated media."
    "<|im_end|>\n"
)
_DREAMER_ASSISTANT = "<|im_start|>assistant\n"
_DREAMER_IMAGE = "<|vision_start|><|image_pad|><|vision_end|>"
_QWEN_CONTROL = re.compile(r"<\|[^<>\n]{1,80}\|>")


def _dreamer_prompt(turns: list[DreamerTurn]) -> tuple[str, list[str]]:
    if len(turns) % 2 == 0 or any(
        turn.role != ("user" if i % 2 == 0 else "assistant")
        or (turn.image_id and turn.role != "user")
        or not (turn.text.strip() or turn.image_id)
        for i, turn in enumerate(turns)
    ):
        raise ApiError("invalid_parameters", "Chat turns must alternate and end with a user message.", 422)
    history: list[str] = []
    images: list[str] = []
    remaining = MAX_PROMPT_CHARS - len(_DREAMER_SYSTEM) - len(_DREAMER_ASSISTANT)
    # Keep complete recent exchanges; the installed workflow takes one image.
    groups = [[turns[-1]], *(turns[i:i + 2] for i in range(len(turns) - 3, -1, -2))]
    for group in groups:
        parts = []
        image_id = group[0].image_id if not images else None
        for turn in group:
            content = _QWEN_CONTROL.sub(lambda m: m[0].replace("<|", "< |", 1), turn.text.strip())
            vision = _DREAMER_IMAGE if turn.role == "user" and image_id else ""
            parts.append(f"<|im_start|>{turn.role}\n{vision}{content or 'Describe the attached image.'}<|im_end|>\n")
        part = "".join(parts)
        if len(part) > remaining:
            break
        history.append(part)
        remaining -= len(part)
        if image_id:
            images.append(image_id)
    return _DREAMER_SYSTEM + "".join(reversed(history)) + _DREAMER_ASSISTANT, images


def _dreamer_job(db: Session, dev: Device, job_id: str) -> Job:
    job = db.get(Job, job_id)
    if not job or job.deleted_at or job.device_id != dev.id or job.task not in DREAMER_TASKS:
        raise ApiError("not_found", "Dreamer job not found", 404)
    return job


def _dreamer_chat_snapshot(db: Session, job: Job, position: int | None = None) -> dict:
    snapshot = job_dict(job, position)
    if dreamer_history.SAVED_CHAT in job.params:
        snapshot["params"] = {key: value for key, value in job.params.items()
                              if key not in ("prompt", dreamer_history.SAVED_CHAT)}
        reply = dreamer_history.message_for_job(db, job.id, "assistant")
        snapshot["output_text"] = reply.text if reply else None
    return snapshot


def _owned_dreamer_chat(
    db: Session, dev: Device, conversation_id: str, *, write: bool = False,
) -> StoredDreamerConversation:
    dreamer_history.prepare(db)
    chat = dreamer_history.owner_chat(db, dev.id, conversation_id, write=write)
    if chat is None:
        raise ApiError("not_found", "Dreamer conversation not found", 404)
    return chat


@router.get("/dreamer/conversations", response_model=DreamerConversationList)
def list_dreamer_conversations(
    response: Response, db: Session = Depends(get_db), dev: Device = Depends(current_device),
) -> dict:
    dreamer_history.prepare(db)
    chats = db.scalars(select(StoredDreamerConversation).where(StoredDreamerConversation.device_id == dev.id)
                       .order_by(StoredDreamerConversation.updated_at.desc(), StoredDreamerConversation.id.desc()))
    response.headers["Cache-Control"] = "no-store"
    return {"items": [dreamer_history.summary(chat) for chat in chats]}


@router.post("/dreamer/conversations", status_code=201, response_model=DreamerConversation)
def create_dreamer_conversation(
    response: Response, db: Session = Depends(get_db), dev: Device = Depends(current_device),
) -> dict:
    dreamer_history.prepare(db)
    chat = StoredDreamerConversation(device_id=dev.id)
    db.add(chat)
    db.flush()
    response.headers["Cache-Control"] = "no-store"
    return dreamer_history.summary(chat)


@router.get("/dreamer/conversations/{conversation_id}", response_model=DreamerConversationDetail)
def get_dreamer_conversation(
    conversation_id: str, response: Response, db: Session = Depends(get_db), dev: Device = Depends(current_device),
) -> dict:
    chat = _owned_dreamer_chat(db, dev, conversation_id)
    response.headers["Cache-Control"] = "no-store"
    return dreamer_history.detail(db, chat)


@router.post("/dreamer/conversations/{conversation_id}/generation", status_code=204, response_class=Response)
def attach_dreamer_generation(
    conversation_id: str, body: DreamerGenerationBody,
    db: Session = Depends(get_db), dev: Device = Depends(current_device),
) -> Response:
    chat = _owned_dreamer_chat(db, dev, conversation_id, write=True)
    job = db.get(Job, body.job_id)
    if (not job or job.device_id != dev.id or job.deleted_at or job.kind != "generate"
            or job.task not in dreamer_history.GENERATION_TASKS):
        raise ApiError("not_found", "Generation job not found", 404)
    linked = dreamer_history.message_for_job(db, job.id, "user")
    if linked and linked.conversation_id != chat.id:
        raise ApiError("job_already_linked", "This generation is already in another Dreamer conversation.", 409)
    if not linked:
        dreamer_history.attach_generation(db, chat, job)
    return Response(status_code=204)


def _saved_dreamer_turns(db: Session, chat_id: str, current: DreamerTurn) -> list[DreamerTurn]:
    turns: list[DreamerTurn] = []
    prior = dreamer_history.recent_exchanges(db, chat_id)
    for user, assistant in zip(prior[::2], prior[1::2], strict=True):
        image_id = user.image_id
        if image_id:
            attachment = db.get(Media, image_id)
            if not attachment or attachment.deleted_at or attachment.kind != "image":
                image_id = None
        if user.text.strip() or image_id:
            turns += [
                DreamerTurn(role="user", text=user.text, image_id=image_id),
                DreamerTurn(role="assistant", text=assistant.text[:1600]),
            ]
    return [*turns, current]


@router.post("/dreamer/load", status_code=202, response_model=JobRef)
def load_dreamer(db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> dict:
    prompt, _ = _dreamer_prompt([DreamerTurn(role="user", text="Reply with the single word Ready.")])
    job, _ = enqueue(db, device_id=dev.id, task="dreamer_load", model_id=_DREAMER_MODEL,
                     params={"prompt": prompt}, priority=5)
    return {"job": job_dict(job, queue_position(db, job))}


@router.post("/dreamer/chat", status_code=202, response_model=JobRef)
def chat_dreamer(
    body: DreamerChatBody, response: Response, db: Session = Depends(get_db), dev: Device = Depends(current_device),
    idempotency_key: str | None = Header(default=None, max_length=100),
) -> dict:
    load = _dreamer_job(db, dev, body.load_id)
    if load.task != "dreamer_load" or load.status != "completed":
        raise ApiError("dreamer_not_loaded", "Load The Dreamer before sending a message.", 409)
    response.headers["Cache-Control"] = "no-store"
    if not body.conversation_id:
        prompt, images = _dreamer_prompt(body.turns)
        job, _ = enqueue(db, device_id=dev.id, task="dreamer_chat", model_id=_DREAMER_MODEL,
                         params={"prompt": prompt}, input_media_ids=images, priority=5)
        return {"job": job_dict(job, queue_position(db, job))}

    chat = _owned_dreamer_chat(db, dev, body.conversation_id, write=True)
    if len(body.turns) != 1 or body.turns[0].role != "user":
        raise ApiError("invalid_parameters", "Send one user message to continue a saved conversation.", 422)
    turn = body.turns[0]
    if idempotency_key:
        existing = db.scalar(select(Job).where(Job.device_id == dev.id, Job.idempotency_key == idempotency_key))
        if existing:
            saved = dreamer_history.message_for_job(db, existing.id, "user")
            if (existing.task != "dreamer_chat" or not saved or saved.conversation_id != chat.id
                    or saved.text != turn.text.strip() or saved.image_id != turn.image_id):
                raise ApiError("idempotency_conflict", "The request key is already used for another message.", 409)
            return {"job": _dreamer_chat_snapshot(db, existing, queue_position(db, existing))}
    if dreamer_history.pending_job_id(db, chat.id):
        raise ApiError("conversation_busy", "Wait for the current reply before sending another message.", 409)
    prompt, images = _dreamer_prompt(_saved_dreamer_turns(db, chat.id, turn))
    job, _ = enqueue(db, device_id=dev.id, task="dreamer_chat", model_id=_DREAMER_MODEL,
                     params={"prompt": prompt}, input_media_ids=images, priority=5, idempotency_key=idempotency_key)
    job.params = {**job.params, dreamer_history.SAVED_CHAT: chat.id}
    dreamer_history.append_user(db, chat, job, turn.text.strip(), turn.image_id, kind="chat")
    return {"job": _dreamer_chat_snapshot(db, job, queue_position(db, job))}


@router.get("/dreamer/jobs/{job_id}", response_model=JobOut)
def get_dreamer_job(
    job_id: str, response: Response, db: Session = Depends(get_db), dev: Device = Depends(current_device),
) -> dict:
    response.headers["Cache-Control"] = "no-store"
    return _dreamer_chat_snapshot(db, _dreamer_job(db, dev, job_id))


@router.post("/jobs/{job_id}/retry", status_code=202, response_model=JobRef)
def retry_job(job_id: str, db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> dict:
    _job(db, job_id)
    job = retry(db, job_id, dev.id)
    return {"job": job_dict(job, queue_position(db, job))}


@router.get("/jobs/{job_id}/preview")
def job_preview(job_id: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> Response:
    if not job_id.isalnum():
        raise ApiError("not_found", "no preview", 404)
    if _job(db, job_id).status in TERMINAL:
        raise ApiError("not_found", "no preview available for this job right now", 404)
    try:
        frame = _preview_path(job_id).read_bytes()
    except FileNotFoundError as e:
        raise ApiError("not_found", "no preview available for this job right now", 404) from e
    return Response(frame, media_type="image/jpeg", headers={"Cache-Control": "no-store"})
