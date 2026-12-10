"""Video-to-video input validation and clip conditioning tests."""

from __future__ import annotations

import subprocess

from studio.inference.templates import build_graph, load_template
from studio.media import ffprobe
from studio.video_edit import frames_for, prepare, retain_audio


def source_clip(path):
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=384x384:rate=24",
         "-f", "lavfi", "-i", "sine=frequency=440", "-t", "2.5", "-c:v", "libx264",
         "-pix_fmt", "yuv420p", "-c:a", "aac", str(path)], check=True, timeout=60,
    )


def test_video_upload_and_job_input_are_distinct(client, auth, tmp_path):
    clip = tmp_path / "source.mp4"
    source_clip(clip)
    headers = auth()
    assert client.post("/api/v1/media/upload-video", files={"file": ("bad.mp4", b"bad", "video/mp4")},
                       headers=headers).status_code == 415
    assert client.post("/api/v1/media/upload-video", files={"file": ("source.mp4", clip.read_bytes(), "video/mp4")}
                       ).status_code == 401
    uploaded = client.post("/api/v1/media/upload-video",
                           files={"file": ("source.mp4", clip.read_bytes(), "video/mp4")}, headers=headers)
    assert uploaded.status_code == 201, uploaded.text
    media = uploaded.json()
    assert media["kind"] == "video" and media["role"] == "input" and media["duration_s"] > 2
    assert client.get(media["urls"]["stream"]).status_code == 401
    body = {"task": "video_to_video", "model_id": "ltx-2.5", "params": {"prompt": "turn the sky blue"},
            "input_media_ids": [media["id"]]}
    job = client.post("/api/v1/jobs", json=body, headers=headers)
    assert job.status_code == 202, job.text
    assert job.json()["job"]["params"]["frames"] == frames_for(media["duration_s"])
    assert job.json()["job"]["params"]["strength"] == 0.6
    assert client.post("/api/v1/jobs", json={**body, "input_media_ids": []}, headers=headers).status_code == 422
    assert client.post("/api/v1/jobs", json={**body, "params": {"prompt": "x", "strength": 1}},
                       headers=headers).status_code == 422
    assert client.post("/api/v1/generate/video", json={"input_media_ids": [media["id"]]},
                       headers=headers).status_code == 422


def test_full_clip_is_conditioned_and_original_audio_is_retained(tmp_path):
    source = tmp_path / "source.mp4"
    prepared = tmp_path / "prepared.mp4"
    result = tmp_path / "result.mp4"
    source_clip(source)
    n = frames_for(ffprobe(source)["duration_s"])
    prepare(source, prepared, 384, 384, n)
    assert ffprobe(prepared)["frames"] == n
    assert ffprobe(prepared)["audio_codec"] is None
    retain_audio(prepared, source, result)
    result_info = ffprobe(result)
    assert result_info["audio_codec"] == "aac"
    assert abs(result_info["duration_s"] - ffprobe(source)["duration_s"]) <= 1 / 24


def test_video_edit_graph_uses_video_guide_in_both_passes():
    template = load_template("ltx25_v2v")
    graph = build_graph(template, {"input_video": "las/source.mp4", "strength": 0.6,
                                   "frames": 57, "fps": 24, "width_half": 192, "height_half": 192})
    assert graph["30"]["inputs"]["file"] == "las/source.mp4"
    assert graph["11"]["inputs"]["length"] == 57
    assert graph["33"]["inputs"]["image"] == ["31", 0]
    assert graph["34"]["inputs"]["image"] == ["31", 0]
    assert graph["33"]["inputs"]["strength"] == graph["34"]["inputs"]["strength"] == 0.6
