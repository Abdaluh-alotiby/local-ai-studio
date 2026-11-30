"""Device pairing and token authentication.

* Pairing codes are short-lived (5 min), single-use, and locked after 5 wrong attempts.
  They can only be created from the server machine itself (localhost) or the desktop app.
* Access tokens (1 h) and refresh tokens (90 days) are random 256-bit opaque strings. Only
  their SHA-256 hashes are stored, so a database leak does not leak usable tokens.
* Refreshing rotates the refresh token. Revoking a device invalidates all of its tokens.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import secrets
from dataclasses import dataclass

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from studio.config import get_settings
from studio.db import AuditEvent, Device, PairingCode, Token, now

CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"  # no 0/O/1/I/L
CODE_LEN = 8
MAX_CODE_ATTEMPTS = 5


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


class AuthError(Exception):
    def __init__(self, code: str, message: str, status: int = 401) -> None:
        super().__init__(message)
        self.code, self.status = code, status


@dataclass
class TokenPair:
    access_token: str
    access_expires_at: dt.datetime
    refresh_token: str
    refresh_expires_at: dt.datetime
    device_id: str


def audit(sess: Session, action: str, *, device_id: str | None = None, target: str | None = None,
          ip: str | None = None, **data) -> None:
    sess.add(AuditEvent(action=action, device_id=device_id, target=target, ip=ip, data=data))


def create_pairing_code(sess: Session) -> tuple[str, dt.datetime]:
    code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LEN))
    expires = now() + dt.timedelta(seconds=get_settings().pairing_code_ttl_s)
    sess.add(PairingCode(code_hash=_hash(code), expires_at=expires))
    audit(sess, "pairing_code.created")
    return code, expires


def _issue(sess: Session, device_id: str) -> TokenPair:
    s = get_settings()
    access, refresh = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    a_exp = now() + dt.timedelta(seconds=s.access_token_ttl_s)
    r_exp = now() + dt.timedelta(seconds=s.refresh_token_ttl_s)
    sess.add_all([
        Token(device_id=device_id, kind="access", token_hash=_hash(access), expires_at=a_exp),
        Token(device_id=device_id, kind="refresh", token_hash=_hash(refresh), expires_at=r_exp),
    ])
    return TokenPair(access, a_exp, refresh, r_exp, device_id)


def pair_device(sess: Session, code: str, device_name: str, platform: str, ip: str | None) -> TokenPair:
    code = code.strip().upper().replace("-", "").replace(" ", "")
    if len(code) != CODE_LEN:
        raise AuthError("invalid_code", "invalid or expired pairing code")
    pc = sess.scalar(select(PairingCode).where(PairingCode.code_hash == _hash(code)))
    if not pc or pc.used_at or pc.expires_at < now() or pc.failed_attempts >= MAX_CODE_ATTEMPTS:
        audit(sess, "pair.failed", ip=ip)
        raise AuthError("invalid_code", "invalid or expired pairing code")
    pc.used_at = now()
    dev = Device(name=device_name[:100] or "Device", platform=platform if platform in
                 ("ios", "android", "desktop") else "other", last_seen_at=now())
    sess.add(dev)
    sess.flush()
    pair = _issue(sess, dev.id)
    audit(sess, "pair.success", device_id=dev.id, ip=ip, name=dev.name, platform=dev.platform)
    return pair


def pair_local(sess: Session, device_name: str, platform: str) -> TokenPair:
    """Issue a normal, revocable device token for a client on the server machine itself (the desktop
    app). Only reachable from loopback; see api.routes_auth."""
    dev = Device(name=device_name[:100] or "This PC", platform=platform, last_seen_at=now())
    sess.add(dev)
    sess.flush()
    pair = _issue(sess, dev.id)
    audit(sess, "pair.local", device_id=dev.id, name=dev.name)
    return pair


def refresh(sess: Session, refresh_token: str) -> TokenPair:
    tok = sess.scalar(select(Token).where(Token.token_hash == _hash(refresh_token), Token.kind == "refresh"))
    if not tok or tok.revoked_at or tok.expires_at < now():
        raise AuthError("invalid_refresh_token", "refresh token invalid or expired")
    dev = sess.get(Device, tok.device_id)
    if not dev or dev.revoked_at:
        raise AuthError("device_revoked", "this device's access was revoked")
    tok.revoked_at = now()  # rotation: each refresh token works once
    dev.last_seen_at = now()
    return _issue(sess, dev.id)


def authenticate(sess: Session, access_token: str) -> Device:
    if not access_token or len(access_token) > 200:
        raise AuthError("unauthorized", "missing or invalid access token")
    tok = sess.scalar(select(Token).where(Token.token_hash == _hash(access_token), Token.kind == "access"))
    if not tok or not hmac.compare_digest(tok.token_hash, _hash(access_token)):
        raise AuthError("unauthorized", "missing or invalid access token")
    if tok.revoked_at:
        raise AuthError("unauthorized", "access token revoked")
    if tok.expires_at < now():
        raise AuthError("token_expired", "access token expired")
    dev = sess.get(Device, tok.device_id)
    if not dev or dev.revoked_at:
        raise AuthError("device_revoked", "this device's access was revoked")
    if not dev.last_seen_at or now() - dev.last_seen_at > dt.timedelta(minutes=1):
        dev.last_seen_at = now()
    return dev


def revoke_device(sess: Session, device_id: str, by: str | None, ip: str | None) -> None:
    dev = sess.get(Device, device_id)
    if not dev:
        raise AuthError("not_found", "device not found", 404)
    dev.revoked_at = now()
    sess.execute(update(Token).where(Token.device_id == device_id, Token.revoked_at.is_(None))
                 .values(revoked_at=now()))
    audit(sess, "device.revoked", device_id=by, target=device_id, ip=ip)
