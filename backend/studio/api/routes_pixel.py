"""Pixel workspace API on the same authenticated database and queue as Studio."""

from __future__ import annotations

import base64
from io import BytesIO
from typing import Any, Literal

from fastapi import APIRouter, Depends, File, UploadFile
from PIL import Image, ImageDraw, ImageOps
from pydantic import Field
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from studio.api.deps import current_device, get_db
from studio.api.errors import ApiError
from studio.api.schemas import ERROR_RESPONSES, JobOut
from studio.config import get_settings
from studio.db import Device, Job, Media, Setting, get_setting, new_id, now, set_setting
from studio.inference.pixel_runtime import (
    CARDINAL_AZIMUTH,
    CONTINUATION_AZIMUTH,
    CONTINUATION_FRAMES,
    MOTIONS,
    NATIVE_MODELS,
    pixel_model,
    pixel_ready,
)
from studio.jobqueue import enqueue, job_dict, queue_position, retry
from studio.media import safe_path
from studio.model_manager.registry import get_registry
from studio.pixel import (
    PROJECT_PREFIX,
    PixelDocument,
    PixelId,
    PixelRecord,
    composite,
    export_assets,
    pixel_job_key,
)

router = APIRouter(prefix="/api/v1/pixel", tags=["pixel"], responses=ERROR_RESPONSES)


class PixelName(PixelRecord):
    name: str = Field(min_length=1, max_length=100)


class PixelSummary(PixelName):
    id: PixelId
    updated_at: str


class PixelProjects(PixelRecord):
    items: list[PixelSummary]
    active: PixelId | None


class PixelProject(PixelSummary):
    revision: int
    document: PixelDocument


class PixelSave(PixelName):
    revision: int = Field(ge=1)
    document: PixelDocument


class PixelContinuation(PixelRecord):
    frame_id: PixelId
    direction: Literal["front", "front-left", "left", "back-left", "back", "back-right", "right", "front-right"]
    remove_background: bool = False


class PixelQueue(PixelRecord):
    asset_id: PixelId
    model_id: str = Field(max_length=64)
    prompt: str = Field(default="", max_length=1200)
    count: int = Field(default=1, ge=1, le=4)
    reference_ids: list[PixelId] = Field(default_factory=list, max_length=10)
    motion: Literal["view", "walk", "punch"] | None = None
    continue_from: PixelContinuation | None = None


class PixelJob(PixelRecord):
    asset_id: PixelId
    base_revision: int
    width: int
    height: int
    style_used: str
    anchor_frame_id: PixelId | None = None
    job: JobOut


class PixelJobs(PixelRecord):
    items: list[PixelJob]


class PixelArchive(PixelRecord):
    archive: str


class PixelCandidate(PixelRecord):
    width: int
    height: int
    rgba: str


class PixelRuntime(PixelRecord):
    canvas_installed: bool
    anim_installed: bool
    sizes: list[int]
    directions: dict[str, int]
    actions: list[str]


@router.get("/runtime", response_model=PixelRuntime)
def runtime(_: Device = Depends(current_device)) -> dict:
    settings = get_settings()
    return {"canvas_installed": pixel_ready(settings, "canvas"), "anim_installed": pixel_ready(settings, "anim"),
            "sizes": [16, 32],
            "directions": CARDINAL_AZIMUTH, "actions": list(MOTIONS)}


def _project(db: Session, project_id: str) -> PixelProject:
    row = db.get(Setting, f"{PROJECT_PREFIX}{project_id}")
    if row is None:
        raise ApiError("not_found", "Pixel project not found", 404)
    return PixelProject.model_validate(row.value)


def _job_output(db: Session, job: Job, context: dict[str, Any]) -> dict:
    return {**{key: value for key, value in context.items() if key not in {"job_id", "reference_rgba"}},
            "job": job_dict(job, queue_position(db, job))}


