"""API tests (CPU only; no GPU, ComfyUI or model files needed)."""

from __future__ import annotations

import datetime as dt
import io
import json

import pytest
from PIL import Image

from studio.db import Media, Token, session_scope


def png_bytes(w=256, h=256, color=(200, 50, 50)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (w, h), color).save(buf, "PNG")
    return buf.getvalue()


# ---- health & auth --------------------------------------------------------------------------------
def test_health_is_public_and_minimal(client):
    r = client.get("/api/v1/health")
    assert r.status_code == 200
    assert set(r.json()) == {"status", "version"}


def test_protected_endpoints_require_token(client):
    for path in ("/api/v1/models", "/api/v1/jobs", "/api/v1/media", "/api/v1/system/info"):
        r = client.get(path)
        assert r.status_code == 401, path
        assert r.json()["error"]["code"] == "unauthorized"
        assert r.json()["request_id"]


def test_pairing_flow_and_refresh_rotation(client, pair):
    tokens = pair()
    h = {"Authorization": f"Bearer {tokens['access_token']}"}
    assert client.get("/api/v1/auth/me", headers=h).status_code == 200
    r = client.post("/api/v1/auth/refresh", json={"refresh_token": tokens["refresh_token"]})
    assert r.status_code == 200
    # Refresh tokens are single-use.
    r2 = client.post("/api/v1/auth/refresh", json={"refresh_token": tokens["refresh_token"]})
    assert r2.status_code == 401
    assert r2.json()["error"]["code"] == "invalid_refresh_token"


def test_pairing_code_single_use(client):
    from studio import localauth

    code = client.post("/api/v1/auth/pairing-code", headers={localauth.HEADER: localauth.read_token()}).json()["code"]
    body = {"code": code, "device_name": "iPhone", "platform": "ios"}
    assert client.post("/api/v1/auth/pair", json=body).status_code == 200
    assert client.post("/api/v1/auth/pair", json=body).status_code == 401


def test_wrong_pairing_code_rejected(client):
    r = client.post("/api/v1/auth/pair", json={"code": "AAAA-BBBB", "device_name": "x", "platform": "ios"})
    assert r.status_code == 401


def test_pairing_code_requires_loopback(remote_client):
    r = remote_client.post("/api/v1/auth/pairing-code")
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "local_only"


def test_forwarded_requests_are_not_local(client):
    r = client.post("/api/v1/auth/pairing-code", headers={"X-Forwarded-For": "203.0.113.5"})
    assert r.status_code == 403


def test_expired_access_token(client, auth):
    h = auth()
    with session_scope() as s:
        for t in s.query(Token).filter(Token.kind == "access"):
            t.expires_at = dt.datetime.now(dt.UTC) - dt.timedelta(seconds=1)
    r = client.get("/api/v1/auth/me", headers=h)
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "token_expired"


def test_revoked_device_loses_access(client, auth, pair):
    admin = auth()
    phone = pair()
    ph = {"Authorization": f"Bearer {phone['access_token']}"}
    assert client.get("/api/v1/auth/me", headers=ph).status_code == 200
    r = client.post("/api/v1/auth/revoke", json={"device_id": phone["device_id"]}, headers=admin)
    assert r.status_code == 200
    assert client.get("/api/v1/auth/me", headers=ph).status_code == 401
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": phone["refresh_token"]}).status_code == 401


def test_tokens_are_stored_hashed(client, pair):
    t = pair()
    with session_scope() as s:
        hashes = [row.token_hash for row in s.query(Token)]
    assert t["access_token"] not in hashes and t["refresh_token"] not in hashes


# ---- models -----------------------------------------------------------------------------------------
def test_models_list_and_capabilities(client, auth):
    h = auth()
    items = client.get("/api/v1/models", headers=h).json()["items"]
    ids = {m["id"] for m in items}
    assert {"z-image-turbo", "wan2.2-ti2v-5b", "wan2.2-i2v-14b"} <= ids
    # The Create form is built from the list: every item must carry its capabilities.
    for m in items:
        assert m["capabilities"] and set(m["capabilities"]["tasks"]) == set(m["tasks"]), m["id"]
    cap =client.get("/api/v1/models/z-image-turbo/capabilities", headers=h).json()
    assert "text_to_image" in cap["tasks"]
    assert cap["supports_negative_prompt"] is False
    assert client.get("/api/v1/models/nope", headers=h).status_code == 404


def test_download_requires_confirmation(client, auth):
    r = client.post("/api/v1/models/z-image-turbo/download", json={}, headers=auth())
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "confirmation_required"
    assert r.json()["error"]["details"]["license"] == "Apache-2.0"


