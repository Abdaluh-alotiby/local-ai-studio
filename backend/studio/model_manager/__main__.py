"""Command-line model manager used by setup.ps1.

    python -m studio.model_manager list
    python -m studio.model_manager download z-image-turbo wan2.2-ti2v-5b --yes
"""

from __future__ import annotations

import argparse
import sys

from studio.config import get_settings
from studio.model_manager.downloader import (
    DownloadError,
    check_disk_space,
    download_file,
    file_status,
    missing_bytes,
)
from studio.model_manager.registry import get_registry


def _gb(n: int) -> str:
    return f"{n / 1e9:.1f} GB"


def cmd_list() -> int:
    reg, s = get_registry(), get_settings()
    for mid, m in reg.models.items():
        files = reg.files_for(mid)
        states = {f.id: file_status(reg, f, s.models_path) for f in files}
        ready = all(v in ("verified", "present") for v in states.values())
        total = sum(f.size for f in files)
        print(f"{mid:18} {m.kind:6} {'READY' if ready else 'not installed':14} {_gb(total):>9}  {m.license}")
        for f in files:
            print(f"    {states[f.id]:9} {f.dest}/{f.filename} ({_gb(f.size)})")
    return 0


def cmd_download(ids: list[str], yes: bool) -> int:
    reg, s = get_registry(), get_settings()
    files, seen = [], set()
    for mid in ids:
        for f in reg.files_for(mid):
            if f.id not in seen:
                seen.add(f.id)
                files.append(f)
    need = missing_bytes(reg, files, s.models_path)
    print(f"Models: {', '.join(ids)}")
    print(f"To download: {_gb(need)} into {s.models_path}")
    for mid in ids:
        m = reg.model(mid)
        print(f"  {mid}: license {m.license} ({m.license_url})")
    if need == 0:
        print("Everything is already downloaded; verifying any unverified files.")
    elif not yes:
        if input("Proceed? [y/N] ").strip().lower() != "y":
            print("Cancelled.")
            return 1
    try:
        check_disk_space(s.models_path, need, s.disk_safety_margin_gb)
    except DownloadError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 2

    last = {}

    def on_progress(p) -> None:
        key = (p.file_id, p.state, int(p.done / max(p.total, 1) * 20))
        if last.get(p.file_id) == key:
            return
        last[p.file_id] = key
        pct = p.done / max(p.total, 1) * 100
        speed = f" {p.bytes_per_s / 1e6:.0f} MB/s" if p.state == "downloading" else ""
        print(f"[{p.state:11}] {p.filename}: {pct:5.1f}% of {_gb(p.total)}{speed}", flush=True)

    token = s.hf_token_value()
    for f in files:
        try:
            download_file(reg, f, s.models_path, on_progress, hf_token=token)
        except DownloadError as e:
            print(f"ERROR: {e}", file=sys.stderr)
            return 3
    print("All files downloaded and verified.")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(prog="studio.model_manager")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list")
    pd = sub.add_parser("pixel-download", help="install the native Canvas v2 and AnimGPT pixel models")
    pd.add_argument("model", choices=("canvas", "anim", "all"), default="all", nargs="?")
    d = sub.add_parser("download")
    d.add_argument("models", nargs="+")
    d.add_argument("--yes", action="store_true", help="skip the confirmation prompt")
    args = ap.parse_args()
    if args.cmd == "list":
        return cmd_list()
    if args.cmd == "pixel-download":
        from studio.inference.pixel_runtime import setup

        try:
            return setup(get_settings(), args.model)
        except RuntimeError as e:
            print(f"ERROR: {e}", file=sys.stderr)
            return 2
    return cmd_download(args.models, args.yes)


if __name__ == "__main__":
    raise SystemExit(main())
