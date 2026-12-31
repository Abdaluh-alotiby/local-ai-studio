"""Database models and session handling (SQLAlchemy 2.0, SQLite in WAL mode).

The schema uses portable types only, so moving to PostgreSQL later needs only a new URL and an
Alembic migration run. SQLite allows one writer at a time; the gateway and the worker keep
transactions short and use a busy timeout to avoid ``database is locked`` errors.
"""

from __future__ import annotations

import datetime as dt
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from functools import lru_cache
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    TypeDecorator,
    UniqueConstraint,
    create_engine,
    event,
)
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, sessionmaker

from studio.config import get_settings


def now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def new_id() -> str:
    return uuid.uuid4().hex


class UTCDateTime(TypeDecorator):
    """Timezone-aware datetime that always round-trips as UTC (SQLite stores naive values)."""

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        if value.tzinfo is None:
            raise ValueError("naive datetime; use timezone-aware UTC values")
        return value.astimezone(dt.UTC).replace(tzinfo=None) if dialect.name == "sqlite" else value

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        return value.replace(tzinfo=dt.UTC) if value.tzinfo is None else value.astimezone(dt.UTC)


class Base(DeclarativeBase):
    type_annotation_map = {dict[str, Any]: JSON, list[Any]: JSON, dt.datetime: UTCDateTime}


class Device(Base):
    __tablename__ = "devices"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(100))
    platform: Mapped[str] = mapped_column(String(20))  # ios|android|desktop|other
    created_at: Mapped[dt.datetime] = mapped_column(default=now)
    last_seen_at: Mapped[dt.datetime | None]
    revoked_at: Mapped[dt.datetime | None]