# ---- jobs -------------------------------------------------------------------------------------------
def test_submit_job_returns_immediately_and_is_idempotent(client, auth):
    h = {**auth(), "Idempotency-Key": "abc-123"}
    body = {"task": "text_to_image", "model_id": "z-image-turbo", "params": {"prompt": "a red fox", "seed": 7}}
    r1 = client.post("/api/v1/jobs", json=body, headers=h)
    assert r1.status_code == 202
    job = r1.json()["job"]
    assert job["status"] == "queued" and job["queue_position"] == 1
    assert job["params"]["steps"] == 8 and job["params"]["seed"] == 7
    r2 = client.post("/api/v1/jobs", json=body, headers=h)
    assert r2.json()["job"]["id"] == job["id"] and r2.json()["created"] is False


def test_invalid_params_are_rejected_with_field_errors(client, auth):
    body = {"task": "text_to_image", "model_id": "z-image-turbo",
            "params": {"prompt": "x", "width": 999, "steps": 500, "negative_prompt": "blurry", "lora": "x"}}
    r = client.post("/api/v1/jobs", json=body, headers=auth())
    assert r.status_code == 422
    d = r.json()["error"]["details"]
    assert {"width", "steps", "negative_prompt", "lora"} <= set(d)


def test_video_frames_rule(client, auth):
    h = auth()
    up = client.post("/api/v1/media/upload", files={"file": ("a.png", png_bytes(), "image/png")}, headers=h).json()
    body = {"task": "image_to_video", "model_id": "wan2.2-i2v-14b", "params": {"prompt": "x", "frames": 50},
            "input_media_ids": [up["id"]]}
    r = client.post("/api/v1/jobs", json=body, headers=h)
    assert r.status_code == 422 and "frames" in r.json()["error"]["details"]
    body["params"]["frames"] = 49
    assert client.post("/api/v1/jobs", json=body, headers=h).status_code == 202


def test_image_to_video_requires_input(client, auth):
    body = {"task": "image_to_video", "model_id": "wan2.2-i2v-14b", "params": {"prompt": "x"}}
    r = client.post("/api/v1/jobs", json=body, headers=auth())
    assert r.status_code == 422 and r.json()["error"]["code"] == "input_required"


def test_cancel_queued_job_and_retry(client, auth):
    h = auth()
    body = {"task": "text_to_image", "params": {"prompt": "x"}}
    job = client.post("/api/v1/jobs", json=body, headers=h).json()["job"]
    r = client.post(f"/api/v1/jobs/{job['id']}/cancel", headers=h)
    assert r.json()["status"] == "cancelled"
    assert client.post(f"/api/v1/jobs/{job['id']}/cancel", headers=h).status_code == 409
    r = client.post(f"/api/v1/jobs/{job['id']}/retry", headers=h)
    assert r.status_code == 202 and r.json()["job"]["retry_of"] == job["id"]


def test_unsupported_generation_is_reported_honestly(client, auth):
    r = client.post("/api/v1/generate/inpaint", headers=auth())
    assert r.status_code == 501 and r.json()["error"]["code"] == "capability_unavailable"


# ---- media ------------------------------------------------------------------------------------------
def test_upload_validates_real_images(client, auth):
    h = auth()
    ok = client.post("/api/v1/media/upload", files={"file": ("a.png", png_bytes(), "image/png")}, headers=h)
    assert ok.status_code == 201 and ok.json()["width"] == 256
    fake = client.post("/api/v1/media/upload", files={"file": ("a.png", b"<?php echo 1;", "image/png")}, headers=h)
    assert fake.status_code == 415
    bad_type = client.post("/api/v1/media/upload", files={"file": ("a.exe", b"MZ", "application/x-msdownload")},
                           headers=h)
    assert bad_type.status_code == 415
    tiny = client.post("/api/v1/media/upload", files={"file": ("a.png", png_bytes(10, 10), "image/png")}, headers=h)
    assert tiny.status_code == 422


def test_upload_size_limit(client, auth, settings):
    big = b"\x89PNG" + b"0" * (settings.max_upload_mb * 1024 * 1024 + 10)
    r = client.post("/api/v1/media/upload", files={"file": ("a.png", big, "image/png")}, headers=auth())
    assert r.status_code == 413


def test_range_streaming(client, auth):
    h = auth()
    m = client.post("/api/v1/media/upload", files={"file": ("a.png", png_bytes(), "image/png")}, headers=h).json()
    full = client.get(f"/api/v1/media/{m['id']}/stream", headers=h)
    assert full.status_code == 200 and full.headers["accept-ranges"] == "bytes"
    part = client.get(f"/api/v1/media/{m['id']}/stream", headers={**h, "Range": "bytes=0-9"})
    assert part.status_code == 206 and len(part.content) == 10
    assert part.headers["content-range"] == f"bytes 0-9/{len(full.content)}"
    tail = client.get(f"/api/v1/media/{m['id']}/stream", headers={**h, "Range": "bytes=-5"})
    assert tail.content == full.content[-5:]
    bad = client.get(f"/api/v1/media/{m['id']}/stream", headers={**h, "Range": "bytes=999999-"})
    assert bad.status_code == 416


