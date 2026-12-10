"""Media storage, upload validation, output ingestion and thumbnails.

Uploads are decoded with Pillow (rejecting anything that is not a real JPEG/PNG/WebP image),
EXIF-orientation corrected and re-encoded as PNG, which drops embedded metadata and any
non-image payload. Generated videos are remuxed with ``+faststart`` (moov atom first) so they
stream and play in iOS Photos, AVPlayer, Android and browsers; anything that is not
H.264/yuv420p is re-encoded (NVENC when available).
"""

from __future__ import annotations

import datetime as dt
import json
import logging
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy.orm import Session

from studio.config import get_settings
from studio.db import Media, new_id

log = logging.getLogger(__name__)
ALLOWED_UPLOAD_FORMATS = {"JPEG", "PNG", "WEBP"}
VIDEO_UPLOAD_INPUT_OPTIONS = ["-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,webm"]
THUMB_SIZE = 512
Image.MAX_IMAGE_PIXELS = get_settings().max_image_pixels


class MediaError(Exception):
    def __init__(self, code: str, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.code, self.status = code, status


def media_root() -> Path:
    return get_settings().media_path.resolve()


def safe_path(rel: str) -> Path:
    root = media_root()
    p = (root / rel).resolve()
    if not p.is_relative_to(root):
        raise MediaError("invalid_path", "path outside media directory", 400)
    return p


def _dated_dir(kind: str) -> tuple[Path, str]:
    d = dt.datetime.now(dt.UTC)
    rel = f"{kind}/{d:%Y}/{d:%m}"
    p = media_root() / rel
    p.mkdir(parents=True, exist_ok=True)
    return p, rel


def _thumb_image(src: Image.Image, mid: str) -> str:
    out_dir, rel = _dated_dir("thumbnails")
    im = src.copy()
    im.thumbnail((THUMB_SIZE, THUMB_SIZE), Image.Resampling.LANCZOS)
    if im.mode not in ("RGB", "L"):
        im = im.convert("RGB")
    name = f"{mid}.jpg"
    im.save(out_dir / name, "JPEG", quality=85, optimize=True)
    return f"{rel}/{name}"


def save_upload(sess: Session, data: bytes, filename: str | None) -> Media:
    s = get_settings()
    if len(data) > s.max_upload_mb * 1024 * 1024:
        raise MediaError("file_too_large", f"uploads are limited to {s.max_upload_mb} MB", 413)
    tmp = media_root() / "tmp" / f"upload-{new_id()}"
    tmp.parent.mkdir(parents=True, exist_ok=True)
    tmp.write_bytes(data)
    try:
        try:
            with Image.open(tmp) as probe:
                fmt = probe.format
                probe.verify()
        except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as e:
            raise MediaError("invalid_image", "file is not a valid JPEG, PNG or WebP image", 415) from e
        if fmt not in ALLOWED_UPLOAD_FORMATS:
            raise MediaError("unsupported_format", f"{fmt} is not supported; use JPEG, PNG or WebP", 415)
        with Image.open(tmp) as im:
            im = ImageOps.exif_transpose(im)
            if im.width < 64 or im.height < 64:
                raise MediaError("image_too_small", "images must be at least 64x64", 422)
            if im.width > 8192 or im.height > 8192:
                raise MediaError("image_too_large", "images must be at most 8192 px per side", 422)
            im = im.convert("RGBA" if im.mode in ("RGBA", "LA", "P") else "RGB")
            mid = new_id()
            out_dir, rel = _dated_dir("image/inputs" if s.account_mode else "inputs")
            name = f"{mid}.png"
            im.save(out_dir / name, "PNG", optimize=False)
            thumb = _thumb_image(im, mid)
            w, h = im.size
    finally:
        tmp.unlink(missing_ok=True)
    m = Media(
        id=mid, kind="image", role="input", rel_path=f"{rel}/{name}", thumb_rel_path=thumb, mime="image/png",
        bytes=(out_dir / name).stat().st_size, width=w, height=h,
        meta={"original_filename": (filename or "")[:200], "original_format": fmt},
    )
    sess.add(m)
    sess.flush()
    return m


def save_video_upload(sess: Session, src: Path, filename: str | None) -> Media:
    """Validate and remux a short source clip into the current account's private media directory."""
    try:
        info = ffprobe(src, video_upload=True)
    except (subprocess.SubprocessError, ValueError, KeyError, OSError) as exc:
        raise MediaError("invalid_video", "file is not a readable video", 415) from exc
    if (not info["width"] or not info["height"] or info["codec"] not in {"h264", "hevc", "vp9", "av1"}
            or not 2 <= info["duration_s"] <= 10 or max(info["width"], info["height"]) > 1920):
        raise MediaError("invalid_video", "video must be 2-10 seconds, at most 1920 px per side", 422)
    mid = new_id()
    out_dir, rel = _dated_dir("video/inputs" if get_settings().account_mode else "inputs")
    dest = out_dir / f"{mid}.mp4"
    thumb: str | None = None
    try:
        # Explicit streams and no metadata: avoid copying subtitles, attachments or source tags.
        subprocess.run(
            ["ffmpeg", "-y", "-v", "error", *VIDEO_UPLOAD_INPUT_OPTIONS, "-i", str(src),
             "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1",
             "-c:v", "libx264", "-crf", "19", "-pix_fmt", "yuv420p",
             "-c:a", "aac", "-movflags", "+faststart", str(dest)],
            check=True, timeout=180,
        )
        info = ffprobe(dest)
        thumb = _video_thumb(dest, mid)
    except (subprocess.SubprocessError, OSError) as exc:
        dest.unlink(missing_ok=True)
        if thumb:
            safe_path(thumb).unlink(missing_ok=True)
        raise MediaError("invalid_video", "could not process video", 415) from exc
    m = Media(id=mid, kind="video", role="input", rel_path=f"{rel}/{dest.name}",
              thumb_rel_path=thumb, mime="video/mp4", bytes=dest.stat().st_size,
              width=info["width"], height=info["height"], frames=info["frames"], fps=info["fps"],
              duration_s=info["duration_s"], meta={"original_filename": (filename or "")[:200]})
    sess.add(m)
    sess.flush()
    return m


def ffprobe(path: Path, *, video_upload: bool = False) -> dict[str, Any]:
    input_options = VIDEO_UPLOAD_INPUT_OPTIONS if video_upload else []
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries",
         "stream=codec_type,codec_name,pix_fmt,width,height,nb_frames,r_frame_rate:format=duration",
         "-of", "json", *input_options, str(path)],
        capture_output=True, text=True, check=True, timeout=60,
    )
    j = json.loads(r.stdout)
    v = next((s for s in j.get("streams", []) if s.get("codec_type") == "video"), {})
    a = next((s for s in j.get("streams", []) if s.get("codec_type") == "audio"), None)
    num, den = (v.get("r_frame_rate") or "0/1").split("/")
    return {
        "codec": v.get("codec_name"), "pix_fmt": v.get("pix_fmt"), "width": v.get("width"),
        "height": v.get("height"), "frames": int(v["nb_frames"]) if v.get("nb_frames", "").isdigit() else None,
        "fps": round(int(num) / int(den), 3) if int(den) else None,
        "duration_s": round(float(j.get("format", {}).get("duration", 0) or 0), 3),
        "audio_codec": a.get("codec_name") if a else None,
    }