class Token(Base):
    __tablename__ = "tokens"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    device_id: Mapped[str] = mapped_column(ForeignKey("devices.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(10))  # access|refresh
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    created_at: Mapped[dt.datetime] = mapped_column(default=now)
    expires_at: Mapped[dt.datetime]
    revoked_at: Mapped[dt.datetime | None]


class PairingCode(Base):
    __tablename__ = "pairing_codes"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    code_hash: Mapped[str] = mapped_column(String(64), unique=True)
    created_at: Mapped[dt.datetime] = mapped_column(default=now)
    expires_at: Mapped[dt.datetime]
    used_at: Mapped[dt.datetime | None]
    failed_attempts: Mapped[int] = mapped_column(default=0)


class Media(Base):
    __tablename__ = "media"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    kind: Mapped[str] = mapped_column(String(10))  # image|video
    role: Mapped[str] = mapped_column(String(10))  # input|output
    rel_path: Mapped[str] = mapped_column(String(500))
    thumb_rel_path: Mapped[str | None] = mapped_column(String(500))
    mime: Mapped[str] = mapped_column(String(50))
    bytes: Mapped[int]
    width: Mapped[int | None]
    height: Mapped[int | None]
    frames: Mapped[int | None]
    fps: Mapped[float | None] = mapped_column(Float)
    duration_s: Mapped[float | None] = mapped_column(Float)
    job_id: Mapped[str | None] = mapped_column(ForeignKey("jobs.id", ondelete="SET NULL"), index=True)
    source_media_ids: Mapped[list[Any]] = mapped_column(default=list)
    prompt: Mapped[str | None] = mapped_column(Text)
    model_id: Mapped[str | None] = mapped_column(String(64))
    meta: Mapped[dict[str, Any]] = mapped_column(default=dict)
    favorite: Mapped[bool] = mapped_column(Boolean, default=False)
    title: Mapped[str | None] = mapped_column(String(200))
    created_at: Mapped[dt.datetime] = mapped_column(default=now, index=True)
    deleted_at: Mapped[dt.datetime | None]


class Job(Base):
    __tablename__ = "jobs"
    __table_args__ = (
        UniqueConstraint("device_id", "idempotency_key", name="uq_job_idempotency"),
        Index("ix_jobs_queue", "status", "priority", "created_at"),
    )
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    device_id: Mapped[str | None] = mapped_column(ForeignKey("devices.id", ondelete="SET NULL"))
    idempotency_key: Mapped[str | None] = mapped_column(String(100))
    kind: Mapped[str] = mapped_column(String(10), default="generate")  # generate|warmup
    task: Mapped[str] = mapped_column(String(30))
    model_id: Mapped[str] = mapped_column(String(64))
    preset: Mapped[str | None] = mapped_column(String(20))
    params: Mapped[dict[str, Any]] = mapped_column(default=dict)   # validated, resolved params
    input_media_ids: Mapped[list[Any]] = mapped_column(default=list)
    template: Mapped[str | None] = mapped_column(String(80))
    status: Mapped[str] = mapped_column(String(20), default="queued", index=True)
    stage: Mapped[str] = mapped_column(String(20), default="queued")
    priority: Mapped[int] = mapped_column(default=0)
    progress: Mapped[float | None] = mapped_column(Float)          # 0..1 from real step events only
    step: Mapped[int | None]
    total_steps: Mapped[int | None]
    sampler_index: Mapped[int | None]
    sampler_count: Mapped[int | None]
    cancel_requested: Mapped[bool] = mapped_column(Boolean, default=False)
    attempts: Mapped[int] = mapped_column(default=0)
    oom_retries: Mapped[int] = mapped_column(default=0)
    retry_of: Mapped[str | None] = mapped_column(String(32))
    error_code: Mapped[str | None] = mapped_column(String(40))
    error_message: Mapped[str | None] = mapped_column(Text)
    result_media_ids: Mapped[list[Any]] = mapped_column(default=list)
    output_text: Mapped[str | None] = mapped_column(Text)  # text-only tasks (describe_image, storyboard)
    timings: Mapped[dict[str, Any]] = mapped_column(default=dict)
    created_at: Mapped[dt.datetime] = mapped_column(default=now)
    started_at: Mapped[dt.datetime | None]
    finished_at: Mapped[dt.datetime | None]
    deleted_at: Mapped[dt.datetime | None]  # removed from the history; restorable until the trash is emptied
    updated_at: Mapped[dt.datetime] = mapped_column(default=now, onupdate=now)


class DreamerConversation(Base):
    __tablename__ = "dreamer_conversations"
    __table_args__ = (Index("ix_dreamer_conversations_owner_updated", "device_id", "updated_at"),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    device_id: Mapped[str] = mapped_column(ForeignKey("devices.id", ondelete="CASCADE"))
    title: Mapped[str] = mapped_column(String(100), default="")
    created_at: Mapped[dt.datetime] = mapped_column(default=now)
    updated_at: Mapped[dt.datetime] = mapped_column(default=now)


class DreamerMessage(Base):
    __tablename__ = "dreamer_messages"
    __table_args__ = (
        CheckConstraint("role IN ('user', 'assistant')", name="ck_dreamer_messages_role"),
        CheckConstraint("kind IN ('chat', 'generation')", name="ck_dreamer_messages_kind"),
        UniqueConstraint("job_id", "role", name="uq_dreamer_messages_job_role"),
        Index("ix_dreamer_messages_conversation_id", "conversation_id", "id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    conversation_id: Mapped[str] = mapped_column(ForeignKey("dreamer_conversations.id", ondelete="CASCADE"))
    job_id: Mapped[str | None] = mapped_column(ForeignKey("jobs.id", ondelete="SET NULL"))
    image_id: Mapped[str | None] = mapped_column(ForeignKey("media.id", ondelete="SET NULL"))
    role: Mapped[str] = mapped_column(String(10))
    kind: Mapped[str] = mapped_column(String(10))
    text: Mapped[str] = mapped_column(Text, default="")


class Film(Base):
    """A short film: an idea becomes a storyboard of scenes, each scene a clip, and the clips one video.

    ``cast`` and ``scenes`` are JSON lists whose items also record the jobs and media made for them, so the
    whole film survives restarts and ``studio.film.advance`` can always tell what to do next.
    """

    __tablename__ = "films"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    device_id: Mapped[str | None] = mapped_column(ForeignKey("devices.id", ondelete="SET NULL"))
    title: Mapped[str] = mapped_column(String(200), default="")
    idea: Mapped[str] = mapped_column(Text)
    # planning -> review -> rendering -> assembling -> completed | failed | cancelled
    status: Mapped[str] = mapped_column(String(20), default="planning", index=True)
    settings: Mapped[dict[str, Any]] = mapped_column(default=dict)
    cast: Mapped[list[Any]] = mapped_column(default=list)      # characters and the place, with reference pictures
    scenes: Mapped[list[Any]] = mapped_column(default=list)
    storyboard_job_id: Mapped[str | None] = mapped_column(String(32))
    final_media_id: Mapped[str | None] = mapped_column(String(32))
    error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[dt.datetime] = mapped_column(default=now, index=True)
    updated_at: Mapped[dt.datetime] = mapped_column(default=now, onupdate=now)


class Persona(Base):
    """A character kept the same across pictures and clips (studio.persona).

    ``identity`` holds the stored face and body (the anchor, face and body pictures, the identity card, the face
    print and body proportions) and the jobs that make them; ``shots`` the pictures and clips made of the persona,
    each with its jobs, tries and check results. ``mode`` is set by the server and never by clients: "open" for an
    adult, "safe" (family-friendly only) for any child.
    """

    __tablename__ = "personas"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    device_id: Mapped[str | None] = mapped_column(ForeignKey("devices.id", ondelete="SET NULL"))
    name: Mapped[str] = mapped_column(String(80))
    age: Mapped[int] = mapped_column(Integer)
    description: Mapped[str] = mapped_column(Text, default="")
    style: Mapped[str] = mapped_column(Text, default="")
    voice: Mapped[str] = mapped_column(Text, default="")
    source: Mapped[str] = mapped_column(String(10))           # made (drawn by the studio) | photos (uploaded)
    consent: Mapped[str | None] = mapped_column(String(10))   # photos: self (the adult in them) | child (parent)
    mode: Mapped[str] = mapped_column(String(10), default="safe")  # open | safe
    # candidates -> choose (pick an anchor) -> building -> ready; failed
    status: Mapped[str] = mapped_column(String(20), default="building", index=True)
    identity: Mapped[dict[str, Any]] = mapped_column(default=dict)
    shots: Mapped[list[Any]] = mapped_column(default=list)
    error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[dt.datetime] = mapped_column(default=now, index=True)
    updated_at: Mapped[dt.datetime] = mapped_column(default=now, onupdate=now)
    deleted_at: Mapped[dt.datetime | None] = mapped_column()
    # The API (a new picture) and the worker (moving steps along) both rewrite ``shots``: every save checks and
    # bumps this, so a save from a stale copy fails (and is redone) instead of losing the other's change.
    rev: Mapped[int] = mapped_column(Integer, default=1, server_default="1")

    __mapper_args__ = {"version_id_col": rev}


class JobEvent(Base):
    """Append-only event log. ``seq`` lets WebSocket clients resume without missing events."""

    __tablename__ = "job_events"
    seq: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    channel: Mapped[str] = mapped_column(String(20), index=True)  # jobs|downloads|system
    job_id: Mapped[str | None] = mapped_column(String(32), index=True)
    type: Mapped[str] = mapped_column(String(40))
    data: Mapped[dict[str, Any]] = mapped_column(default=dict)
    created_at: Mapped[dt.datetime] = mapped_column(default=now)


class Download(Base):
    __tablename__ = "downloads"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    model_id: Mapped[str] = mapped_column(String(64), index=True)
    status: Mapped[str] = mapped_column(String(20), default="queued")
    total_bytes: Mapped[int] = mapped_column(default=0)
    done_bytes: Mapped[int] = mapped_column(default=0)
    current_file: Mapped[str | None] = mapped_column(String(200))
    bytes_per_s: Mapped[float | None] = mapped_column(Float)
    error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[dt.datetime] = mapped_column(default=now)
    updated_at: Mapped[dt.datetime] = mapped_column(default=now, onupdate=now)


class Collection(Base):
    __tablename__ = "collections"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(100))
    created_at: Mapped[dt.datetime] = mapped_column(default=now)


class CollectionItem(Base):
    __tablename__ = "collection_items"
    collection_id: Mapped[str] = mapped_column(ForeignKey("collections.id", ondelete="CASCADE"), primary_key=True)
    media_id: Mapped[str] = mapped_column(ForeignKey("media.id", ondelete="CASCADE"), primary_key=True)
    added_at: Mapped[dt.datetime] = mapped_column(default=now)


class Preset(Base):
    __tablename__ = "presets"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(100))
    model_id: Mapped[str] = mapped_column(String(64))
    task: Mapped[str] = mapped_column(String(30))
    params: Mapped[dict[str, Any]] = mapped_column(default=dict)
    created_at: Mapped[dt.datetime] = mapped_column(default=now)


class BenchmarkRun(Base):
    __tablename__ = "benchmarks"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    model_id: Mapped[str] = mapped_column(String(64), index=True)
    case: Mapped[str] = mapped_column(String(80))
    data: Mapped[dict[str, Any]] = mapped_column(default=dict)
    created_at: Mapped[dt.datetime] = mapped_column(default=now)


class Setting(Base):
    __tablename__ = "settings"
    key: Mapped[str] = mapped_column(String(80), primary_key=True)
    value: Mapped[dict[str, Any]] = mapped_column(default=dict)


class AuditEvent(Base):
    __tablename__ = "audit_events"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    at: Mapped[dt.datetime] = mapped_column(default=now, index=True)
    device_id: Mapped[str | None] = mapped_column(String(32))
    action: Mapped[str] = mapped_column(String(60))
    target: Mapped[str | None] = mapped_column(String(200))
    ip: Mapped[str | None] = mapped_column(String(64))
    data: Mapped[dict[str, Any]] = mapped_column(default=dict)


def _sqlite_pragmas(dbapi_conn, _record) -> None:
    cur = dbapi_conn.cursor()
    cur.execute("PRAGMA journal_mode=WAL")
    cur.execute("PRAGMA synchronous=NORMAL")
    cur.execute("PRAGMA foreign_keys=ON")
    cur.execute("PRAGMA busy_timeout=10000")
    cur.close()


@lru_cache
def get_engine(url: str | None = None) -> Engine:
    s = get_settings()
    if url is None:
        s.database_path.parent.mkdir(parents=True, exist_ok=True)
        url = f"sqlite:///{s.database_path.as_posix()}"
    engine = create_engine(url, connect_args={"check_same_thread": False, "timeout": 10}, future=True)
    if url.startswith("sqlite"):
        event.listen(engine, "connect", _sqlite_pragmas)
    return engine


@lru_cache
def _factory(url: str | None = None) -> sessionmaker[Session]:
    return sessionmaker(bind=get_engine(url), expire_on_commit=False, future=True)


def account_factory() -> sessionmaker[Session]:
    from studio.accounts import active_user, user_path

    user_id = active_user.get() if get_settings().account_mode else None
    if user_id:
        return _factory(f"sqlite:///{(user_path(user_id) / 'history.sqlite3').as_posix()}")
    return _factory()


@contextmanager
def session_scope(url: str | None = None) -> Iterator[Session]:
    sess = (account_factory() if url is None else _factory(url))()
    try:
        yield sess
        sess.commit()
    except Exception:
        sess.rollback()
        raise
    finally:
        sess.close()


def init_db(url: str | None = None) -> None:
    """Apply Alembic migrations (creating the database if needed)."""
    from alembic import command
    from alembic.config import Config

    from studio.config import REPO_ROOT

    cfg = Config(str(REPO_ROOT / "backend" / "alembic.ini"))
    cfg.set_main_option("script_location", str(REPO_ROOT / "backend" / "migrations"))
    if url:
        cfg.set_main_option("sqlalchemy.url", url)
    command.upgrade(cfg, "head")


def get_setting(sess: Session, key: str, default: Any = None) -> Any:
    row = sess.get(Setting, key)
    return row.value.get("v", default) if row else default


def set_setting(sess: Session, key: str, value: Any) -> None:
    row = sess.get(Setting, key)
    if row:
        row.value = {"v": value}
    else:
        sess.add(Setting(key=key, value={"v": value}))
