"""Submit a canary image job and search shared staging for its marker (never user files or logs)."""

from __future__ import annotations

import argparse
import os
import threading
import time
import uuid
from pathlib import Path

from studio import accounts
from studio.config import get_settings
from studio.db import Device, Job, session_scope
from studio.jobqueue import TERMINAL, enqueue


def contains_marker(path: Path, marker: bytes) -> bool:
    overlap = b""
    with path.open("rb") as stream:
        while block := stream.read(1024 * 1024):
            if marker in overlap + block:
                return True
            overlap = block[-len(marker) + 1 :]
    return False


def outside_user_storage(path: Path, data: Path) -> bool:
    resolved = path.resolve()
    return not any(resolved.is_relative_to(private) for private in
                   (data / "users", data / "accounts" / "users"))


def shared_files(repo: Path, data: Path):
    media = get_settings().media_dir or data / "media"
    roots = (media / "comfy_out", media / "comfy_in", data / "runtime" / "comfy_user",
             repo / "benchmarks" / "samples")
    for root in roots:
        if not outside_user_storage(root, data) or not root.is_dir() or root.is_symlink():
            continue
        for parent, dirs, files in os.walk(root, followlinks=False):
            dirs[:] = [name for name in dirs if name.lower() not in {"users", "logs"}
                       and not (Path(parent) / name).is_symlink()
                       and outside_user_storage(Path(parent) / name, data)]
            for name in files:
                path = Path(parent) / name
                if outside_user_storage(path, data) and not path.is_symlink() and path.is_file():
                    yield path
    for directory, prefix in ((data / "accounts", "central.sqlite3"), (data, "studio.db")):
        for path in directory.glob(prefix + "*") if directory.is_dir() else ():
            if outside_user_storage(path, data) and path.is_file() and not path.is_symlink():
                yield path
    for path in (repo / "benchmarks" / "results.json", repo / "benchmarks" / "results.md"):
        if outside_user_storage(path, data) and path.is_file() and not path.is_symlink():
            yield path


def watch_job_output(data: Path, job_id: str, marker: bytes, stop: threading.Event,
                     matches: set[Path]) -> None:
    media = get_settings().media_dir or data / "media"
    directory = media / "comfy_out" / "las"
    if not outside_user_storage(directory, data):
        raise RuntimeError("shared output directory resolves into user storage")
    while not stop.is_set():
        if directory.is_dir():
            for path in directory.glob(job_id + "*"):
                if path in matches or not outside_user_storage(path, data) or path.is_symlink() or not path.is_file():
                    continue
                try:
                    if contains_marker(path, marker):
                        matches.add(path)
                        print(f"transient_match={path}", flush=True)
                except FileNotFoundError:
                    continue  # The worker removes staging files as soon as ingestion succeeds.
                except OSError as error:
                    print(f"watch_error={path} ({type(error).__name__})", flush=True)
        stop.wait(0.02)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--email", required=True, help="existing verified disposable account")
    parser.add_argument("--timeout", type=int, default=180)
    args = parser.parse_args()
    settings = get_settings()
    if not settings.account_mode:
        raise RuntimeError("account mode must be enabled")
    repo = Path(__file__).resolve().parents[1]
    data = settings.data_dir.resolve()
    with accounts.central() as db:
        user = db.execute("SELECT id FROM users WHERE email=? AND verified_at IS NOT NULL AND disabled_at IS NULL",
                          (args.email.lower(),)).fetchone()
    if not user:
        raise RuntimeError("verified disposable account not found")

    marker = "las-privacy-canary-" + uuid.uuid4().hex
    prompt = f"A tiny paper boat on a quiet lake at dawn, {marker}"
    with accounts.scope(user["id"]), session_scope() as sess:
        device = sess.get(Device, user["id"])
        if device is None:
            raise RuntimeError("disposable account device missing")
        job, _ = enqueue(sess, device_id=device.id, task="text_to_image", model_id="z-image-turbo",
                         params={"prompt": prompt, "width": 512, "height": 512}, preset="draft",
                         idempotency_key=marker)
        job_id = job.id
    print(f"marker={marker} job_id={job_id}", flush=True)
    print("scope=shared ComfyUI staging, central/legacy SQLite, benchmark artifacts; logs/users excluded", flush=True)

    found: set[Path] = set()
    transient: set[Path] = set()
    stop = threading.Event()
    watcher = threading.Thread(target=watch_job_output, args=(data, job_id, marker.encode(), stop, transient),
                               daemon=True)
    watcher.start()
    scanned: set[Path] = set()
    status = "queued"
    deadline = time.monotonic() + args.timeout
    try:
        while time.monotonic() < deadline:
            for path in shared_files(repo, data):
                scanned.add(path)
                if path in found:
                    continue
                try:
                    matched = contains_marker(path, marker.encode())
                except OSError as error:
                    print(f"scan_error={path} ({type(error).__name__})", flush=True)
                    continue
                if matched:
                    found.add(path)
                    print(f"match={path} during={status}", flush=True)
            with accounts.scope(user["id"]), session_scope() as sess:
                job = sess.get(Job, job_id)
                new_status = job.status if job else "missing"
            if new_status != status:
                status = new_status
                print(f"status={status}", flush=True)
            if status in TERMINAL or status == "missing":
                break
            time.sleep(2)
    finally:
        stop.set()
        watcher.join(timeout=5)
    for path in shared_files(repo, data):
        scanned.add(path)
        try:
            matched = path not in found and contains_marker(path, marker.encode())
        except OSError as error:
            print(f"final_scan_error={path} ({type(error).__name__})", flush=True)
            continue
        if matched:
            found.add(path)
            print(f"match={path} after={status}", flush=True)
    print(f"final_status={status} scanned_files={len(scanned)} matching_files={len(found)} "
          f"transient_matches={len(transient)}", flush=True)


if __name__ == "__main__":
    main()
