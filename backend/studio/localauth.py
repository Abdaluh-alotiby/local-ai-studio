"""Local bootstrap secret for `POST /auth/local` (the desktop app on the server PC).

Loopback alone is not enough: any program on the PC, run by any Windows user, can reach
127.0.0.1. So the gateway writes a fresh random secret on every start to
``data/secrets/local-bootstrap.token``, readable only by the Windows account running the studio
(inheritance removed, a single ACL entry for that account's SID; mode 0600 elsewhere). The caller
must send it in ``X-Local-Bootstrap``. The result is still a normal, revocable device token.
"""

from __future__ import annotations

import hmac
import logging
import os
import secrets
import subprocess
import sys
from pathlib import Path

from studio.config import get_settings

log = logging.getLogger("studio.localauth")
HEADER = "X-Local-Bootstrap"
FILENAME = "local-bootstrap.token"


def token_path() -> Path:
    return get_settings().secrets_path / FILENAME


def _current_sid() -> str:
    out = subprocess.run(["whoami", "/user", "/fo", "csv", "/nh"], capture_output=True, text=True,
                         check=True, timeout=10).stdout.strip()
    # "domain\user","S-1-5-21-..."
    sid = out.rsplit(",", 1)[-1].strip().strip('"')
    if not sid.startswith("S-1-"):
        raise RuntimeError(f"unexpected whoami output: {out!r}")
    return sid


def _restrict(path: Path) -> None:
    if sys.platform == "win32":
        subprocess.run(["icacls", str(path), "/inheritance:r", "/grant:r", f"*{_current_sid()}:F"],
                       capture_output=True, check=True, timeout=10)
    else:
        os.chmod(path, 0o600)


def write_token() -> str:
    """Create a new secret, restrict the file before the secret is written, and return it."""
    path = token_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.touch(exist_ok=True)
    _restrict(path)
    value = secrets.token_urlsafe(32)
    path.write_text(value, encoding="ascii")
    log.info("local bootstrap token written (owner-only)")
    return value


def read_token() -> str | None:
    try:
        value = token_path().read_text(encoding="ascii").strip()
    except OSError:
        return None
    return value or None


def check(presented: str | None) -> bool:
    expected = read_token()
    return bool(expected and presented and hmac.compare_digest(expected, presented))
