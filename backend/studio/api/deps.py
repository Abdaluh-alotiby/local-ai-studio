"""Shared FastAPI dependencies: DB session, authentication, loopback-only guard."""

from __future__ import annotations

import ipaddress
from collections.abc import Iterator

from fastapi import Depends, Header, Request
from sqlalchemy.orm import Session

from studio import localauth
from studio.api.errors import ApiError
from studio.auth import authenticate
from studio.config import get_settings
from studio.db import Device, account_factory


def get_db() -> Iterator[Session]:
    sess = account_factory()()
    try:
        yield sess
        sess.commit()
    except Exception:
        sess.rollback()
        raise
    finally:
        sess.close()


def client_ip(request: Request) -> str | None:
    return request.client.host if request.client else None


def is_loopback(request: Request) -> bool:
    if request.headers.get("x-forwarded-for") or request.headers.get("forwarded"):
        return False  # proxied: never treat as local
    try:
        return ipaddress.ip_address(client_ip(request) or "").is_loopback
    except ValueError:
        return False


def require_local(request: Request) -> None:
    if not is_loopback(request):
        raise ApiError("local_only", "this endpoint is only available on the server machine", 403)


def require_local_bootstrap(request: Request) -> None:
    """Loopback *and* the owner-only bootstrap secret (see studio.localauth)."""
    require_local(request)
    if not localauth.check(request.headers.get(localauth.HEADER)):
        raise ApiError("local_only", f"missing or wrong {localauth.HEADER} (read it from data/secrets)", 403)


def bearer(authorization: str | None) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        return ""
    return authorization[7:].strip()


def current_device(
    request: Request,
    authorization: str | None = Header(default=None),
    db: Session = Depends(get_db),
) -> Device:
    if get_settings().account_mode:
        from studio.accounts import active_user
        user_id = active_user.get()
        dev = db.get(Device, user_id) if user_id else None
        if not dev:
            raise ApiError("unauthorized", "verified account required", 401)
    else:
        dev = authenticate(db, bearer(authorization))
    request.state.device_id = dev.id
    return dev


def require_local_caller(
    request: Request,
    authorization: str | None = Header(default=None),
    db: Session = Depends(get_db),
) -> None:
    """Loopback, plus either the owner-only bootstrap secret (pair.ps1, the supervisor) or a paired
    device's token (the desktop app). Stops other local programs and users minting pairing codes."""
    require_local(request)
    if localauth.check(request.headers.get(localauth.HEADER)):
        return
    if not authorization:
        raise ApiError("local_only", f"send {localauth.HEADER} or a device token", 403)
    dev = authenticate(db, bearer(authorization))
    request.state.device_id = dev.id
