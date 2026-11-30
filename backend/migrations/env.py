"""Alembic environment: uses the studio's configured database and SQLAlchemy metadata."""

from __future__ import annotations

from alembic import context
from sqlalchemy import create_engine, event

from studio.config import get_settings
from studio.db import Base, _sqlite_pragmas

config = context.config
target_metadata = Base.metadata


def _url() -> str:
    url = config.get_main_option("sqlalchemy.url")
    if url:
        return url
    s = get_settings()
    s.database_path.parent.mkdir(parents=True, exist_ok=True)
    return f"sqlite:///{s.database_path.as_posix()}"


def run_offline() -> None:
    context.configure(url=_url(), target_metadata=target_metadata, literal_binds=True, render_as_batch=True)
    with context.begin_transaction():
        context.run_migrations()


def run_online() -> None:
    url = _url()
    engine = create_engine(url)
    if url.startswith("sqlite"):
        event.listen(engine, "connect", _sqlite_pragmas)
    with engine.connect() as conn:
        context.configure(connection=conn, target_metadata=target_metadata, render_as_batch=True)
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_offline()
else:
    run_online()
