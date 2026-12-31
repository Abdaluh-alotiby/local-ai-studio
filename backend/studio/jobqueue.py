"""Persistent, database-backed GPU job queue.

Jobs survive restarts. One GPU job runs at a time (the worker claims the next one only after
the current one finishes). Every state change is written to ``job_events`` so clients can
resume from a sequence number after a reconnect.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from studio import guard
from studio.db import Job, JobEvent, Media, Setting, get_setting, now
from studio.inference.templates import (
    DERIVED,
    ParamError,
    expand_plan,
    fit_same_aspect,
    fit_to_input_aspect,
    load_template,
    resolve_params,
    with_derived,
)
from studio.model_manager.registry import ModelSpec, get_registry
from studio.pixel import pixel_job_key

ACTIVE = ("preparing", "loading_model", "encoding", "generating", "decoding", "post_processing", "saving")
TERMINAL = ("completed", "failed", "cancelled", "interrupted")
DREAMER_TASKS = ("dreamer_load", "dreamer_chat")
# Input media per task: (kind, fewest, most). try_on takes the person, then the clothes they should wear;
# scene_keyframe (film) the characters in the scene, then the place.
TASK_INPUTS: dict[str, tuple[str, int, int]] = {
    "image_to_image": ("image", 1, 1), "image_to_video": ("image", 1, 1), "image_fix": ("image", 1, 1),
    "extract_clothes": ("image", 1, 1), "describe_image": ("image", 1, 1), "try_on": ("image", 2, 2),
    "scene_keyframe": ("image", 1, 3), "video_extend": ("video", 1, 1), "video_to_video": ("video", 1, 1),
    "prompt_expand": ("image", 0, 1),  # the picture being animated, when there is one
    "dreamer_chat": ("image", 0, 1),
    "shot_check": ("image", 1, 1),  # a film shot's check sheet (references + frame, or 4 frames of the clip)
    "image_expand": ("image", 1, 1),
    # Persona: one picture (or check sheet) to look at; the picture to animate, if any; face, body, outfit, place.
    "persona_look": ("image", 1, 1), "persona_write": ("image", 0, 1),
    "persona_write_safe": ("image", 0, 1), "persona_shot": ("image", 1, 4),
}
# Their output size is set by the task itself, not by the input picture's shape (or they have none).
KEEP_SIZE = {"scene_keyframe", "prompt_expand", "shot_check", "image_expand", "persona_look", "persona_write",
             "persona_write_safe", "persona_shot", "dreamer_chat"}


class QueueError(Exception):
    def __init__(self, code: str, message: str, status: int = 400, details: Any = None) -> None:
        super().__init__(message)
        self.code, self.status, self.details = code, status, details


def emit(sess: Session, channel: str, type_: str, job_id: str | None = None, **data: Any) -> None:
    # The paired-device event stream is shared. Dreamer status is fetched through its owner-only API.
    if channel == "jobs" and job_id and (job := sess.get(Job, job_id)) and job.task in DREAMER_TASKS:
        return
    ev = JobEvent(channel=channel, type=type_, job_id=job_id, data=data)
    sess.add(ev)
    sess.flush()


def job_dict(job: Job, position: int | None = None) -> dict[str, Any]:
    return {
        "id": job.id,
        "task": job.task,
        "model_id": job.model_id,
        "preset": job.preset,
        "params": job.params,
        "input_media_ids": job.input_media_ids,
        "template": job.template,
        "status": job.status,
        "stage": job.stage,
        "priority": job.priority,
        "progress": job.progress,
        "step": job.step,
        "total_steps": job.total_steps,
        "sampler_index": job.sampler_index,
        "sampler_count": job.sampler_count,
        "queue_position": position,
        "attempts": job.attempts,
        "error": {"code": job.error_code, "message": job.error_message} if job.error_code else None,
        "result_media_ids": job.result_media_ids,
        "output_text": job.output_text,  # text tasks (the prompt writer, the film's director)
        "timings": job.timings,
        "retry_of": job.retry_of,
        "created_at": job.created_at.isoformat(),
        "started_at": job.started_at.isoformat() if job.started_at else None,
        "finished_at": job.finished_at.isoformat() if job.finished_at else None,
    }


def queue_position(sess: Session, job: Job) -> int | None:
    if job.status != "queued":
        return None
    ahead = sess.scalar(
        select(func.count()).select_from(Job).where(
            Job.status == "queued",
            (Job.priority > job.priority) | ((Job.priority == job.priority) & (Job.created_at < job.created_at)),
        )
    )
    running = sess.scalar(select(func.count()).select_from(Job).where(Job.status.in_(ACTIVE)))
    return int(ahead or 0) + int(running or 0) + 1


def enqueue(
    sess: Session,
    *,
    device_id: str | None,
    task: str,
    model_id: str,
    params: dict[str, Any],
    preset: str | None = None,
    input_media_ids: list[str] | None = None,
    idempotency_key: str | None = None,
    priority: int = 0,
    retry_of: str | None = None,
    internal_model: ModelSpec | None = None,
    pixel_context: dict[str, Any] | None = None,
) -> tuple[Job, bool]:
    """Validate and enqueue a job. Returns (job, created). Re-submitting the same idempotency
    key from the same device returns the original job instead of creating a duplicate."""
    if idempotency_key:
        existing = sess.scalar(
            select(Job).where(Job.device_id == device_id, Job.idempotency_key == idempotency_key)
        )
        if existing:
            return existing, False

    reg = get_registry()
    try:
        model = internal_model if internal_model is not None else reg.model(model_id)
    except KeyError:
        raise QueueError("unknown_model", f"unknown model {model_id!r}", 404) from None
    try:
        resolved = resolve_params(model, task, params, preset)
    except ParamError as e:
        raise QueueError("invalid_parameters", "invalid generation parameters", 422, e.errors) from e

    inputs = list(input_media_ids or [])
    need, fewest, most = TASK_INPUTS.get(task, (None, 0, 0))
    if need:
        if not fewest <= len(inputs) <= most:
            if task == "try_on":
                msg = f"{task} needs two input images: the person, then the clothes"
            elif fewest == most:
                msg = f"{task} needs exactly {'one' if fewest == 1 else fewest} input {need}"
            else:
                msg = f"{task} needs {fewest} to {most} input {need}s"
            raise QueueError("input_required", msg, 422)
    elif inputs:
        raise QueueError("unexpected_input", f"{task} does not take input media", 422)
    for mid in inputs:
        m = sess.get(Media, mid)
        if not m or m.deleted_at or m.kind != need:
            raise QueueError("invalid_input", f"input media {mid} not found or not a {need}", 422)
        if task == "image_expand":
            # The canvas, the padding and the fill instruction follow from the picture's own size.
            if not (m.width and m.height):
                raise QueueError("invalid_input", f"input media {mid} has no known size", 422)
            try:
                resolved = expand_plan(resolved, m.width, m.height)
            except ParamError as e:
                raise QueueError("invalid_parameters", "invalid generation parameters", 422, e.errors) from e
        elif task == "video_to_video":
            from studio.video_edit import frames_for

            if not m.duration_s or not 2 <= m.duration_s <= 10 or not m.width or not m.height:
                raise QueueError("invalid_input", "video-to-video needs a 2-10 second clip", 422)
            resolved = fit_to_input_aspect(model, task, params, resolved, m.width, m.height)
            resolved = with_derived({**resolved, "frames": frames_for(m.duration_s)})
        elif task == "video_extend":
            # The new clip continues the source at the source's own size (snapped to the model's
            # multiples), so the join never rescales the original. No prompt: keep the source's.
            if m.width and m.height:
                resolved = fit_same_aspect(model, task, resolved, m.width, m.height)
            if not resolved.get("prompt"):
                resolved["prompt"] = m.prompt or ""
        elif m.width and m.height and task not in KEEP_SIZE:
            resolved = fit_to_input_aspect(model, task, params, resolved, m.width, m.height)

    # The safeguard (studio.guard), for every picture and video job whoever asks for it. Text jobs make none.
    if model.provider == "pixelsprite" or load_template(model.templates[task]).output.get("kind") != "text":
        why = guard.job_blocked(sess, task, str(resolved.get("prompt") or ""), inputs)
        if why:
            raise QueueError("blocked", why, 422)

    if pixel_context:
        resolved["_pixel"] = pixel_context
    job = Job(
        device_id=device_id, idempotency_key=idempotency_key, task=task, model_id=model_id, preset=preset,
        params=resolved, input_media_ids=inputs, template=model.templates[task], priority=priority,
        retry_of=retry_of,
    )
    sess.add(job)
    try:
        sess.flush()
    except IntegrityError:
        sess.rollback()
        existing = sess.scalar(
            select(Job).where(Job.device_id == device_id, Job.idempotency_key == idempotency_key)
        )
        if existing:
            return existing, False
        raise
    emit(sess, "jobs", "job.queued", job.id, job=job_dict(job, queue_position(sess, job)))
    return job, True


def claim_next(sess: Session) -> Job | None:
    if get_setting(sess, "queue_paused", False):
        return None
    if sess.scalar(select(func.count()).select_from(Job).where(Job.status.in_(ACTIVE))):
        return None  # one GPU job at a time
    job = sess.scalar(
        select(Job).where(Job.status == "queued").order_by(Job.priority.desc(), Job.created_at).limit(1)
    )
    if not job:
        return None
    claimed = sess.execute(
        update(Job).where(Job.id == job.id, Job.status == "queued")
        .values(status="preparing", stage="preparing", started_at=now(), attempts=Job.attempts + 1)
    ).rowcount
    if not claimed:
        return None
    sess.refresh(job)
    emit(sess, "jobs", "job.started", job.id, job=job_dict(job))
    return job


def set_progress(sess: Session, job_id: str, **fields: Any) -> None:
    job = sess.get(Job, job_id)
    if not job or job.status in TERMINAL:
        return
    for k, v in fields.items():
        setattr(job, k, v)
    if "stage" in fields:
        job.status = fields["stage"]
    sess.flush()
    emit(sess, "jobs", "job.progress", job_id, **{k: v for k, v in fields.items()})


def finish(sess: Session, job_id: str, status: str, *, error_code: str | None = None,
           error_message: str | None = None, result_media_ids: list[str] | None = None,
           timings: dict[str, Any] | None = None) -> Job | None:
    job = sess.get(Job, job_id)
    if not job:
        return None
    job.status = status
    job.stage = status
    job.finished_at = now()
    job.error_code, job.error_message = error_code, error_message
    if result_media_ids is not None:
        job.result_media_ids = result_media_ids
    if timings is not None:
        job.timings = timings
    if status == "completed":
        job.progress = 1.0
    sess.flush()
    if job.task == "dreamer_chat":
        from studio.dreamer_history import SAVED_CHAT, finish_saved_chat

        if SAVED_CHAT in job.params:
            finish_saved_chat(sess, job)
    emit(sess, "jobs", f"job.{status}", job_id, job=job_dict(job))
    return job


def requeue_front(sess: Session, job_id: str, reason: str) -> None:
    """Put a job back at the head of the queue (used once after recovering from CUDA OOM)."""
    job = sess.get(Job, job_id)
    if not job:
        return
    job.status, job.stage = "queued", "queued"
    job.progress = job.step = job.total_steps = None
    job.priority = max(job.priority, 100)
    sess.flush()
    emit(sess, "jobs", "job.requeued", job_id, reason=reason, job=job_dict(job))


def request_cancel(sess: Session, job_id: str) -> Job:
    job = sess.get(Job, job_id)
    if not job:
        raise QueueError("not_found", "job not found", 404)
    if job.status in TERMINAL:
        raise QueueError("not_cancellable", f"job is already {job.status}", 409)
    if job.status == "queued":
        finish(sess, job_id, "cancelled")
    else:
        job.cancel_requested = True
        sess.flush()
        emit(sess, "jobs", "job.cancel_requested", job_id)
    return job


def retry(sess: Session, job_id: str, device_id: str | None) -> Job:
    old = sess.get(Job, job_id)
    if not old:
        raise QueueError("not_found", "job not found", 404)
    if old.status not in ("failed", "cancelled", "interrupted"):
        raise QueueError("not_retryable", f"cannot retry a {old.status} job", 409)
    if old.kind == "persona":  # its result must go through the persona's checks: redo it from the Persona tab
        raise QueueError("not_retryable", "persona steps are redone from the Persona tab", 409)
    from studio.inference.pixel_runtime import NATIVE_TEMPLATES, pixel_model

    context = old.params.get("_pixel")
    params = {k: v for k, v in old.params.items() if k not in DERIVED and k != "_pixel"}
    native = pixel_model(old.model_id) if old.template in NATIVE_TEMPLATES else None
    job, _ = enqueue(
        sess, device_id=device_id, task=old.task, model_id=old.model_id, params=params, preset=None,
        input_media_ids=old.input_media_ids, retry_of=old.id, internal_model=native, pixel_context=context,
    )
    if context:
        project_id = context["project_id"]
        link = sess.get(Setting, pixel_job_key(project_id, old.id))
        if link:
            sess.add(Setting(key=pixel_job_key(project_id, job.id), value={**link.value, "job_id": job.id}))
    return job


def recover_interrupted(sess: Session) -> int:
    """On worker start: jobs that were mid-inference cannot be resumed (ComfyUI has no checkpointed
    resumption), so mark them interrupted; they can be retried. Queued jobs are kept."""
    jobs = sess.scalars(select(Job).where(Job.status.in_(ACTIVE))).all()
    for j in jobs:
        finish(sess, j.id, "interrupted", error_code="interrupted",
               error_message="The server restarted while this job was running. Retry to run it again.")
    return len(jobs)
