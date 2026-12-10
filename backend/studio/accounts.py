"""Account store. Central records contain no private prompts or media paths.

This store is independent of the local-device database. The account gateway does not load
the legacy job routes until the inference worker can use these per-account databases.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import re
import secrets
import shutil
import smtplib
import sqlite3
import ssl
import time
import uuid
from contextlib import contextmanager
from contextvars import ContextVar
from email.message import EmailMessage
from pathlib import Path

from studio.config import get_settings

EMAIL = re.compile(r"^[^\s@]{1,64}@[^\s@]{1,190}$")
KINDS = {"image", "video", "audio", "other"}
log = logging.getLogger("studio.accounts")
active_user: ContextVar[str | None] = ContextVar("active_account_user", default=None)


@contextmanager
def scope(user_id: str):
    token = active_user.set(user_id)
    try:
        yield
    finally:
        active_user.reset(token)


def root() -> Path:
    return get_settings().data_dir / "accounts"


def uid() -> str:
    return uuid.uuid4().hex


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def password_hash(password: str) -> str:
    salt = secrets.token_bytes(16)
    return salt.hex() + ":" + hashlib.scrypt(password.encode(), salt=salt, n=16384, r=8, p=1).hex()


def password_ok(password: str, stored: str) -> bool:
    try:
        salt, expected = stored.split(":", 1)
        actual = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=16384, r=8, p=1)
        return hmac.compare_digest(actual, bytes.fromhex(expected))
    except (ValueError, TypeError):
        return False


@contextmanager
def connect(path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=15)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("PRAGMA busy_timeout=15000")
    db.execute("PRAGMA journal_mode=WAL")
    try:
        yield db
        db.commit()
    except BaseException:
        db.rollback()
        raise
    finally:
        db.close()


def central():
    return connect(root() / "central.sqlite3")


def user_path(user_id: str) -> Path:
    if not re.fullmatch(r"[0-9a-f]{32}", user_id):
        raise ValueError("invalid user id")
    return root() / "users" / user_id


def user_db(user_id: str):
    return connect(user_path(user_id) / "history.sqlite3")


def initialize() -> None:
    with central() as db:
        db.executescript("""
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
            verified_at INTEGER, role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','reviewer')),
            plan TEXT NOT NULL DEFAULT 'free' CHECK(plan IN ('free')),
            database_ref TEXT NOT NULL, storage_ref TEXT NOT NULL, created_at INTEGER NOT NULL,
            disabled_at INTEGER);
        CREATE TABLE IF NOT EXISTS otps (
            user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            hash TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL,
            sent_at INTEGER NOT NULL, sends INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
            kind TEXT NOT NULL DEFAULT 'access');
        CREATE TABLE IF NOT EXISTS models (
            id TEXT PRIMARY KEY, config_json TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1);
        CREATE TABLE IF NOT EXISTS flags (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            media_id TEXT NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
            created_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS audit (
            id TEXT PRIMARY KEY, actor_id TEXT, action TEXT NOT NULL,
            flag_id TEXT, subject_id TEXT, created_at INTEGER NOT NULL);
        """)
        if "kind" not in {row[1] for row in db.execute("PRAGMA table_info(sessions)")}:
            db.execute("ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'access'")
        if "disabled_at" not in {row[1] for row in db.execute("PRAGMA table_info(users)")}:
            db.execute("ALTER TABLE users ADD COLUMN disabled_at INTEGER")
        from studio.model_manager.registry import get_registry
        for model_id, spec in get_registry().models.items():
            db.execute("INSERT INTO models (id,config_json,enabled) VALUES (?,?,1) "
                       "ON CONFLICT(id) DO UPDATE SET config_json=excluded.config_json",
                       (model_id, json.dumps(spec.model_dump(mode="json"))))
        pending = [row[0] for row in db.execute("SELECT id FROM users WHERE disabled_at IS NOT NULL")]
    for user_id in pending:
        try:
            remove_user_files(user_id)
            with central() as db:
                db.execute("DELETE FROM flags WHERE user_id=?", (user_id,))
                db.execute("DELETE FROM users WHERE id=? AND disabled_at IS NOT NULL", (user_id,))
        except OSError:
            log.exception("account deletion retry failed for %s", user_id)


def initialize_user(user_id: str) -> None:
    from sqlalchemy import create_engine, event

    from studio.db import Base, _sqlite_pragmas

    path = user_path(user_id)
    path.mkdir(parents=True, exist_ok=False)
    for kind in KINDS:
        (path / "media" / kind).mkdir(parents=True)
    (path / "media" / "tmp" / "previews").mkdir(parents=True)
    engine = create_engine(f"sqlite:///{(path / 'history.sqlite3').as_posix()}")
    event.listen(engine, "connect", _sqlite_pragmas)
    try:
        Base.metadata.create_all(engine)
        with engine.begin() as conn:
            conn.exec_driver_sql("INSERT INTO devices (id,name,platform,created_at) VALUES (?,?,?,?)",
                                 (user_id, "Account", "other", time.strftime("%Y-%m-%d %H:%M:%S")))
    finally:
        engine.dispose()


def users() -> list[str]:
    with central() as db:
        rows = db.execute("SELECT id FROM users WHERE verified_at IS NOT NULL AND disabled_at IS NULL")
        return [row[0] for row in rows]


def send_otp(email: str, code: str) -> None:
    s = get_settings()
    if not s.smtp_host or not s.smtp_from:
        raise RuntimeError("SMTP must be configured before registration")
    if s.smtp_username and not s.smtp_starttls:
        raise RuntimeError("SMTP authentication requires STARTTLS")
    msg = EmailMessage()
    msg["From"] = s.smtp_from
    msg["To"] = email
    msg["Subject"] = "Local AI Studio verification code"
    msg.set_content(f"Your verification code is {code}. It expires in 10 minutes.")
    with smtplib.SMTP(s.smtp_host, s.smtp_port, timeout=15) as smtp:
        if s.smtp_starttls:
            smtp.starttls(context=ssl.create_default_context())
        if s.smtp_username and s.smtp_password:
            smtp.login(s.smtp_username, s.smtp_password.get_secret_value())
        smtp.send_message(msg)


def issue_session(db: sqlite3.Connection, user_id: str) -> dict:
    import datetime as dt

    access, refresh = secrets.token_urlsafe(48), secrets.token_urlsafe(48)
    stamp = int(time.time())
    access_exp, refresh_exp = stamp + 3600, stamp + 90 * 86400
    db.executemany("INSERT INTO sessions VALUES (?,?,?,?,?)", [
        (digest(access), user_id, access_exp, stamp, "access"),
        (digest(refresh), user_id, refresh_exp, stamp, "refresh"),
    ])
    return {"access_token": access, "refresh_token": refresh, "device_id": user_id, "token_type": "Bearer",
            "access_expires_at": dt.datetime.fromtimestamp(access_exp, dt.UTC).isoformat(),
            "refresh_expires_at": dt.datetime.fromtimestamp(refresh_exp, dt.UTC).isoformat()}


def account_for_token(token: str, kind: str = "access"):
    if not token or len(token) > 200:
        return None
    with central() as db:
        row = db.execute(
            "SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id "
            "WHERE s.token_hash=? AND s.kind=? AND s.expires_at>? AND u.verified_at IS NOT NULL "
            "AND u.disabled_at IS NULL",
            (digest(token), kind, int(time.time())),
        ).fetchone()
        return dict(row) if row else None


def remove_user_files(user_id: str) -> None:
    from studio.db import _factory, get_engine

    path = user_path(user_id)
    url = f"sqlite:///{(path / 'history.sqlite3').as_posix()}"
    get_engine(url).dispose()
    _factory.cache_clear()
    if path.exists():
        shutil.rmtree(path)