_NVENC: bool | None = None


def has_nvenc() -> bool:
    global _NVENC
    if _NVENC is None:
        # FFmpeg can list NVENC even when it cannot open an NVIDIA device.
        try:
            result = subprocess.run(
                ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=s=256x256",
                 "-frames:v", "1", "-c:v", "h264_nvenc", "-f", "null", "-"],
                capture_output=True, check=False, timeout=15,
            )
            _NVENC = result.returncode == 0
        except subprocess.TimeoutExpired:
            log.debug("NVENC probe timed out; using CPU video encoding")
            _NVENC = False
    return _NVENC


def finalize_video(src: Path, dest: Path) -> dict[str, Any]:
    """Produce an MP4 that plays everywhere: H.264, yuv420p, AAC if audio, moov atom first."""
    info = ffprobe(src)
    compatible = info["codec"] == "h264" and info["pix_fmt"] == "yuv420p" and info["audio_codec"] in (None, "aac")
    if compatible:
        cmd = ["ffmpeg", "-y", "-v", "error", "-i", str(src), "-c", "copy", "-movflags", "+faststart", str(dest)]
    else:
        nvenc = ["-c:v", "h264_nvenc", "-preset", "p6", "-cq", "19"]
        venc = nvenc if has_nvenc() else ["-c:v", "libx264", "-crf", "18"]
        cmd = ["ffmpeg", "-y", "-v", "error", "-i", str(src), *venc, "-pix_fmt", "yuv420p",
               "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", str(dest)]
    subprocess.run(cmd, check=True, timeout=600)
    out = ffprobe(dest)
    out["reencoded"] = not compatible
    return out


def _video_thumb(video: Path, mid: str) -> str:
    out_dir, rel = _dated_dir("thumbnails")
    name = f"{mid}.jpg"
    subprocess.run(
        # thumbnail=48: the most typical of the first ~2 s of frames, so a fade from black isn't the picture.
        ["ffmpeg", "-y", "-v", "error", "-i", str(video), "-frames:v", "1",
         "-vf", f"thumbnail=48,scale='min({THUMB_SIZE},iw)':-2", "-q:v", "3", str(out_dir / name)],
        check=True, timeout=60,
    )
    return f"{rel}/{name}"


