"""Background model downloads started from the API (one thread per download)."""

from __future__ import annotations

import logging
import threading
import time

from sqlalchemy import select

from studio.config import get_settings
from studio.db import Download, now, session_scope
from studio.jobqueue import emit
from studio.model_manager.downloader import (
    DownloadCancelled,
    DownloadControl,
    DownloadError,
    check_disk_space,
    download_file,
    missing_bytes,
)
from studio.model_manager.registry import get_registry

log = logging.getLogger("studio.downloads")


def download_dict(d: Download) -> dict:
    return {
        "id": d.id, "model_id": d.model_id, "status": d.status, "total_bytes": d.total_bytes,
        "done_bytes": d.done_bytes, "current_file": d.current_file, "bytes_per_s": d.bytes_per_s,
        "error": d.error, "created_at": d.created_at.isoformat(), "updated_at": d.updated_at.isoformat(),
    }


class DownloadManager:
    def __init__(self) -> None:
        self.controls: dict[str, DownloadControl] = {}
        self.threads: dict[str, threading.Thread] = {}
        self.lock = threading.Lock()

    def active_for(self, model_id: str) -> str | None:
        with session_scope() as sess:
            d = sess.scalar(select(Download).where(
                Download.model_id == model_id, Download.status.in_(("queued", "downloading", "verifying"))))
            return d.id if d else None

    def start(self, model_id: str) -> str:
        reg, s = get_registry(), get_settings()
        reg.model(model_id)
        existing = self.active_for(model_id)
        if existing:
            return existing
        files = reg.files_for(model_id)
        need = missing_bytes(reg, files, s.models_path)
        check_disk_space(s.models_path, need, s.disk_safety_margin_gb)
        with session_scope() as sess:
            d = Download(model_id=model_id, status="queued", total_bytes=sum(f.size for f in files))
            sess.add(d)
            sess.flush()
            emit(sess, "downloads", "download.queued", download=download_dict(d))
            did = d.id
        self._spawn(did)
        return did

    def _spawn(self, did: str) -> None:
        ctl = DownloadControl()
        t = threading.Thread(target=self._run, args=(did, ctl), daemon=True, name=f"download-{did[:8]}")
        with self.lock:
            self.controls[did] = ctl
            self.threads[did] = t
        t.start()

    def _update(self, did: str, event: str | None = None, **fields) -> None:
        with session_scope() as sess:
            d = sess.get(Download, did)
            for k, v in fields.items():
                setattr(d, k, v)
            d.updated_at = now()
            sess.flush()
            emit(sess, "downloads", event or "download.progress", download=download_dict(d))

    def _run(self, did: str, ctl: DownloadControl) -> None:
        reg, s = get_registry(), get_settings()
        with session_scope() as sess:
            model_id = sess.get(Download, did).model_id
        files = reg.files_for(model_id)
        sizes = {f.id: f.size for f in files}
        done_before: dict[str, int] = {}
        last = {"t": 0.0}

        def on_progress(p) -> None:
            done_before[p.file_id] = p.done
            nowt = time.monotonic()
            if p.state == "downloading" and nowt - last["t"] < 1.0:
                return
            last["t"] = nowt
            total_done = sum(min(done_before.get(fid, 0), sz) for fid, sz in sizes.items())
            self._update(did, status="verifying" if p.state == "verifying" else "downloading",
                         done_bytes=total_done, current_file=p.filename, bytes_per_s=p.bytes_per_s)

        self._update(did, status="downloading")
        try:
            for f in files:
                download_file(reg, f, s.models_path, on_progress, ctl, hf_token=s.hf_token_value())
                if ctl.pause.is_set():
                    self._update(did, "download.paused", status="paused", bytes_per_s=None)
                    return
            self._update(did, "download.completed", status="completed", done_bytes=sum(sizes.values()),
                         bytes_per_s=None, current_file=None)
        except DownloadCancelled:
            for f in files:
                part = reg.local_path(f, s.models_path).with_name(f.filename + ".part")
                part.unlink(missing_ok=True)
            self._update(did, "download.cancelled", status="cancelled", bytes_per_s=None)
        except DownloadError as e:
            self._update(did, "download.failed", status="failed", error=str(e), bytes_per_s=None)
        except Exception as e:  # noqa: BLE001
            log.exception("download %s crashed", did)
            self._update(did, "download.failed", status="failed", error=f"unexpected error: {e}", bytes_per_s=None)
        finally:
            with self.lock:
                self.controls.pop(did, None)
                self.threads.pop(did, None)

    def pause(self, did: str) -> None:
        ctl = self.controls.get(did)
        if ctl:
            ctl.pause.set()

    def resume(self, did: str) -> None:
        with session_scope() as sess:
            d = sess.get(Download, did)
            if not d or d.status not in ("paused", "failed"):
                return
        if did not in self.controls:
            self._spawn(did)

    def cancel(self, did: str) -> None:
        ctl = self.controls.get(did)
        if ctl:
            ctl.cancel.set()
        else:
            self._update(did, "download.cancelled", status="cancelled")

    def recover(self) -> None:
        """Downloads interrupted by a restart become 'paused' so the user can resume them."""
        with session_scope() as sess:
            for d in sess.scalars(select(Download).where(Download.status.in_(("queued", "downloading", "verifying")))):
                d.status = "paused"


manager = DownloadManager()