def test_path_traversal_blocked(client, auth):
    h = auth()
    m = client.post("/api/v1/media/upload", files={"file": ("a.png", png_bytes(), "image/png")}, headers=h).json()
    with session_scope() as s:
        s.get(Media, m["id"]).rel_path = "../../../../Windows/win.ini"
    r = client.get(f"/api/v1/media/{m['id']}/download", headers=h)
    assert r.status_code == 400 and r.json()["error"]["code"] == "invalid_path"


def test_soft_delete_and_favorites(client, auth):
    h = auth()
    m = client.post("/api/v1/media/upload", files={"file": ("a.png", png_bytes(), "image/png")}, headers=h).json()
    assert client.patch(f"/api/v1/media/{m['id']}", json={"favorite": True}, headers=h).json()["favorite"]
    assert client.delete(f"/api/v1/media/{m['id']}", headers=h).json()["recoverable"] is True
    assert client.get(f"/api/v1/media/{m['id']}", headers=h).status_code == 404


def test_logs_redact_secrets(client, auth, settings):
    (settings.logs_path / "worker.log").write_text(
        "Authorization: Bearer abc.def.ghi\nHF_TOKEN=hf_abcdefghijklmnopqrstuvwxyz123\nok line\n", "utf-8")
    lines = client.get("/api/v1/system/logs?source=worker", headers=auth()).json()["lines"]
    text = "\n".join(lines)
    assert "abc.def.ghi" not in text and "hf_abcdefghijklmnopqrstuvwxyz123" not in text and "ok line" in text


# ---- websockets ---------------------------------------------------------------------------------------
def test_websocket_requires_auth(client):
    with client.websocket_connect("/api/v1/ws/jobs") as ws:
        ws.send_text(json.dumps({"type": "auth", "token": "nope"}))
        msg = json.loads(ws.receive_text())
        assert msg["type"] == "error"


def test_websocket_replays_events_since_seq(client, auth):
    h = auth()
    token = h["Authorization"][7:]
    client.post("/api/v1/jobs", json={"task": "text_to_image", "params": {"prompt": "a"}}, headers=h)
    with client.websocket_connect("/api/v1/ws/jobs") as ws:
        ws.send_text(json.dumps({"type": "auth", "token": token, "since": 0}))
        ready = json.loads(ws.receive_text())
        assert ready["type"] == "ready"
    with client.websocket_connect("/api/v1/ws/jobs") as ws:
        ws.send_text(json.dumps({"type": "auth", "token": token, "since": 1}))
        assert json.loads(ws.receive_text())["type"] == "ready"


@pytest.mark.parametrize("path", ["/api/docs", "/api/openapi.json"])
def test_openapi_available(client, path):
    assert client.get(path).status_code == 200


def test_local_auth_needs_the_bootstrap_secret(client):
    from studio import localauth

    body = {"device_name": "x"}
    assert client.post("/api/v1/auth/local", json=body).status_code == 403
    r = client.post("/api/v1/auth/local", json=body, headers={localauth.HEADER: "wrong"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "local_only"
    ok = client.post("/api/v1/auth/local", json=body, headers={localauth.HEADER: localauth.read_token()})
    assert ok.status_code == 200 and ok.json()["access_token"]


def test_bootstrap_file_is_owner_only():
    import subprocess
    import sys

    from studio import localauth

    localauth.write_token()
    if sys.platform == "win32":
        acl = subprocess.run(["icacls", str(localauth.token_path())], capture_output=True, text=True).stdout
        entries = [ln for ln in acl.splitlines()[0:-2] if ":(" in ln]
        assert len(entries) == 1 and "(F)" in entries[0], acl
        assert "(I)" not in acl  # no inherited entries
    else:
        assert (localauth.token_path().stat().st_mode & 0o777) == 0o600


def test_pairing_code_needs_bootstrap_or_device_token(client, auth):
    assert client.post("/api/v1/auth/pairing-code").status_code == 403
    assert client.post("/api/v1/auth/pairing-code", headers={"Authorization": "Bearer nope"}).status_code == 401
    r = client.post("/api/v1/auth/pairing-code", headers=auth())  # the desktop app, already paired
    assert r.status_code == 200 and len(r.json()["code"]) == 9
