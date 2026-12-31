"""Account-local conversations and their schema-only SQLite upgrade command."""

from __future__ import annotations

import argparse
from functools import lru_cache
from pathlib import Path
from typing import Any

from sqlalchemy import create_engine, inspect, select, update
from sqlalchemy.engine import URL, Engine
from sqlalchemy.orm import Session
from sqlalchemy.schema import CreateIndex, CreateTable

from studio.db import DreamerConversation, DreamerMessage, Job, Media, now

SAVED_CHAT = "_dreamer_conversation"
GENERATION_TASKS = {"text_to_image", "image_to_image", "text_to_video", "image_to_video"}


@lru_cache(maxsize=64)
def ensure_tables(engine: Engine) -> None:
    """Upgrade an existing account DB without reading any history rows."""
    with engine.begin() as conn:
        for model in (DreamerConversation, DreamerMessage):
            table = model.__table__
            conn.execute(CreateTable(table, if_not_exists=True))
            for index in table.indexes:
                conn.execute(CreateIndex(index, if_not_exists=True))


def prepare(db: Session) -> None:
    bind = db.get_bind()
    ensure_tables(bind if isinstance(bind, Engine) else bind.engine)


def owner_chat(db: Session, device_id: str, chat_id: str, *, write: bool = False) -> DreamerConversation | None:
    scope = (DreamerConversation.device_id == device_id, DreamerConversation.id == chat_id)
    if write:
        # Take SQLite's write lock before inspecting the messages or the in-flight job.
        matched = db.execute(update(DreamerConversation).where(*scope)
                             .values(updated_at=DreamerConversation.updated_at)).rowcount
        if not matched:
            return None
    return db.scalar(select(DreamerConversation).where(*scope))


def summary(chat: DreamerConversation) -> dict[str, Any]:
    return {
        "id": chat.id, "title": chat.title, "created_at": chat.created_at.isoformat(),
        "updated_at": chat.updated_at.isoformat(),
    }


def pending_job_id(db: Session, chat_id: str) -> str | None:
    from studio.jobqueue import TERMINAL

    return db.scalar(select(Job.id).join(DreamerMessage, DreamerMessage.job_id == Job.id)
                     .where(DreamerMessage.conversation_id == chat_id, DreamerMessage.role == "user",
                            DreamerMessage.kind == "chat", Job.status.not_in(TERMINAL))
                     .limit(1))


def detail(db: Session, chat: DreamerConversation) -> dict[str, Any]:
    messages = db.scalars(select(DreamerMessage).where(DreamerMessage.conversation_id == chat.id)
                          .order_by(DreamerMessage.id))
    return {
        **summary(chat),
        "messages": [
            {
                "id": str(message.id), "role": message.role, "text": message.text, "image_id": message.image_id,
                "job_id": message.job_id if message.kind == "generation" and message.role == "assistant" else None,
            }
            for message in messages
        ],
        "pending_job_id": pending_job_id(db, chat.id),
    }


def recent_exchanges(db: Session, chat_id: str) -> list[DreamerMessage]:
    # The template accepts up to eight past turns plus the current message. Only completed
    # exchanges enter model context, so failed text jobs and media tools leave no dangling roles.
    answered = (select(DreamerMessage.job_id)
                .where(DreamerMessage.conversation_id == chat_id, DreamerMessage.kind == "chat",
                       DreamerMessage.role == "assistant")
                .order_by(DreamerMessage.id.desc()).limit(4))
    return list(db.scalars(select(DreamerMessage)
                           .where(DreamerMessage.conversation_id == chat_id, DreamerMessage.job_id.in_(answered))
                           .order_by(DreamerMessage.id)))


def message_for_job(db: Session, job_id: str, role: str) -> DreamerMessage | None:
    return db.scalar(select(DreamerMessage).where(DreamerMessage.job_id == job_id, DreamerMessage.role == role))


def append_user(
    db: Session, chat: DreamerConversation, job: Job, text: str, image_id: str | None, *, kind: str,
) -> None:
    db.add(DreamerMessage(
        conversation_id=chat.id, job_id=job.id, role="user", kind=kind, text=text, image_id=image_id,
    ))
    if not chat.title:
        chat.title = " ".join(text.split())[:100]
    chat.updated_at = now()


def attach_generation(db: Session, chat: DreamerConversation, job: Job) -> None:
    prompt = str(job.params.get("prompt") or "")
    image = db.get(Media, job.input_media_ids[0]) if job.input_media_ids else None
    append_user(db, chat, job, prompt, image.id if image and not image.deleted_at else None, kind="generation")
    db.add(DreamerMessage(conversation_id=chat.id, job_id=job.id, role="assistant", kind="generation"))


def finish_saved_chat(db: Session, job: Job) -> None:
    chat_id = job.params[SAVED_CHAT]
    if job.status == "completed" and job.output_text and job.output_text.strip():
        chat = owner_chat(db, job.device_id or "", chat_id)
        if chat and not message_for_job(db, job.id, "assistant"):
            db.add(DreamerMessage(
                conversation_id=chat.id, job_id=job.id, role="assistant", kind="chat", text=job.output_text,
            ))
            chat.updated_at = now()
    # The queued prompt is needed by the worker, but the dedicated tables own the saved exchange.
    job.params = {key: value for key, value in job.params.items() if key != "prompt"}
    job.input_media_ids = []
    job.output_text = None


def main() -> None:
    parser = argparse.ArgumentParser(description="Add The Dreamer tables to an existing Studio SQLite database.")
    parser.add_argument("--database", type=Path, required=True, help="Explicit path to history.sqlite3 or studio.db")
    args = parser.parse_args()
    path = args.database.resolve()
    if not path.is_file():
        parser.error("the specified SQLite file does not exist")
    engine = create_engine(URL.create("sqlite", database=str(path)))
    try:
        if not {"devices", "jobs", "media"} <= set(inspect(engine).get_table_names()):
            parser.error("the specified database is missing the Studio schema")
        ensure_tables(engine)
    finally:
        ensure_tables.cache_clear()
        engine.dispose()
    print("The Dreamer history tables are ready.")


if __name__ == "__main__":
    main()
