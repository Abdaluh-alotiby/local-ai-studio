"""Direct API checks for the account gateway's authorization boundaries."""

from io import BytesIO

from fastapi.testclient import TestClient
from PIL import Image

from studio import accounts, config
from studio.api.app import create_app
from studio.db import session_scope
from studio.jobqueue import claim_next, enqueue, finish


def test_free_registration_and_isolation(tmp_path, monkeypatch):
    monkeypatch.setenv("LAS_ACCOUNT_MODE", "true")
    monkeypatch.setenv("LAS_DATA_DIR", str(tmp_path / "accounts"))
    monkeypatch.setattr(accounts, "send_otp", lambda address, code: sent.__setitem__(address, code))
    sent = {}
    config.get_settings.cache_clear()
    try:
        with TestClient(create_app(), client=("127.0.0.1", 12345)) as client:
            assert client.post("/api/v1/auth/local").status_code == 404
            assert client.post("/api/v1/jobs", json={}).status_code == 401
            assert client.post("/api/v1/account/payment-webhook", json={}).status_code == 404
            tokens = []
            for n in (1, 2):
                address = f"u{n}@example.org"
                credentials = {"email": address, "password": "correct-password-123"}
                assert client.post("/api/v1/account/register", json=credentials).status_code == 202
                assert client.post("/api/v1/account/login", json=credentials).status_code == 403
                wrong = "000000" if sent[address] != "000000" else "111111"
                assert client.post("/api/v1/account/verify", json={"email": address, "code": wrong}).json() == {
                    "verified": False
                }
                assert client.post("/api/v1/account/verify", json={"email": address, "code": sent[address]}).json() == {
                    "verified": True
                }
                tokens.append(client.post("/api/v1/account/login", json=credentials).json()["access_token"])
            ids = [
                client.get("/api/v1/account/me", headers={"Authorization": f"Bearer {t}"}).json()["id"] for t in tokens
            ]
            assert ids[0] != ids[1]
            assert accounts.user_path(ids[0]).is_dir() and accounts.user_path(ids[1]).is_dir()
            assert client.get("/api/v1/account/history", headers={"Authorization": f"Bearer {tokens[0]}"}).json() == {
                "items": []
            }
            assert (
                client.get(
                    "/api/v1/account/flags/unknown", headers={"Authorization": f"Bearer {tokens[0]}"}
                ).status_code
                == 403
            )
            assert (
                client.delete("/api/v1/account/me", headers={"Authorization": f"Bearer {tokens[0]}"}).status_code == 200
            )
            assert not accounts.user_path(ids[0]).exists() and accounts.user_path(ids[1]).exists()
            assert client.get("/api/v1/account/me", headers={"Authorization": f"Bearer {tokens[0]}"}).status_code == 401
    finally:
        config.get_settings.cache_clear()


def test_account_job_preview_and_completion(tmp_path, monkeypatch):
    monkeypatch.setenv("LAS_ACCOUNT_MODE", "true")
    monkeypatch.setenv("LAS_DATA_DIR", str(tmp_path / "studio"))
    sent = {}
    monkeypatch.setattr(accounts, "send_otp", lambda address, code: sent.__setitem__(address, code))
    config.get_settings.cache_clear()
    try:
        with TestClient(create_app(), client=("127.0.0.1", 12345)) as client:
            def register(address):
                credentials = {"email": address, "password": "preview-test-password"}
                assert client.post("/api/v1/account/register", json=credentials).status_code == 202
                verification = client.post("/api/v1/account/verify", json={"email": address, "code": sent[address]})
                assert verification.json()["verified"]
                login = client.post("/api/v1/account/login", json=credentials)
                return {"Authorization": f"Bearer {login.json()['access_token']}"}

            owner = register("preview-owner@example.org")
            other = register("preview-other@example.org")
            user_id = client.get("/api/v1/account/me", headers=owner).json()["id"]
            with accounts.scope(user_id), session_scope() as db:
                job, _ = enqueue(db, device_id=None, task="text_to_image", model_id="z-image-turbo",
                                 params={"prompt": "isolated preview fixture"})
                job_id = job.id
                assert claim_next(db).id == job_id
                preview = config.get_settings().media_path / "tmp" / "previews" / f"{job_id}.jpg"

            job_url = f"/api/v1/jobs/{job_id}"
            preview_url = f"{job_url}/preview"
            assert client.get(job_url, headers=owner).json()["preview_version"] is None
            assert client.get(preview_url, headers=owner).status_code == 404
            frame = BytesIO()
            Image.new("RGB", (16, 16), "red").save(frame, "JPEG")
            preview.write_bytes(frame.getvalue())

            listed, = client.get("/api/v1/jobs", headers=owner).json()["items"]
            assert listed["preview_version"] == preview.stat().st_mtime_ns // 1_000_000
            assert client.get(job_url, headers=owner).json()["preview_version"] == listed["preview_version"]
            response = client.get(preview_url, headers=owner)
            assert response.content == frame.getvalue()
            assert response.headers["cache-control"] == "no-store"
            assert client.get(preview_url).status_code == 401
            assert client.get(preview_url, headers=other).status_code == 404
            assert client.get("/api/v1/jobs", headers=other).json()["items"] == []

            with accounts.scope(user_id), session_scope() as db:
                finish(db, job_id, "completed")
            completed, = client.get("/api/v1/jobs", headers=owner).json()["items"]
            assert completed["status"] == "completed"
            assert completed["preview_version"] is None
            assert client.get(preview_url, headers=owner).status_code == 404
    finally:
        config.get_settings.cache_clear()
