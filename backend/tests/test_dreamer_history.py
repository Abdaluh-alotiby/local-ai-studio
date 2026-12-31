"""Saved Dreamer conversations use synthetic accounts, jobs and images."""

from __future__ import annotations

import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from threading import Barrier

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import create_engine, inspect
from sqlalchemy.engine import URL
from sqlalchemy.orm import Session

from studio import accounts, config
from studio.api.app import create_app
from studio.db import Job, JobEvent, init_db, session_scope
from studio.jobqueue import finish

HISTORY = "/api/v1/dreamer/conversations"
CHAT = "/api/v1/dreamer/chat"


def _load(client, headers) -> str:
    job_id = client.post("/api/v1/dreamer/load", headers=headers).json()["job"]["id"]
    with session_scope() as db:
        finish(db, job_id, "completed")
    return job_id


def _answer(job_id: str, answer: str) -> None:
    with session_scope() as db:
        job = db.get(Job, job_id)
        assert job is not None
        job.output_text = answer
        finish(db, job_id, "completed")


def test_saved_chat_resumes_and_preserves_private_replies(client, auth, pair):
    owner = auth()
    stranger = {"Authorization": f"Bearer {pair()['access_token']}"}
    assert client.get(HISTORY).status_code == 401
    load_id = _load(client, owner)
    created = client.post(HISTORY, headers=owner)
    assert created.status_code == 201
    chat_id = created.json()["id"]
    history_url = f"{HISTORY}/{chat_id}"
    assert client.get(HISTORY, headers=stranger).json() == {"items": []}
    assert client.get(history_url, headers=stranger).status_code == 404
    assert client.get(HISTORY, headers=owner).headers["cache-control"] == "no-store"
    assert client.get(history_url, headers=owner).headers["cache-control"] == "no-store"

    image = BytesIO()
    Image.new("RGB", (96, 96), "red").save(image, "PNG")
    media = client.post("/api/v1/media/upload", headers=owner,
                        files={"file": ("fixture.png", image.getvalue(), "image/png")}).json()
    turn = {"role": "user", "text": "Describe the fixture", "image_id": media["id"]}
    payload = {"load_id": load_id, "conversation_id": chat_id, "turns": [turn]}
    request = {**owner, "Idempotency-Key": "dreamer-fixture-1"}
    queued = client.post(CHAT, json=payload, headers=request)
    assert queued.status_code == 202, queued.text
    job_id = queued.json()["job"]["id"]
    waiting = client.get(history_url, headers=owner).json()
    assert waiting["pending_job_id"] == job_id
    assert waiting["title"] == turn["text"]
    assert len(waiting["messages"]) == 1
    assert waiting["messages"][0]["image_id"] == media["id"]
    assert client.post(CHAT, json=payload, headers=owner).status_code == 409
    assert client.post(CHAT, json=payload, headers=request).json()["job"]["id"] == job_id
    assert client.get(f"/api/v1/dreamer/jobs/{job_id}", headers=stranger).status_code == 404
    assert client.get(f"/api/v1/jobs/{job_id}", headers=owner).status_code == 404

    answer = "The fixture is a red square."
    _answer(job_id, answer)
    done = client.get(f"/api/v1/dreamer/jobs/{job_id}", headers=owner)
    assert done.headers["cache-control"] == "no-store"
    assert done.json()["output_text"] == answer
    assert client.post(CHAT, json=payload, headers=request).json()["job"]["output_text"] == answer
    with session_scope() as db:
        job = db.get(Job, job_id)
        assert job is not None and "prompt" not in job.params and job.output_text is None
        assert job.input_media_ids == []
        assert db.query(JobEvent).filter_by(job_id=job_id).count() == 0
    assert client.get("/api/v1/jobs", headers=owner).json()["items"] == []

    assert client.delete(f"/api/v1/media/{media['id']}", headers=owner).status_code == 200
    followup = {"role": "user", "text": "What did you say?"}
    payload["turns"] = [followup]
    assert client.post(CHAT, json=payload, headers=request).status_code == 409
    followup_response = client.post(CHAT, json=payload, headers=owner)
    assert followup_response.status_code == 202, followup_response.text
    next_id = followup_response.json()["job"]["id"]
    with session_scope() as db:
        job = db.get(Job, next_id)
        assert job is not None and job.input_media_ids == []
        assert turn["text"] in job.params["prompt"]
        assert answer in job.params["prompt"]
    _answer(next_id, "I said that the fixture was red.")
    reopened = client.get(history_url, headers=owner).json()
    assert reopened["pending_job_id"] is None
    assert [message["role"] for message in reopened["messages"]] == ["user", "assistant", "user", "assistant"]
    assert [message["text"] for message in reopened["messages"]][1:] == [
        answer, followup["text"], "I said that the fixture was red.",
    ]
    assert reopened["messages"][0]["image_id"] == media["id"]


