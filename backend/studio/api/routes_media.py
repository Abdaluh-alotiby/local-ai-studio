"""Media upload, gallery listing, streaming with HTTP Range, collections."""

from __future__ import annotations

import datetime as dt
import mimetypes
import re
from collections.abc import Iterator

from fastapi import APIRouter, Depends, File, Header, Query, Request, UploadFile
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from studio.api.deps import current_device, get_db
from studio.api.errors import ApiError
from studio.api.schemas import (
    ERROR_RESPONSES,
    BatchDeleted,
    CollectionList,
    CollectionOut,
    MediaDeleted,
    MediaList,
    MediaOut,
    MediaPurged,
    MediaRestored,
    Ok,
)
from studio.auth import audit
from studio.config import get_settings
from studio.db import Collection, CollectionItem, Device, Job, Media, new_id
from studio.media import (
    MediaError,
    media_dict,
    media_root,
    purge,
    restore,
    safe_path,
    save_upload,
    save_video_upload,
    soft_delete,
    trash_path,
)

router = APIRouter(prefix="/api/v1", tags=["media"], responses=ERROR_RESPONSES)
RANGE_RE = re.compile(r"bytes=(\d*)-(\d*)$")
CHUNK = 1024 * 1024
ALLOWED_UPLOAD_TYPES = {"image/jpeg", "image/png", "image/webp", "application/octet-stream"}


def _media(db: Session, mid: str) -> Media:
    m = db.get(Media, mid)
    if not m or m.deleted_at:
        raise ApiError("not_found", "media not found", 404)
    return m


@router.post("/media/upload", status_code=201, response_model=MediaOut)
async def upload(request: Request, file: UploadFile = File(...), db: Session = Depends(get_db),
                 dev: Device = Depends(current_device)) -> dict:
    s = get_settings()
    if file.content_type not in ALLOWED_UPLOAD_TYPES:
        raise ApiError("unsupported_media_type", "upload a JPEG, PNG or WebP image", 415)
    limit = s.max_upload_mb * 1024 * 1024
    data = await file.read(limit + 1)
    if len(data) > limit:
        raise ApiError("file_too_large", f"uploads are limited to {s.max_upload_mb} MB", 413)
    m = save_upload(db, data, file.filename)
    audit(db, "media.upload", device_id=dev.id, target=m.id, bytes=m.bytes)
    return media_dict(m)


@router.post("/media/upload-video", status_code=201, response_model=MediaOut)
async def upload_video(file: UploadFile = File(...), db: Session = Depends(get_db),
                       dev: Device = Depends(current_device)) -> dict:
    limit = get_settings().max_video_upload_mb * 1024 * 1024
    tmp = media_root() / "tmp" / f"upload-{new_id()}"
    tmp.parent.mkdir(parents=True, exist_ok=True)
    size = 0
    try:
        with tmp.open("wb") as dest:
            while chunk := await file.read(CHUNK):
                size += len(chunk)
                if size > limit:
                    raise ApiError("file_too_large", "video upload exceeds the configured limit", 413)
                dest.write(chunk)
        m = await run_in_threadpool(save_video_upload, db, tmp, file.filename)
        audit(db, "media.upload", device_id=dev.id, target=m.id, bytes=m.bytes)
        return media_dict(m)
    finally:
        tmp.unlink(missing_ok=True)


