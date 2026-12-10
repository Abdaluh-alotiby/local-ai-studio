"""Process supervisor: ``python -m studio.supervisor [--no-qr]``.

Starts the gateway and GPU worker in both modes. Account mode uses per-user
databases and does not offer legacy pairing. ``scripts/stop.ps1`` stops it.
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import httpx

from studio import localauth
from studio.config import get_settings


def _spawn(name: str, args: list[str], log: Path) -> subprocess.Popen:
    fh = log.open("ab")
    flags = subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0
    return subprocess.Popen([sys.executable, *args], stdout=fh, stderr=subprocess.STDOUT,
                            stdin=subprocess.DEVNULL, creationflags=flags,
                            # LAS_SUPERVISED: the child's stdout already goes to its log file, so it
                            # must not open the same file again (that duplicated every line).
                            env={**os.environ, "PYTHONUTF8": "1", "LAS_SUPERVISED": "1"})


def _print_pairing(port: int, show_qr: bool) -> None:
    try:
        r = httpx.post(f"http://127.0.0.1:{port}/api/v1/auth/pairing-code", timeout=10,
                       headers={localauth.HEADER: localauth.read_token() or ""})
        r.raise_for_status()
        data = r.json()
    except httpx.HTTPError as e:
        print(f"Could not create a pairing code yet: {e}")
        return
    print("\nConnect from the Local AI Studio app:")
    for u in data["urls"] or [f"http://<this-pc-ip>:{port}"]:
        print(f"  Server URL : {u}")
    print(f"  Pairing code: {data['code']}  (valid 5 minutes, single use)")
    if show_qr:
        import qrcode

        qr = qrcode.QRCode(border=1)
        qr.add_data(data["qr_uri"])
        qr.print_ascii(invert=True)
    print("New code any time: scripts\\pair.ps1\n")


def _process_commands(s) -> dict[str, list[str]]:
    commands = {
        "gateway": ["-m", "uvicorn", "studio.api.app:app", "--host", s.api_host, "--port", str(s.api_port),
                    "--log-level", "info", "--no-access-log", "--ws", "websockets"],
    }
    commands["worker"] = ["-m", "studio.worker"]
    return commands


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-qr", action="store_true")
    args = ap.parse_args()
    s = get_settings()
    s.ensure_dirs()
    pid_file = s.data_dir / "runtime" / "studio.pid"
    pid_file.parent.mkdir(parents=True, exist_ok=True)
    pid_file.write_text(json.dumps({"supervisor": os.getpid()}), "utf-8")

    procs = _process_commands(s)
    running: dict[str, subprocess.Popen] = {}
    backoff = {k: 1.0 for k in procs}
    stopping = False

    def stop(*_):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    if hasattr(signal, "SIGBREAK"):
        signal.signal(signal.SIGBREAK, stop)

    for name, a in procs.items():
        running[name] = _spawn(name, a, s.logs_path / f"{name}.log")
    pid_file.write_text(json.dumps({"supervisor": os.getpid(), **{k: p.pid for k, p in running.items()}}), "utf-8")

    deadline = time.monotonic() + 60
    ready = False
    while time.monotonic() < deadline and not stopping:
        try:
            response = httpx.get(f"http://127.0.0.1:{s.api_port}/api/v1/health", timeout=2)
            if response.status_code == 200 and (not s.account_mode or response.json().get("auth_mode") == "email"):
                ready = True
                break
        except httpx.HTTPError:
            pass
        time.sleep(1)
    if ready:
        print(f"Local AI Studio gateway listening on {s.api_host}:{s.api_port} (logs: {s.logs_path})", flush=True)
        if s.account_mode:
            print("Free account mode enabled. Email verification requires SMTP configuration.", flush=True)
            print("Account jobs run in isolated user databases.", flush=True)
        else:
            _print_pairing(s.api_port, not args.no_qr)
    else:
        print(f"Gateway did not become ready; check {s.logs_path / 'gateway.log'}", flush=True)

    while not stopping:
        time.sleep(1)
        for name, p in list(running.items()):
            if p.poll() is not None and not stopping:
                print(f"{name} exited with code {p.returncode}; restarting in {backoff[name]:.0f}s", flush=True)
                time.sleep(backoff[name])
                backoff[name] = min(backoff[name] * 2, 60)
                running[name] = _spawn(name, procs[name], s.logs_path / f"{name}.log")
                pid_file.write_text(json.dumps({"supervisor": os.getpid(),
                                                **{k: q.pid for k, q in running.items()}}), "utf-8")
            elif p.poll() is None and backoff[name] > 1:
                backoff[name] = max(1.0, backoff[name] / 2)

    print("Stopping Local AI Studio...")
    for p in running.values():
        if p.poll() is None:
            if os.name == "nt":
                p.send_signal(signal.CTRL_BREAK_EVENT)
            else:
                p.terminate()
    for p in running.values():
        try:
            p.wait(timeout=30)
        except subprocess.TimeoutExpired:
            p.kill()
    pid_file.unlink(missing_ok=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
