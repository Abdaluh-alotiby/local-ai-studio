"""Exercise pixel project saves, queue association and game export without GPU weights."""

from __future__ import annotations

import asyncio
import base64
import json
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

from fastapi.testclient import TestClient
from PIL import Image

from studio import accounts, config
from studio.api.app import create_app
from studio.db import Job, new_id, session_scope
from studio.inference import pixel_runtime
from studio.jobqueue import finish
from studio.media import ingest_output
from studio.pixel import PixelAsset, PixelDocument, PixelFrame, PixelLayer, PixelPoint, export_assets


def frame(width: int, height: int, colour: tuple[int, int, int, int], duration: int = 100) -> PixelFrame:
    rgba = Image.new("RGBA", (width, height))
    rgba.putpixel((1, 1), colour)
    return PixelFrame(id=new_id(), duration_ms=duration,
                      layers=[PixelLayer(id=new_id(), name="Pixels", visible=True,
                                         rgba=base64.b64encode(rgba.tobytes()).decode())])


def asset(name: str, width: int = 32, height: int = 32, count: int = 1) -> PixelAsset:
    return PixelAsset(id=new_id(), name=name, kind="character", width=width, height=height,
                      pivot=PixelPoint(x=width // 2, y=height - 1), loop=True, approved=False, direction=None,
                      animation=None, master_id=None, reference_id=None, notes="", tile_width=16, tile_height=16,
                      frames=[frame(width, height, (25 + i * 10, 80, 120, 255), 80 + i) for i in range(count)])


def test_sheet_rectangles_and_deleted_frames_round_trip():
    master = asset("Asymmetric ranger")
    walk = asset("Walk left", count=8).model_copy(update={
        "kind": "animation", "animation": "walk", "direction": "left", "master_id": master.id,
        "loop": False,
    })
    deleted = walk.frames[2]
    remaining = [*walk.frames[:2], *walk.frames[3:]]
    walk = walk.model_copy(update={"frames": remaining})
    with ZipFile(BytesIO(export_assets(PixelDocument(assets=[master, walk])))) as archive:
        manifest = json.loads(archive.read("spritesheet.json"))
        sheet = Image.open(BytesIO(archive.read("spritesheet.png")))
        assert sheet.size == (224, 64) and sheet.mode == "RGBA"
        first, second = manifest["animations"]
        assert first["row"] == 0 and second["row"] == 1
        assert second["direction"] == "left" and second["loop"] is False
        assert [entry["id"] for entry in second["frames"]] == [entry.id for entry in remaining]
        assert deleted.id not in json.dumps(manifest)
        assert manifest["origin"] == "top-left" and manifest["duration_unit"] == "ms"
        for row in (first, second):
            for i, entry in enumerate(row["frames"]):
                rect = entry["rect"]
                standalone = Image.open(BytesIO(archive.read(entry["file"])))
                assert standalone.mode == "RGBA" and standalone.size == (32, 32)
                assert entry["order"] == i and entry["pivot"] == {"x": 16, "y": 31}
                crop = sheet.crop((rect["x"], rect["y"], rect["x"] + 32, rect["y"] + 32))
                assert crop.tobytes() == standalone.tobytes()
        assert [entry["duration_ms"] for entry in second["frames"]] == [entry.duration_ms for entry in remaining]
        assert sheet.crop((32, 0, 224, 32)).getbbox() is None


def test_pixel_edit_while_job_runs_then_review_and_export(client, auth, tmp_path):
    headers = auth()
    prefix = "/api/v1/pixel/projects"
    creation = client.post(prefix, headers=headers, json={"name": "Lantern Town"})
    assert creation.status_code == 201, creation.text
    created = creation.json()
    url = f"{prefix}/{created['id']}"
    first = asset("Courier")
    body = {"name": created["name"], "revision": 1,
            "document": {"theme": {"description": "Night market"}, "assets": [first.model_dump(mode="json")],
                         "selected_asset_id": first.id}}
    saved = client.put(url, headers=headers, json=body)
    assert saved.status_code == 200, saved.text
    assert client.put(url, headers=headers, json=body).status_code == 409
    queued = client.post(f"{url}/jobs", headers=headers, json={
        "asset_id": first.id, "model_id": "z-image-turbo", "prompt": "Raincoat and bicycle",
    })
    assert queued.status_code == 202, queued.text
    item, = queued.json()["items"]
    job = item["job"]
    assert "Night market" in item["style_used"]
    assert client.get(f"/api/v1/jobs/{job['id']}", headers=headers).json()["status"] == "queued"
    doc = saved.json()["document"]
    doc["assets"][0]["frames"] = [frame(32, 32, (50, 70, 90, 255)).model_dump()]
    assert client.put(url, headers=headers, json={"name": created["name"], "revision": 2, "document": doc}).is_success
    elsewhere = client.post(prefix, headers=headers, json={"name": "Caves"}).json()
    other_url = f"{prefix}/{elsewhere['id']}"
    assert client.get(f"{other_url}/jobs", headers=headers).json()["items"] == []

    sample = tmp_path / "fixture.png"
    Image.new("RGBA", (64, 64), (120, 30, 60, 255)).save(sample)
    with session_scope() as db:
        media = ingest_output(db, sample, "image", job_id=job["id"], model_id=job["model_id"], prompt="fixture",
                              source_media_ids=[], meta={})
        media_id = media.id
        finish(db, job["id"], "completed", result_media_ids=[media_id])
    reopened = client.post(f"{url}/open", headers=headers).json()
    assert reopened["document"] == doc and reopened["revision"] == 3
    completed, = client.get(f"{url}/jobs", headers=headers).json()["items"]
    assert completed["base_revision"] == 2 and completed["job"]["status"] == "completed"
    path = f"/jobs/{job['id']}/candidates/{media_id}"
    assert client.get(other_url + path, headers=headers).status_code == 404
    candidate = client.get(url + path, headers=headers).json()
    assert base64.b64decode(candidate["rgba"]) == bytes((120, 30, 60, 255)) * (32 * 32)
    output = client.get(f"{url}/export", headers=headers).json()
    with ZipFile(BytesIO(base64.b64decode(output["archive"]))) as exported:
        png = Image.open(BytesIO(exported.read("spritesheet.png")))
        assert png.getpixel((1, 1)) == (50, 70, 90, 255)


def test_approved_native_reference_remains_immutable(client, auth, monkeypatch):
    headers = auth()
    monkeypatch.setattr("studio.api.routes_pixel.pixel_ready", lambda *_: True)
    base = "/api/v1/pixel/projects"
    project = client.post(base, headers=headers, json={"name": "Native sprites"}).json()
    url = f"{base}/{project['id']}"
    master = asset("Ranger").model_copy(update={"approved": True})
    right = asset("Right").model_copy(update={"kind": "view", "master_id": master.id, "direction": "right"})
    wrong = asset("Wrong size", 24, 24)
    body = {"name": "Native sprites", "revision": 1,
            "document": {"assets": [a.model_dump() for a in (master, right, wrong)]}}
    assert client.put(url, headers=headers, json=body).status_code == 200
    native = client.post(f"{url}/jobs", headers=headers, json={
        "asset_id": right.id, "model_id": "pixelsprite-animgpt", "motion": "view",
    })
    assert native.status_code == 202, native.text
    job, = native.json()["items"]
    assert job["job"]["params"]["azimuth"] == 270 and job["job"]["params"]["size"] == 32
    unsupported = client.post(f"{url}/jobs", headers=headers, json={
        "asset_id": right.id, "model_id": "pixelsprite-animgpt", "motion": "dragon sword spin",
    })
    assert unsupported.status_code == 422
    size = client.post(f"{url}/jobs", headers=headers, json={
        "asset_id": wrong.id, "model_id": "pixelsprite-canvas-v2", "prompt": "Blue ranger",
    })
    assert size.status_code == 422
    body["revision"] = 2
    body["document"]["assets"][0]["approved"] = False
    assert client.put(url, headers=headers, json=body).status_code == 409


def test_continue_selected_frame_captures_pixels_and_returns_ten_ordered_outputs(client, auth, monkeypatch):
    headers = auth()
    monkeypatch.setattr("studio.api.routes_pixel.pixel_ready", lambda *_: True)
    monkeypatch.setattr(pixel_runtime, "pixel_ready", lambda *_: True)
    base = "/api/v1/pixel/projects"
    project = client.post(base, headers=headers, json={"name": "Knight"}).json()
    url = f"{base}/{project['id']}"
    knight = asset("Knight", count=2)
    chosen = knight.frames[1]
    opaque = Image.new("RGBA", (32, 32), (230, 220, 180, 255))
    opaque.putpixel((1, 1), (60, 80, 110, 255))
    chosen.layers[0].rgba = base64.b64encode(opaque.tobytes()).decode()
    body = {"name": "Knight", "revision": 1, "document": {"assets": [knight.model_dump()]}}
    assert client.put(url, headers=headers, json=body).status_code == 200
    request = {"asset_id": knight.id, "model_id": "pixelsprite-animgpt", "motion": "walk",
               "continue_from": {"frame_id": chosen.id, "direction": "front-right"}}
    assert client.post(f"{url}/jobs", headers=headers, json=request).status_code == 422
    assert client.post(f"{url}/jobs", headers=headers, json={**request, "count": 2}).status_code == 422
    request["continue_from"]["remove_background"] = True
    queued = client.post(f"{url}/jobs", headers=headers, json=request)
    assert queued.status_code == 202, queued.text
    item, = queued.json()["items"]
    assert item["anchor_frame_id"] == chosen.id and "reference_rgba" not in queued.text
    job_id = item["job"]["id"]

    body["revision"] = 2
    body["document"]["assets"][0]["frames"].pop()
    assert client.put(url, headers=headers, json=body).status_code == 200

    class FinishedProcess:
        returncode = 0

        async def communicate(self):
            return b"", b""

    async def simulate_runner(*args, **kwargs):
        stage = Path(args[-1])
        params = json.loads((stage / "input.json").read_text("utf-8"))
        assert params["continue_from_reference"] and params["azimuth"] == 315
        assert "reference_rgba" not in params
        with Image.open(stage / "master.png") as ref:
            assert ref.getpixel((0, 0))[3] == 0
            assert ref.getpixel((1, 1)) == (60, 80, 110, 255)
        for i in range(10):
            image = Image.new("RGBA", (32, 32))
            image.putpixel((1, 1), (i, 80, 110, 255))
            image.save(stage / f"frame-{i:03}.png")
        (stage / "stats.json").write_text("{}", encoding="utf-8")
        return FinishedProcess()

    monkeypatch.setattr(pixel_runtime.asyncio, "create_subprocess_exec", simulate_runner)
    with session_scope() as db:
        job = db.get(Job, job_id)
        assert job is not None
        asyncio.run(pixel_runtime.run_pixel_job(config.get_settings(), job))
    result, = client.get(f"{url}/jobs", headers=headers).json()["items"]
    assert result["job"]["status"] == "completed"
    ids = result["job"]["result_media_ids"]
    assert len(ids) == 10
    for i, media_id in enumerate(ids):
        pixels = client.get(f"{url}/jobs/{job_id}/candidates/{media_id}", headers=headers).json()
        assert base64.b64decode(pixels["rgba"])[(32 + 1) * 4] == i


def test_pixel_image_import_preserves_alpha_and_requires_project_access(client, auth):
    headers = auth()
    base = "/api/v1/pixel/projects"
    project = client.post(base, headers=headers, json={"name": "Imports"}).json()
    target = asset("Sprite")
    url = f"{base}/{project['id']}"
    saved = client.put(url, headers=headers, json={
        "name": "Imports", "revision": 1, "document": {"assets": [target.model_dump()]},
    })
    assert saved.status_code == 200, saved.text
    path = f"{url}/assets/{target.id}/import"

    def files(image):
        stream = BytesIO()
        image.save(stream, format="PNG")
        return {"file": ("sprite.png", stream.getvalue(), "image/png")}

    sprite = Image.new("RGBA", (32, 32))
    sprite.putpixel((1, 1), (120, 75, 0, 128))
    assert client.post(path, files=files(sprite)).status_code == 401
    response = client.post(path, headers=headers, files=files(sprite))
    assert response.status_code == 200, response.text
    assert base64.b64decode(response.json()["rgba"]) == sprite.tobytes()
    assert client.post(path, headers=headers, files={"file": ("bad.png", b"not an image")}).status_code == 422

    photo = Image.new("RGB", (8, 8), (255, 255, 255))
    photo.putpixel((3, 3), (120, 75, 0))
    assert client.post(path, headers=headers, files=files(photo)).status_code == 422
    converted = client.post(path, headers=headers, files=files(photo), params={"conversion": True})
    assert converted.status_code == 200, converted.text
    result = Image.frombytes("RGBA", (32, 32), base64.b64decode(converted.json()["rgba"]))
    assert result.getpixel((0, 0)) == (0, 0, 0, 0)
    assert result.getpixel((13, 13)) == (120, 75, 0, 255)
    assert client.get(url, headers=headers).json()["revision"] == 2


def test_pixel_project_is_private_to_its_account(monkeypatch):
    monkeypatch.setenv("LAS_ACCOUNT_MODE", "true")
    config.get_settings.cache_clear()
    codes = {}
    monkeypatch.setattr(accounts, "send_otp", lambda email, code: codes.__setitem__(email, code))
    prefix = "/api/v1/pixel/projects"
    try:
        with TestClient(create_app(), base_url="https://studio.test", client=("127.0.0.1", 12345)) as client:
            def headers(email):
                details = {"email": email, "password": "pixel-workspace-test"}
                assert client.post("/api/v1/account/register", json=details).status_code == 202
                verification = client.post("/api/v1/account/verify", json={"email": email, "code": codes[email]})
                assert verification.json()["verified"]
                login = client.post("/api/v1/account/login", json=details).json()
                return {"Authorization": f"Bearer {login['access_token']}"}

            artist = headers("pixel-artist@example.org")
            other = headers("pixel-other@example.org")
            response = client.post(prefix, json={"name": "Private characters"}, headers=artist)
            assert response.status_code == 201, response.text
            url = f"{prefix}/{response.json()['id']}"
            assert client.get(url, headers=artist).status_code == 200
            assert client.get(url, headers=other).status_code == 404
            assert client.get(f"{url}/jobs", headers=other).status_code == 404
            assert client.get(f"{url}/export", headers=other).status_code == 404
            assert client.post(f"{url}/assets/{new_id()}/import", headers=other,
                               files={"file": ("sprite.png", b"private")}).status_code == 404
            assert client.get(prefix, headers=other).json()["items"] == []
    finally:
        config.get_settings.cache_clear()
