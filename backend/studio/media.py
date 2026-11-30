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
import shutil
import subprocess
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy.orm import Session

from studio.config import get_settings
from studio.db import Media, new_id

ALLOWED_UPLOAD_FORMATS = {"JPEG", "PNG", "WEBP"}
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
            out_dir, rel = _dated_dir("inputs")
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


def ffprobe(path: Path) -> dict[str, Any]:
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries",
         "stream=codec_type,codec_name,pix_fmt,width,height,nb_frames,r_frame_rate:format=duration",
         "-of", "json", str(path)],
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
        r = subprocess.run(["ffmpeg", "-hide_banner", "-encoders"], capture_output=True, text=True, check=False)
        _NVENC = "h264_nvenc" in r.stdout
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
        ["ffmpeg", "-y", "-v", "error", "-i", str(video), "-frames:v", "1",
         "-vf", f"scale='min({THUMB_SIZE},iw)':-2", "-q:v", "3", str(out_dir / name)],
        check=True, timeout=60,
    )
    return f"{rel}/{name}"


def ingest_output(sess: Session, src: Path, kind: str, *, job_id: str, model_id: str, prompt: str,
                  source_media_ids: list[str], meta: dict[str, Any]) -> Media:
    mid = new_id()
    if kind == "image":
        out_dir, rel = _dated_dir("outputs")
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
        out_dir, rel = _dated_dir("outputs")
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


def soft_delete(m: Media) -> None:
    """Move the file into media/trash and mark deleted. Nothing is destroyed automatically."""
    trash = media_root() / "trash"
    trash.mkdir(parents=True, exist_ok=True)
    for rel in (m.rel_path, m.thumb_rel_path):
        if not rel:
            continue
        p = safe_path(rel)
        if p.exists():
            shutil.move(str(p), trash / p.name)
    m.deleted_at = dt.datetime.now(dt.UTC)