@router.get("/projects", response_model=PixelProjects)
def projects(db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    val = Setting.value
    rows = db.execute(select(val["id"].as_string(), val["name"].as_string(), val["updated_at"].as_string())
                      .where(Setting.key.startswith(PROJECT_PREFIX)).order_by(val["updated_at"].as_string().desc()))
    return {"items": [{"id": i, "name": n, "updated_at": stamp} for i, n, stamp in rows],
            "active": get_setting(db, "pixel:active")}


@router.post("/projects", response_model=PixelProject, status_code=201)
def create_project(body: PixelName, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> PixelProject:
    name = body.name.strip()
    if not name:
        raise ApiError("invalid_parameters", "Enter a project name", 422)
    project = PixelProject(id=new_id(), name=name, updated_at=now().isoformat(), revision=1, document=PixelDocument())
    db.add(Setting(key=f"{PROJECT_PREFIX}{project.id}", value=project.model_dump(mode="json")))
    set_setting(db, "pixel:active", project.id)
    return project


@router.get("/projects/{project_id}", response_model=PixelProject)
def project_detail(project_id: PixelId, db: Session = Depends(get_db),
                   _: Device = Depends(current_device)) -> PixelProject:
    return _project(db, project_id)


@router.post("/projects/{project_id}/open", response_model=PixelProject)
def open_project(project_id: PixelId, db: Session = Depends(get_db),
                 _: Device = Depends(current_device)) -> PixelProject:
    project = _project(db, project_id)
    set_setting(db, "pixel:active", project.id)
    return project


@router.put("/projects/{project_id}", response_model=PixelProject)
def save_project(project_id: PixelId, body: PixelSave, db: Session = Depends(get_db),
                 _: Device = Depends(current_device)) -> PixelProject:
    project = _project(db, project_id)
    if body.revision != project.revision:
        raise ApiError("pixel_conflict", "The project changed on another screen. Reopen it before editing.", 409)
    incoming = {asset.id: asset for asset in body.document.assets}
    if any(asset.approved and incoming.get(asset.id) != asset for asset in project.document.assets):
        raise ApiError("pixel_approved", "Duplicate an approved asset to edit a new version", 409)
    name = body.name.strip()
    if not name:
        raise ApiError("invalid_parameters", "Enter a project name", 422)
    project = PixelProject(id=project_id, name=name, document=body.document,
                           updated_at=now().isoformat(), revision=body.revision + 1)
    changed = db.execute(update(Setting).where(Setting.key == f"{PROJECT_PREFIX}{project_id}",
                                              Setting.value["revision"].as_integer() == body.revision)
                         .values(value=project.model_dump(mode="json")))
    if changed.rowcount != 1:
        raise ApiError("pixel_conflict", "The project changed on another screen. Reopen it before editing.", 409)
    return project


@router.get("/projects/{project_id}/jobs", response_model=PixelJobs)
def project_jobs(project_id: PixelId, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    _project(db, project_id)
    stmt = (select(Job, Setting.value)
            .join(Setting, Setting.value["job_id"].as_string() == Job.id)
            .where(Setting.key.startswith(pixel_job_key(project_id)), Job.deleted_at.is_(None))
            .order_by(Job.created_at.desc()).limit(100))
    return {"items": [_job_output(db, job, info) for job, info in db.execute(stmt)]}


@router.post("/projects/{project_id}/jobs", response_model=PixelJobs, status_code=202)
def project_generate(project_id: PixelId, body: PixelQueue, db: Session = Depends(get_db),
                     dev: Device = Depends(current_device)) -> dict:
    project = _project(db, project_id)
    asset = next((a for a in project.document.assets if a.id == body.asset_id), None)
    if not asset:
        raise ApiError("not_found", "The target asset was not found in this project", 404)
    theme = project.document.theme
    refs = {ref.asset_id: ref.guide for ref in theme.references}
    if any(ref not in refs for ref in body.reference_ids):
        raise ApiError("invalid_input", "Choose a pinned reference from this project", 422)
    style = "; ".join(part for part in (
        theme.description, ", ".join(theme.palette), theme.lighting, theme.details,
        f"Pixel scale {theme.pixel_scale}", *(refs[ref] for ref in body.reference_ids),
    ) if part)
    prompt = f"{body.prompt.strip()}. Pixel art {asset.kind}. {style}"[:3900]
    native = pixel_model(body.model_id) if body.model_id in NATIVE_MODELS else None
    continuation = body.continue_from
    if continuation and (body.model_id != "pixelsprite-animgpt" or body.count != 1):
        raise ApiError("invalid_parameters", "Frame continuation needs one AnimGPT walk or punch request", 422)
    job_context: dict[str, Any] = {"project_id": project_id}
    continuation_info: dict[str, Any] = {}
    params: dict[str, Any] = {"prompt": prompt}
    if native is None:
        if not body.prompt.strip() or body.motion is not None:
            raise ApiError("invalid_parameters", "Enter a written description for image conversion", 422)
        try:
            model = get_registry().model(body.model_id)
        except KeyError as e:
            raise ApiError("unknown_model", "Unknown generation model", 404) from e
        if "text_to_image" not in model.tasks:
            raise ApiError("capability_unavailable", "Choose a text-to-image model for conversion", 422)
    else:
        if not pixel_ready(get_settings(), NATIVE_MODELS[body.model_id]):
            raise ApiError("model_not_installed", "Install the native Pixel Art models on the Studio PC first", 409)
        if asset.width != asset.height or asset.width not in (16, 32):
            raise ApiError("invalid_input", "Native generation requires a 16 × 16 or 32 × 32 canvas", 422)
        params["size"] = asset.width
        if continuation:
            motion = body.motion
            if motion not in ("walk", "punch"):
                raise ApiError("invalid_parameters", "Choose a walk or punch motion to continue the frame", 422)
            anchor = next((f for f in asset.frames if f.id == continuation.frame_id), None)
            if anchor is None or asset.approved or asset.kind not in ("character", "view", "animation"):
                raise ApiError("invalid_input", "Select a frame in an editable character, view, or animation", 422)
            if len(asset.frames) + CONTINUATION_FRAMES > 48:
                raise ApiError("invalid_input", "The timeline needs room for 10 more frames (48 maximum)", 422)
            pixels = composite(asset, anchor)
            if continuation.remove_background and pixels.getchannel("A").getextrema()[0] >= 128:
                ImageDraw.floodfill(pixels, (0, 0), (0, 0, 0, 0), thresh=32)
            lo, hi = pixels.getchannel("A").getextrema()
            if lo >= 128 or hi < 128:
                raise ApiError("invalid_input", "Use a visible sprite with transparency or remove its background", 422)
            direction = continuation.direction
            params.update(azimuth=CONTINUATION_AZIMUTH[direction], motion=MOTIONS[motion],
                          prompt=f"Humanoid {motion} facing {direction}")
            style = f"Selected frame of {asset.name}, {CONTINUATION_FRAMES} new frames"
            job_context["continuation"] = True
            continuation_info = {"anchor_frame_id": anchor.id,
                                 "reference_rgba": base64.b64encode(pixels.tobytes()).decode("ascii")}
        elif NATIVE_MODELS[body.model_id] == "anim":
            motion = body.motion
            if motion is None or not asset.direction or asset.kind != ("view" if motion == "view" else "animation"):
                raise ApiError("invalid_input", "Choose a facing direction and a supported action", 422)
            master = next((a for a in project.document.assets if a.id == asset.master_id), None)
            if (master is None or not master.approved or master.kind != "character"
                    or (master.width, master.height) != (asset.width, asset.height)):
                raise ApiError("invalid_input", "Approve a same-size humanoid master sprite first", 422)
            lo, hi = composite(master, master.frames[0]).getchannel("A").getextrema()
            if lo >= 128 or hi < 128:
                raise ApiError("invalid_input", "AnimGPT requires a visible sprite with a transparent background", 422)
            reference = next((a for a in project.document.assets if a.id == asset.reference_id), None)
            if asset.reference_id and (
                reference is None or not reference.approved or reference.kind != "view"
                or reference.direction != asset.direction or reference.master_id != master.id
                or (reference.width, reference.height) != (asset.width, asset.height)
            ):
                raise ApiError("invalid_input", "Choose an approved view for this character and direction", 422)
            job_context.update(master_id=master.id, reference_id=reference.id if reference else None)
            label = f"{motion} facing {asset.direction}"
            params.update(azimuth=CARDINAL_AZIMUTH[asset.direction], motion=MOTIONS[motion], prompt=f"Humanoid {label}")
            style = f"Approved master: {master.name}"
            if reference and motion != "view":
                style += f". Initial pose: {reference.name}"
        elif body.motion is not None or not body.prompt.strip():
            raise ApiError("invalid_parameters", "Canvas v2 accepts a written sprite description", 422)
    context = {"asset_id": asset.id, "base_revision": project.revision, "width": asset.width,
               "height": asset.height, "style_used": style, **continuation_info}
    items = []
    for _ in range(body.count):
        job, _ = enqueue(db, device_id=dev.id, task="text_to_image", model_id=body.model_id,
                         params=params, internal_model=native, pixel_context=job_context)
        db.add(Setting(key=pixel_job_key(project_id, job.id), value={**context, "job_id": job.id}))
        items.append(_job_output(db, job, context))
    return {"items": items}


@router.post("/projects/{project_id}/jobs/{job_id}/retry", response_model=PixelJob, status_code=202)
def retry_project_job(project_id: PixelId, job_id: PixelId, db: Session = Depends(get_db),
                      dev: Device = Depends(current_device)) -> dict:
    _project(db, project_id)
    row = db.get(Setting, pixel_job_key(project_id, job_id))
    if row is None:
        raise ApiError("not_found", "Job not found in this project", 404)
    job = retry(db, job_id, dev.id)
    info = {**row.value, "job_id": job.id}
    return _job_output(db, job, info)


@router.get("/projects/{project_id}/jobs/{job_id}/candidates/{media_id}", response_model=PixelCandidate)
def pixel_candidate(project_id: PixelId, job_id: PixelId, media_id: PixelId, db: Session = Depends(get_db),
                    _: Device = Depends(current_device)) -> dict:
    row = db.get(Setting, pixel_job_key(project_id, job_id))
    job = db.get(Job, job_id) if row else None
    if row is None or job is None or job.deleted_at or media_id not in job.result_media_ids:
        raise ApiError("not_found", "Candidate not found in this project", 404)
    media = db.get(Media, media_id)
    if media is None or media.deleted_at or media.kind != "image":
        raise ApiError("not_found", "Candidate image is unavailable", 404)
    width, height = row.value["width"], row.value["height"]
    try:
        with Image.open(safe_path(media.rel_path)) as image:
            if job.model_id in NATIVE_MODELS and (image.mode != "RGBA" or image.size != (width, height)):
                raise ApiError("invalid_input", "Native output must match the requested RGBA canvas", 422)
            scaled = ImageOps.contain(image.convert("RGBA"), (width, height), Image.Resampling.NEAREST)
    except OSError as e:
        raise ApiError("invalid_input", "Candidate image could not be read", 422) from e
    result = Image.new("RGBA", (width, height))
    result.paste(scaled, ((width - scaled.width) // 2, (height - scaled.height) // 2))
    return {"width": width, "height": height, "rgba": base64.b64encode(result.tobytes()).decode("ascii")}


@router.post("/projects/{project_id}/assets/{asset_id}/import", response_model=PixelCandidate)
def import_image(project_id: PixelId, asset_id: PixelId, file: UploadFile = File(...), conversion: bool = False,
                 db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    project = _project(db, project_id)
    asset = next((item for item in project.document.assets if item.id == asset_id), None)
    if asset is None:
        raise ApiError("not_found", "Pixel asset not found", 404)
    if asset.approved:
        raise ApiError("pixel_approved", "Duplicate an approved asset to edit a new version", 409)
    settings = get_settings()
    maximum = settings.max_upload_mb * 1024 * 1024
    raw = file.file.read(maximum + 1)
    if len(raw) > maximum:
        raise ApiError("file_too_large", f"Uploads are limited to {settings.max_upload_mb} MB", 413)
    size = (asset.width, asset.height)
    try:
        with Image.open(BytesIO(raw), formats=["PNG", "JPEG", "WEBP"]) as image:
            if image.width * image.height > settings.max_image_pixels:
                raise ApiError("invalid_input", f"Choose an image of at most {settings.max_image_pixels:,} pixels", 422)
            if not conversion and image.size != size:
                raise ApiError("invalid_input", f"Sprite import requires {size[0]} x {size[1]} pixels", 422)
            pixels = ImageOps.exif_transpose(image).convert("RGBA") if conversion else image.convert("RGBA")
            if conversion:
                scale = min(size[0] / pixels.width, size[1] / pixels.height)
                fitted = (max(1, round(pixels.width * scale)), max(1, round(pixels.height * scale)))
                pixels = pixels.resize(fitted, Image.Resampling.NEAREST)
    except (OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ApiError("invalid_input", "Choose a valid PNG, JPEG, or WebP image", 422) from exc
    result = Image.new("RGBA", size)
    result.paste(pixels, ((size[0] - pixels.width) // 2, (size[1] - pixels.height) // 2))
    if conversion and result.getchannel("A").getextrema()[0] > 0:
        ImageDraw.floodfill(result, (0, 0), (0, 0, 0, 0), thresh=32)
    return {"width": size[0], "height": size[1], "rgba": base64.b64encode(result.tobytes()).decode("ascii")}


@router.get("/projects/{project_id}/export", response_model=PixelArchive)
def export_project(project_id: PixelId, asset: PixelId | None = None, db: Session = Depends(get_db),
                   _: Device = Depends(current_device)) -> dict:
    project = _project(db, project_id)
    try:
        data = export_assets(project.document, asset)
    except ValueError as e:
        raise ApiError("invalid_input", str(e), 422) from e
    return {"archive": base64.b64encode(data).decode("ascii")}
