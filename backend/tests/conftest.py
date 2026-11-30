"""Test fixtures: every test gets its own data directory and SQLite database."""

from __future__ import annotations

import os
import tempfile
from pathlib import Path

import pytest

_BASE = Path(__file__).resolve().parents[2] / "data" / "pytest-tmp"
_BASE.mkdir(parents=True, exist_ok=True)
os.environ.setdefault("LAS_DATA_DIR", tempfile.mkdtemp(prefix="las-test-", dir=_BASE))

from fastapi.testclient import TestClient  # noqa: E402

from studio import config, db, localauth  # noqa: E402


def _reset_caches() -> None:
    config.get_settings.cache_clear()
    db.get_engine.cache_clear()
    db._factory.cache_clear()


@pytest.fixture(autouse=True)
def isolated_data(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("LAS_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.delenv("LAS_DB_PATH", raising=False)
    _reset_caches()
    s = config.get_settings()
    s.ensure_dirs()
    db.init_db()
    yield
    db.get_engine().dispose()
    _reset_caches()


@pytest.fixture
def settings():
    return config.get_settings()


def _make_client(host: str):
    from studio.api.app import create_app

    return TestClient(create_app(), client=(host, 50123))


@pytest.fixture
def client():
    with _make_client("127.0.0.1") as c:
        yield c


@pytest.fixture
def remote_client():
    with _make_client("192.168.1.50") as c:
        yield c


@pytest.fixture
def auth(client):
    def make() -> dict[str, str]:
        r = client.post("/api/v1/auth/local", json={"device_name": "pytest"},
                        headers={localauth.HEADER: localauth.read_token() or ""})
        assert r.status_code == 200, r.text
        return {"Authorization": f"Bearer {r.json()['access_token']}"}

    return make


@pytest.fixture
def pair(client):
    def make() -> dict:
        code = client.post("/api/v1/auth/pairing-code",
                           headers={localauth.HEADER: localauth.read_token() or ""}).json()["code"]
        r = client.post("/api/v1/auth/pair", json={"code": code, "device_name": "Test iPhone", "platform": "ios"})
        assert r.status_code == 200, r.text
        return r.json()

    return make