def test_generation_link_is_idempotent_and_owned(client, auth, pair):
    owner = auth()
    stranger = {"Authorization": f"Bearer {pair()['access_token']}"}
    first = client.post(HISTORY, headers=owner).json()["id"]
    second = client.post(HISTORY, headers=owner).json()["id"]
    other_chat = client.post(HISTORY, headers=stranger).json()["id"]
    job = client.post("/api/v1/jobs", headers=owner, json={
        "task": "text_to_image", "model_id": "z-image-turbo", "params": {"prompt": "A violet square"},
    }).json()["job"]
    body = {"job_id": job["id"]}
    assert client.post(f"{HISTORY}/{other_chat}/generation", json=body, headers=stranger).status_code == 404
    assert client.post(f"{HISTORY}/{first}/generation", json=body, headers=owner).status_code == 204
    assert client.post(f"{HISTORY}/{first}/generation", json=body, headers=owner).status_code == 204
    assert client.post(f"{HISTORY}/{second}/generation", json=body, headers=owner).status_code == 409
    messages = client.get(f"{HISTORY}/{first}", headers=owner).json()["messages"]
    assert [(row["role"], row["text"], row["job_id"]) for row in messages] == [
        ("user", "A violet square", None), ("assistant", "", job["id"]),
    ]


def test_concurrent_sends_keep_a_single_pending_turn(client, auth):
    owner = auth()
    load_id = _load(client, owner)
    conversation_id = client.post(HISTORY, headers=owner).json()["id"]
    rendezvous = Barrier(2, timeout=5)

    def send(text):
        rendezvous.wait()
        return client.post(CHAT, headers=owner, json={
            "load_id": load_id, "conversation_id": conversation_id, "turns": [{"role": "user", "text": text}],
        })

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(send, ("Synthetic first send", "Synthetic concurrent send")))
    assert sorted(response.status_code for response in responses) == [202, 409]
    history = client.get(f"{HISTORY}/{conversation_id}", headers=owner).json()
    assert len(history["messages"]) == 1
    assert history["pending_job_id"] == next(r.json()["job"]["id"] for r in responses if r.status_code == 202)


def test_existing_account_is_upgraded_without_reading_other_accounts(monkeypatch):
    monkeypatch.setenv("LAS_ACCOUNT_MODE", "true")
    config.get_settings.cache_clear()
    sent: dict[str, str] = {}
    monkeypatch.setattr(accounts, "send_otp", lambda address, code: sent.__setitem__(address, code))
    try:
        with TestClient(create_app(), client=("127.0.0.1", 12345)) as client:
            def register(email: str) -> tuple[str, dict[str, str]]:
                body = {"email": email, "password": "synthetic-only-password"}
                assert client.post("/api/v1/account/register", json=body).status_code == 202
                assert client.post("/api/v1/account/verify", json={
                    "email": email, "code": sent[email],
                }).json()["verified"]
                tokens = client.post("/api/v1/account/login", json=body).json()
                return tokens["device_id"], {"Authorization": f"Bearer {tokens['access_token']}"}

            owner_id, owner = register("dreamer-owner@example.org")
            _, stranger = register("dreamer-other@example.org")
            # Simulate an existing account with the schema in use before this upgrade.
            with accounts.user_db(owner_id) as legacy:
                legacy.execute("DROP TABLE dreamer_messages")
                legacy.execute("DROP TABLE dreamer_conversations")
            created = client.post(HISTORY, headers=owner)
            assert created.status_code == 201, created.text
            chat_url = f"{HISTORY}/{created.json()['id']}"
            with accounts.scope(owner_id):
                load_id = _load(client, owner)
                queued = client.post(CHAT, headers=owner, json={
                    "load_id": load_id, "conversation_id": created.json()["id"],
                    "turns": [{"role": "user", "text": "Synthetic account message"}],
                })
                assert queued.status_code == 202, queued.text
                _answer(queued.json()["job"]["id"], "Synthetic account answer")
            assert client.get(chat_url, headers=owner).json()["messages"][-1]["text"] == "Synthetic account answer"
            assert client.get("/api/v1/account/history", headers=owner).json() == {"items": []}
            assert client.get(HISTORY, headers=stranger).json() == {"items": []}
            assert client.get(chat_url, headers=stranger).status_code == 404
    finally:
        config.get_settings.cache_clear()


def test_schema_command_is_repeatable_and_preserves_normal_jobs(tmp_path):
    path = tmp_path / "fixture-history.sqlite3"
    engine = create_engine(URL.create("sqlite", database=str(path)))
    try:
        url = f"sqlite:///{path.as_posix()}"
        alembic = Config(str(config.REPO_ROOT / "backend" / "alembic.ini"))
        alembic.set_main_option("sqlalchemy.url", url)
        command.upgrade(alembic, "0005")
        with Session(engine) as db:
            job = Job(task="text_to_image", model_id="z-image-turbo", params={"prompt": "Synthetic existing job"})
            db.add(job)
            db.flush()
            job_id = job.id
            db.commit()
        assert not inspect(engine).has_table("dreamer_conversations")
        args = [sys.executable, "-m", "studio.dreamer_history", "--database", str(path)]
        for _ in range(2):
            result = subprocess.run(args, capture_output=True, text=True, check=True)
            assert "The Dreamer history tables are ready." in result.stdout
        assert {"dreamer_conversations", "dreamer_messages"} <= set(inspect(engine).get_table_names())
        init_db(url)
        with engine.connect() as conn:
            assert conn.exec_driver_sql("SELECT version_num FROM alembic_version").scalar_one() == "0006"
        with Session(engine) as db:
            job = db.get(Job, job_id)
            assert job is not None and job.params["prompt"] == "Synthetic existing job"
    finally:
        engine.dispose()