@router.get("/media", response_model=MediaList)
def list_media(
    kind: str | None = Query(None, pattern="^(image|video)$"),
    role: str = Query("output", pattern="^(input|output|all)$"),
    favorite: bool | None = None,
    q: str | None = Query(None, max_length=200),
    collection_id: str | None = None,
    sort: str = Query("newest", pattern="^(newest|oldest)$"),
    limit: int = Query(40, ge=1, le=200),
    cursor: str | None = None,
    trashed: bool = Query(False, description="List what is in the trash instead (restore with POST /media/restore)"),
    db: Session = Depends(get_db),
    _: Device = Depends(current_device),
) -> dict:
    stmt = select(Media).where(Media.deleted_at.is_not(None) if trashed else Media.deleted_at.is_(None))
    if kind:
        stmt = stmt.where(Media.kind == kind)
    if role != "all":
        stmt = stmt.where(Media.role == role)
    if favorite is not None:
        stmt = stmt.where(Media.favorite.is_(favorite))
    if q:
        like = f"%{q.replace('%', '').replace('_', '')}%"
        stmt = stmt.where(or_(Media.prompt.ilike(like), Media.title.ilike(like)))
    if collection_id:
        stmt = stmt.join(CollectionItem, CollectionItem.media_id == Media.id).where(
            CollectionItem.collection_id == collection_id)
    if cursor:
        c = dt.datetime.fromisoformat(cursor)
        stmt = stmt.where(Media.created_at < c if sort == "newest" else Media.created_at > c)
    order = Media.created_at.desc() if sort == "newest" else Media.created_at.asc()
    rows = db.scalars(stmt.order_by(order).limit(limit + 1)).all()
    items = rows[:limit]
    return {"items": [media_dict(m) for m in items],
            "next_cursor": items[-1].created_at.isoformat() if len(rows) > limit else None}


