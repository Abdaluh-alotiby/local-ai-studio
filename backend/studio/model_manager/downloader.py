"""Resumable, integrity-verified model downloads.

* Downloads only URLs built from the pinned registry (never client-supplied URLs).
* Streams to ``<name>.part`` with HTTP Range resume, hashing as it goes.
* Verifies size and SHA-256 before atomically renaming into place.
* Records verified files in ``.verified.json`` so files shared between models (for example the
  umt5 text encoder) are downloaded and hashed once.
* Runs synchronously; callers run it in a thread so the event loop is never blocked.
* Holds an OS-level exclusive lock per file (``<name>.lock``) so the gateway and the CLI can never append
  to the same ``.part`` at once. The OS drops the lock when the process dies, so a crash leaves no stale lock.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import sys
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path

import httpx

from studio.model_manager.registry import ModelFile, Registry

CHUNK = 4 * 1024 * 1024
USER_AGENT = "local-ai-studio/0.1 (model-downloader)"


class DownloadCancelled(Exception):
    pass


class DownloadError(Exception):
    pass


class DownloadBusy(DownloadError):
    """Another process is already downloading this file."""


@contextmanager
def file_lock(target: Path) -> Iterator[None]:
    """Non-blocking exclusive lock on ``<target>.lock``; raises DownloadBusy if another process holds it."""
    lock_path = target.with_name(target.name + ".lock")
    fh = lock_path.open("a+b")
    acquired = False
    try:
        try:
            if sys.platform == "win32":
                import msvcrt

                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as e:
            raise DownloadBusy(f"{target.name} is already being downloaded by another process") from e
        acquired = True
        yield
    finally:
        if acquired and sys.platform == "win32":
            import msvcrt

            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
            fh.close()
            # Windows cannot delete a file another process has open, so this never removes a live lock.
            try:
                lock_path.unlink()
            except OSError:
                pass
        elif acquired:
            # POSIX: unlink while still holding the lock; unlinking after release could remove a newer holder's file.
            lock_path.unlink(missing_ok=True)
            fh.close()
        else:
            fh.close()


@dataclass
class Progress:
    file_id: str
    filename: str
    total: int
    done: int = 0
    bytes_per_s: float = 0.0
    state: str = "pending"  # pending|downloading|verifying|complete|failed|cancelled|paused
    error: str | None = None


@dataclass
class DownloadControl:
    cancel: threading.Event = field(default_factory=threading.Event)
    pause: threading.Event = field(default_factory=threading.Event)


class VerifiedIndex:
    """Tracks files whose hash was verified, keyed by relative path, invalidated on size/mtime change."""

    def __init__(self, models_root: Path) -> None:
        self.path = models_root / ".verified.json"
        self._lock = threading.Lock()

    def _read(self) -> dict:
        try:
            return json.loads(self.path.read_text("utf-8"))
        except (FileNotFoundError, json.JSONDecodeError):
            return {}

    def is_verified(self, rel: str, f: ModelFile, p: Path) -> bool:
        entry = self._read().get(rel)
        if not entry or not p.exists():
            return False
        st = p.stat()
        return (
            entry.get("sha256") == f.sha256
            and entry.get("size") == st.st_size == f.size
            and abs(entry.get("mtime", 0) - st.st_mtime) < 1
        )

    def mark(self, rel: str, f: ModelFile, p: Path) -> None:
        with self._lock:
            data = self._read()
            st = p.stat()
            data[rel] = {"sha256": f.sha256, "size": st.st_size, "mtime": st.st_mtime}
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, indent=2), "utf-8")
            os.replace(tmp, self.path)


def file_status(reg: Registry, f: ModelFile, models_root: Path) -> str:
    """Return 'verified', 'present' (exists, unverified), 'partial', or 'missing'."""
    p = reg.local_path(f, models_root)
    if VerifiedIndex(models_root).is_verified(f"{f.dest}/{f.filename}", f, p):
        return "verified"
    if p.exists():
        return "present"
    if p.with_name(p.name + ".part").exists():
        return "partial"
    return "missing"


def missing_bytes(reg: Registry, files: list[ModelFile], models_root: Path) -> int:
    total = 0
    for f in files:
        st = file_status(reg, f, models_root)
        if st in ("verified", "present"):
            continue
        part = reg.local_path(f, models_root).with_name(f.filename + ".part")
        total += f.size - (part.stat().st_size if part.exists() else 0)
    return total


def check_disk_space(models_root: Path, needed: int, margin_gb: int) -> None:
    models_root.mkdir(parents=True, exist_ok=True)
    free = shutil.disk_usage(models_root).free
    if free - needed < margin_gb * 1024**3:
        raise DownloadError(
            f"Not enough disk space: need {needed / 1e9:.1f} GB plus a {margin_gb} GB safety margin, "
            f"{free / 1e9:.1f} GB free on {models_root.anchor}"
        )


def _hash_file(p: Path, h: hashlib._Hash, ctl: DownloadControl | None) -> None:
    with p.open("rb") as fh:
        while chunk := fh.read(CHUNK):
            if ctl and ctl.cancel.is_set():
                raise DownloadCancelled()
            h.update(chunk)


def download_file(
    reg: Registry,
    f: ModelFile,
    models_root: Path,
    on_progress: Callable[[Progress], None] | None = None,
    ctl: DownloadControl | None = None,
    hf_token: str | None = None,
) -> Path:
    dest = reg.local_path(f, models_root)
    dest.parent.mkdir(parents=True, exist_ok=True)
    with file_lock(dest):
        return _download_file_locked(reg, f, models_root, dest, on_progress, ctl, hf_token)


def _download_file_locked(
    reg: Registry,
    f: ModelFile,
    models_root: Path,
    dest: Path,
    on_progress: Callable[[Progress], None] | None,
    ctl: DownloadControl | None,
    hf_token: str | None,
) -> Path:
    rel = f"{f.dest}/{f.filename}"
    index = VerifiedIndex(models_root)
    prog = Progress(file_id=f.id, filename=f.filename, total=f.size)

    def emit() -> None:
        if on_progress:
            on_progress(prog)

    if index.is_verified(rel, f, dest):
        prog.done, prog.state = f.size, "complete"
        emit()
        return dest

    # Existing complete file that was never verified (for example copied in by hand).
    if dest.exists() and dest.stat().st_size == f.size:
        prog.state, prog.done = "verifying", f.size
        emit()
        h = hashlib.sha256()
        _hash_file(dest, h, ctl)
        if h.hexdigest() == f.sha256:
            index.mark(rel, f, dest)
            prog.state = "complete"
            emit()
            return dest
        dest.unlink()  # corrupt; re-download

    part = dest.with_name(dest.name + ".part")
    h = hashlib.sha256()
    offset = part.stat().st_size if part.exists() else 0
    if offset > f.size:
        part.unlink()
        offset = 0
    if offset:
        _hash_file(part, h, ctl)
    prog.done = offset
    prog.state = "downloading"
    emit()

    headers = {"User-Agent": USER_AGENT}
    if hf_token:
        headers["Authorization"] = f"Bearer {hf_token}"
    if offset:
        headers["Range"] = f"bytes={offset}-"

    attempts = 0
    while prog.done < f.size:
        try:
            with httpx.Client(follow_redirects=True, timeout=httpx.Timeout(30, read=120)) as client:
                with client.stream("GET", reg.url_for(f), headers=headers) as r:
                    if r.status_code in (401, 403):
                        raise DownloadError(
                            f"{f.filename}: access denied ({r.status_code}). If the model is gated, accept "
                            "its license on Hugging Face and set HF_TOKEN on the server."
                        )
                    if offset and r.status_code == 200:
                        # Server ignored Range: restart from scratch.
                        part.unlink(missing_ok=True)
                        h, offset, prog.done = hashlib.sha256(), 0, 0
                    elif r.status_code not in (200, 206):
                        raise DownloadError(f"{f.filename}: HTTP {r.status_code}")
                    window_start, window_bytes = time.monotonic(), 0
                    with part.open("ab") as out:
                        for chunk in r.iter_bytes(CHUNK):
                            if ctl and ctl.cancel.is_set():
                                prog.state = "cancelled"
                                emit()
                                raise DownloadCancelled()
                            if ctl and ctl.pause.is_set():
                                prog.state = "paused"
                                emit()
                                return part
                            out.write(chunk)
                            h.update(chunk)
                            prog.done += len(chunk)
                            window_bytes += len(chunk)
                            now = time.monotonic()
                            if now - window_start >= 1.0:
                                prog.bytes_per_s = window_bytes / (now - window_start)
                                window_start, window_bytes = now, 0
                                emit()
            attempts = 0
        except (httpx.TransportError, httpx.RemoteProtocolError) as e:
            attempts += 1
            if attempts > 8:
                prog.state, prog.error = "failed", str(e)
                emit()
                raise DownloadError(f"{f.filename}: network error after retries: {e}") from e
            time.sleep(min(60, 2**attempts))
            offset = part.stat().st_size if part.exists() else 0
            if offset:
                headers["Range"] = f"bytes={offset}-"
            else:
                headers.pop("Range", None)
            continue

    prog.state = "verifying"
    emit()
    if part.stat().st_size != f.size or h.hexdigest() != f.sha256:
        bad = part.with_suffix(".corrupt")
        os.replace(part, bad)
        prog.state, prog.error = "failed", "integrity check failed"
        emit()
        raise DownloadError(f"{f.filename}: SHA-256 mismatch; moved to {bad.name}")
    os.replace(part, dest)
    index.mark(rel, f, dest)
    prog.state = "complete"
    emit()
    return dest