def ingest_output(sess: Session, src: Path, kind: str, *, job_id: str, model_id: str, prompt: str,
                  source_media_ids: list[str], meta: dict[str, Any]) -> Media:
    mid = new_id()
    if kind == "image":
        out_dir, rel = _dated_dir("image/outputs" if get_settings().account_mode else "outputs")
        name = f"{mid}{src.suffix.lower()}"
        dest = out_dir / name
        shutil.copy2(src, dest)
        with Image.open(dest) as im:
            w, h = im.size
            thumb = _thumb_image(im, mid)
        m = Media(id=mid, kind="image", role="output", rel_path=f"{rel}/{name}", thumb_rel_path=thumb,
                  mime="image/png" if dest.suffix == ".png" else "image/jpeg", bytes=dest.stat().st_size,
                  width=w, height=h, job_id=job_id, model_id=model_id, prompt=prompt,
                  source_media_ids=source_media_ids, meta=meta)
    else:
        out_dir, rel = _dated_dir("video/outputs" if get_settings().account_mode else "outputs")
        name = f"{mid}.mp4"
        dest = out_dir / name
        info = finalize_video(src, dest)
        thumb = _video_thumb(dest, mid)
        m = Media(id=mid, kind="video", role="output", rel_path=f"{rel}/{name}", thumb_rel_path=thumb,
                  mime="video/mp4", bytes=dest.stat().st_size, width=info["width"], height=info["height"],
                  frames=info["frames"], fps=info["fps"], duration_s=info["duration_s"], job_id=job_id,
                  model_id=model_id, prompt=prompt, source_media_ids=source_media_ids,
                  meta={**meta, "video": info})
    sess.add(m)
    sess.flush()
    return m


def media_dict(m: Media) -> dict[str, Any]:
    return {
        "id": m.id, "kind": m.kind, "role": m.role, "mime": m.mime, "bytes": m.bytes,
        "width": m.width, "height": m.height, "frames": m.frames, "fps": m.fps, "duration_s": m.duration_s,
        "job_id": m.job_id, "model_id": m.model_id, "prompt": m.prompt, "title": m.title,
        "favorite": m.favorite, "source_media_ids": m.source_media_ids, "meta": m.meta,
        "created_at": m.created_at.isoformat(),
        "urls": {
            "file": f"/api/v1/media/{m.id}/download",
            "stream": f"/api/v1/media/{m.id}/stream",
            "thumbnail": f"/api/v1/media/{m.id}/thumbnail",
        },
    }


def trash_path(rel: str) -> Path:
    """Where soft_delete keeps the file stored at `rel` while it is in the trash."""
    return media_root() / "trash" / safe_path(rel).name


def soft_delete(m: Media) -> None:
    """Move the file into media/trash and mark deleted. Nothing is destroyed automatically."""
    trash = media_root() / "trash"
    trash.mkdir(parents=True, exist_ok=True)
    for rel in (m.rel_path, m.thumb_rel_path):
        if not rel:
            continue
        p = safe_path(rel)
        if p.exists():
            shutil.move(str(p), trash_path(rel))
    m.deleted_at = dt.datetime.now(dt.UTC)


def recycle(paths: list[Path]) -> None:
    """Move files to the PC's Recycle Bin, where they can still be restored. Raises MediaError when Windows
    could not move every one of them (nothing is ever deleted outright here)."""
    paths = [p for p in paths if p.exists()]
    if not paths:
        return
    if sys.platform != "win32":
        raise MediaError("unsupported", "Moving files to the Recycle Bin needs Windows.", 501)
    import ctypes
    from ctypes import wintypes

    class SHFileOpStruct(ctypes.Structure):
        _fields_ = [("hwnd", wintypes.HWND), ("wFunc", wintypes.UINT), ("pFrom", wintypes.LPCWSTR),
                    ("pTo", wintypes.LPCWSTR), ("fFlags", ctypes.c_ushort), ("fAnyOperationsAborted", wintypes.BOOL),
                    ("hNameMappings", ctypes.c_void_p), ("lpszProgressTitle", wintypes.LPCWSTR)]

    fo_delete, fof_silent, fof_noconfirmation, fof_allowundo, fof_noerrorui = 3, 0x4, 0x10, 0x40, 0x400
    # SHFileOperation takes a list of absolute paths, each ended by a NUL, the list ended by a second NUL.
    buf = ctypes.create_unicode_buffer("\0".join(str(p.resolve()) for p in paths) + "\0\0")
    op = SHFileOpStruct(None, fo_delete, ctypes.cast(buf, wintypes.LPCWSTR), None,
                        fof_allowundo | fof_noconfirmation | fof_silent | fof_noerrorui, False, None, None)
    rc = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))
    if rc or op.fAnyOperationsAborted or any(p.exists() for p in paths):
        raise MediaError("recycle_failed", f"Windows could not move the files to the Recycle Bin (code {rc}).", 500)


def purge(sess: Session, m: Media) -> None:
    """Delete permanently from the studio: the file and thumbnail go from media/trash to the PC's Recycle Bin,
    then the item is removed. Only for items already in the trash."""
    recycle([trash_path(rel) for rel in (m.rel_path, m.thumb_rel_path) if rel])
    sess.delete(m)
    sess.flush()


def restore(m: Media) -> None:
    """Undo soft_delete: move the file and thumbnail back out of media/trash and clear the mark."""
    for rel in (m.rel_path, m.thumb_rel_path):
        if not rel:
            continue
        p = safe_path(rel)
        kept = trash_path(rel)
        if kept.exists() and not p.exists():
            p.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(kept), p)
    m.deleted_at = None