@router.get("/media/{mid}", response_model=MediaOut)
def get_media(mid: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    return media_dict(_media(db, mid))


@router.get("/media/{mid}/thumbnail")
def thumbnail(mid: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> FileResponse:
    m = db.get(Media, mid)  # trashed items too, so the Trash view can show what it holds
    if not m or not m.thumb_rel_path:
        raise ApiError("not_found", "no thumbnail", 404)
    p = trash_path(m.thumb_rel_path) if m.deleted_at else safe_path(m.thumb_rel_path)
    if not p.exists():
        raise ApiError("not_found", "no thumbnail", 404)
    return FileResponse(p, media_type="image/jpeg",
                        headers={"Cache-Control": "private, max-age=31536000, immutable"})


@router.get("/media/{mid}/download")
def download(mid: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> FileResponse:
    m = _media(db, mid)
    p = safe_path(m.rel_path)
    ext = mimetypes.guess_extension(m.mime) or p.suffix
    return FileResponse(p, media_type=m.mime, filename=f"local-ai-studio-{m.id[:8]}{ext}",
                        headers={"Cache-Control": "private, max-age=31536000, immutable"})


def _iter_file(path, start: int, end: int) -> Iterator[bytes]:
    with path.open("rb") as fh:
        fh.seek(start)
        remaining = end - start + 1
        while remaining > 0:
            chunk = fh.read(min(CHUNK, remaining))
            if not chunk:
                break
            remaining -= len(chunk)
            yield chunk


@router.head("/media/{mid}/stream", operation_id="head_media_stream")
def stream_head(mid: str, request: Request, range_: str | None = Header(default=None, alias="range"),
                db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> Response:
    return stream(mid, request, range_, db, dev)


@router.get("/media/{mid}/stream", operation_id="stream_media")
def stream(mid: str, request: Request, range_: str | None = Header(default=None, alias="range"),
           db: Session = Depends(get_db), _: Device = Depends(current_device)) -> Response:
    """Byte-range streaming (RFC 7233) so native players can seek and start quickly."""
    m = _media(db, mid)
    p = safe_path(m.rel_path)
    size = p.stat().st_size
    headers = {"Accept-Ranges": "bytes", "Content-Type": m.mime, "Cache-Control": "private, max-age=3600"}
    start, end, status = 0, size - 1, 200
    if range_:
        mt = RANGE_RE.match(range_.strip())
        if not mt or (not mt.group(1) and not mt.group(2)):
            return Response(status_code=416, headers={"Content-Range": f"bytes */{size}"})
        if mt.group(1):
            start = int(mt.group(1))
            end = int(mt.group(2)) if mt.group(2) else size - 1
        else:  # suffix range: last N bytes
            start = max(0, size - int(mt.group(2)))
        end = min(end, size - 1)
        if start > end or start >= size:
            return Response(status_code=416, headers={"Content-Range": f"bytes */{size}"})
        status = 206
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
    headers["Content-Length"] = str(end - start + 1)
    if request.method == "HEAD":
        return Response(status_code=status, headers=headers)
    return StreamingResponse(_iter_file(p, start, end), status_code=status, headers=headers, media_type=m.mime)


class MediaPatch(BaseModel):
    favorite: bool | None = None
    title: str | None = Field(default=None, max_length=200)


@router.patch("/media/{mid}", response_model=MediaOut)
def patch_media(mid: str, body: MediaPatch, db: Session = Depends(get_db),
                _: Device = Depends(current_device)) -> dict:
    m = _media(db, mid)
    if body.favorite is not None:
        m.favorite = body.favorite
    if body.title is not None:
        m.title = body.title
    return media_dict(m)


@router.delete("/media/{mid}", response_model=MediaDeleted)
def delete_media(mid: str, db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> dict:
    m = _media(db, mid)
    soft_delete(m)
    audit(db, "media.deleted", device_id=dev.id, target=mid)
    return {"deleted": mid, "recoverable": True}


class BatchDelete(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=200)


@router.post("/media/batch-delete", response_model=BatchDeleted)
def batch_delete(body: BatchDelete, db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> dict:
    done = []
    for mid in body.ids:
        m = db.get(Media, mid)
        if m and not m.deleted_at:
            soft_delete(m)
            done.append(mid)
    audit(db, "media.batch_deleted", device_id=dev.id, count=len(done))
    return {"deleted": done}


@router.post("/media/restore", response_model=MediaRestored)
def restore_media(body: BatchDelete, db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> dict:
    """Undo a delete: bring pictures and videos back out of the trash."""
    done = []
    for mid in body.ids:
        m = db.get(Media, mid)
        if m and m.deleted_at:
            restore(m)
            done.append(mid)
    audit(db, "media.restored", device_id=dev.id, count=len(done))
    return {"restored": done}


@router.post("/media/purge", response_model=MediaPurged)
def purge_media(body: BatchDelete, db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> dict:
    """Delete permanently: items already in the trash leave the studio, and their files go to the PC's Recycle
    Bin (restorable there with Windows). Items a queued or running job still reads are skipped."""
    waiting = db.scalars(select(Job).where(Job.status.not_in(("completed", "failed", "cancelled", "interrupted"))))
    busy = {mid for j in waiting for mid in (j.input_media_ids or [])}
    done, skipped = [], []
    for mid in dict.fromkeys(body.ids):
        m = db.get(Media, mid)
        if not m or not m.deleted_at or mid in busy:
            skipped.append(mid)
            continue
        try:
            purge(db, m)
        except MediaError:
            skipped.append(mid)
            continue
        done.append(mid)
    audit(db, "media.purged", device_id=dev.id, count=len(done))
    return {"purged": done, "skipped": skipped}


# ---- collections ------------------------------------------------------------------------------
class CollectionBody(BaseModel):
    name: str = Field(min_length=1, max_length=100)


class ItemsBody(BaseModel):
    media_ids: list[str] = Field(min_length=1, max_length=200)


@router.get("/collections", response_model=CollectionList)
def list_collections(db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    rows = db.scalars(select(Collection).order_by(Collection.created_at.desc())).all()
    out = []
    for c in rows:
        ids = db.scalars(select(CollectionItem.media_id).where(CollectionItem.collection_id == c.id)).all()
        out.append({"id": c.id, "name": c.name, "count": len(ids), "cover_media_id": ids[0] if ids else None,
                    "created_at": c.created_at.isoformat()})
    return {"items": out}


@router.post("/collections", status_code=201, response_model=CollectionOut)
def create_collection(body: CollectionBody, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    c = Collection(name=body.name)
    db.add(c)
    db.flush()
    return {"id": c.id, "name": c.name, "count": 0}


@router.post("/collections/{cid}/items", response_model=Ok)
def add_items(cid: str, body: ItemsBody, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    if not db.get(Collection, cid):
        raise ApiError("not_found", "collection not found", 404)
    for mid in body.media_ids:
        if db.get(Media, mid) and not db.get(CollectionItem, (cid, mid)):
            db.add(CollectionItem(collection_id=cid, media_id=mid))
    return {"ok": True}


@router.delete("/collections/{cid}/items/{mid}", response_model=Ok)
def remove_item(cid: str, mid: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    item = db.get(CollectionItem, (cid, mid))
    if item:
        db.delete(item)
    return {"ok": True}


@router.delete("/collections/{cid}", response_model=Ok)
def delete_collection(cid: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    c = db.get(Collection, cid)
    if c:
        db.delete(c)
    return {"ok": True}
