"""Exercise video editing through the account API with a local inference stand-in."""

import asyncio
import shutil
import subprocess
from unittest.mock import AsyncMock

from fastapi.testclient import TestClient

from studio import accounts, config
from studio.api.app import create_app
from studio.inference.base import OutputFile
from studio.media import ffprobe
from studio.worker import Worker


def test_video_edit_account_workflow(tmp_path, monkeypatch):
    data_dir = tmp_path / "accounts"
    monkeypatch.setenv("LAS_DATA_DIR", str(data_dir))
    monkeypatch.setenv("LAS_ACCOUNT_MODE", "true")
    sent: dict[str, str] = {}
    monkeypatch.setattr(accounts, "send_otp", lambda address, code: sent.__setitem__(address, code))
    config.get_settings.cache_clear()

    clip = tmp_path / "source.mp4"
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=384x384:rate=24",
         "-f", "lavfi", "-i", "sine=frequency=440", "-t", "2.5", "-c:v", "libx264", "-c:a", "aac", str(clip)],
        check=True, timeout=60,
    )
    clip_bytes = clip.read_bytes()
    try:
        with TestClient(create_app(), client=("127.0.0.1", 12345)) as client:
            def register(address):
                credentials = {"email": address, "password": "v2v-test-password"}
                assert client.post("/api/v1/account/register", json=credentials).status_code == 202
                assert client.post("/api/v1/account/verify", json={"email": address, "code": sent[address]}).json() == {
                    "verified": True,
                }
                login = client.post("/api/v1/account/login", json=credentials)
                assert login.status_code == 200
                return {"Authorization": f"Bearer {login.json()['access_token']}"}

            owner = register("video-owner@example.org")
            other = register("video-other@example.org")
            upload = client.post("/api/v1/media/upload-video", headers=owner,
                                 files={"file": ("source.mp4", clip_bytes, "video/mp4")})
            assert upload.status_code == 201, upload.text
            source = upload.json()
            body = {"task": "video_to_video", "model_id": "ltx-2.5", "preset": "draft",
                    "params": {"prompt": "make the sky blue"}, "input_media_ids": [source["id"]]}
            assert client.post("/api/v1/jobs", json=body, headers=other).status_code == 422
            queued = client.post("/api/v1/jobs", json=body, headers=owner)
            assert queued.status_code == 202, queued.text
            job_id = queued.json()["job"]["id"]
            user_id = client.get("/api/v1/account/me", headers=owner).json()["id"]
            worker = Worker()
            prepared = data_dir / "media" / "comfy_in" / "las" / f"{job_id}_v2v.mp4"
            generated = data_dir / "media" / "comfy_out" / "las" / f"{job_id}_00001_.mp4"

            async def stage_video(path):
                prepared.parent.mkdir(parents=True)
                shutil.copyfile(path, prepared)
                assert ffprobe(prepared)["frames"] == 65
                return f"las/{prepared.name}"

            async def generate(req, _progress):
                assert req.template_id == "ltx25_v2v"
                assert req.graph["30"]["inputs"]["file"] == f"las/{prepared.name}"
                generated.parent.mkdir(parents=True)
                shutil.copyfile(prepared, generated)
                return [OutputFile(path=generated, kind="video")]

            monkeypatch.setattr("studio.worker.file_status", lambda *_: "present")
            monkeypatch.setattr(worker.runtime, "ensure_running", AsyncMock())
            monkeypatch.setattr(worker.provider, "upload_input", stage_video)
            monkeypatch.setattr(worker.provider, "run", generate)
            with accounts.scope(user_id):
                assert asyncio.run(worker._cycle_user())
            completed = client.get(f"/api/v1/jobs/{job_id}", headers=owner).json()
            assert completed["status"] == "completed", completed
            result_id, = completed["result_media_ids"]
            result = client.get(f"/api/v1/media/{result_id}", headers=owner).json()
            assert result["source_media_ids"] == [source["id"]]
            assert result["meta"]["video"]["audio_codec"] == "aac"
            stream = result["urls"]["stream"]
            assert client.get(stream, headers=other).status_code == 404
            assert client.get(stream, headers={**owner, "Range": "bytes=0-31"}).status_code == 206
            assert not prepared.exists() and not generated.exists()
    finally:
        config.get_settings.cache_clear()
