"""Unit tests for the registry, templates, queue and downloader (CPU only)."""

from __future__ import annotations

import hashlib

import httpx
import pytest

from studio.db import Job, session_scope
from studio.inference.comfyui import is_oom
from studio.inference.templates import ParamError, build_graph, load_template, resolve_params
from studio.jobqueue import claim_next, enqueue, finish, recover_interrupted, requeue_front
from studio.model_manager import downloader
from studio.model_manager.registry import ModelFile, get_registry


def test_output_follows_input_aspect_when_size_not_chosen():
    from studio.inference.templates import fit_to_input_aspect

    reg = get_registry()
    m = reg.model("wan2.2-ti2v-5b")
    base = resolve_params(m, "image_to_video", {"prompt": "x"}, "draft")  # 832x480 landscape
    portrait = fit_to_input_aspect(m, "image_to_video", {}, base, 768, 1344)
    assert portrait["width"] < portrait["height"]
    assert portrait["width"] % 32 == 0 and portrait["height"] % 32 == 0
    assert abs(portrait["width"] * portrait["height"] - 832 * 480) / (832 * 480) < 0.1
    square = fit_to_input_aspect(m, "image_to_video", {}, base, 1024, 1024)
    assert abs(square["width"] - square["height"]) <= 32
    # an explicit size from the client always wins
    assert fit_to_input_aspect(m, "image_to_video", {"width": 832}, base, 768, 1344) == base
    resolve_params(m, "image_to_video", {"prompt": "x", "width": portrait["width"],
                                         "height": portrait["height"]})  # still valid for the model


def test_registry_is_valid_and_pinned():
    reg = get_registry()
    for f in reg.files.values():
        assert f.path.endswith(".safetensors") and len(f.sha256) == 64
    for s in reg.sources.values():
        assert len(s.revision) == 40


def test_registry_rejects_unsafe_files():
    with pytest.raises(ValueError):
        ModelFile(source="x", path="a/model.ckpt", dest="vae", size=1, sha256="0" * 64)
    with pytest.raises(ValueError):
        ModelFile(source="x", path="../evil.safetensors", dest="vae", size=1, sha256="0" * 64)
    with pytest.raises(ValueError):
        ModelFile(source="x", path="a.safetensors", dest="../../Windows", size=1, sha256="0" * 64)


@pytest.mark.parametrize("model_id", sorted(get_registry().models))
def test_every_template_binds_every_param(model_id):
    reg = get_registry()
    m = reg.model(model_id)
    for task, tid in m.templates.items():
        tpl = load_template(tid)
        for p in m.params_for(task):
            assert p in tpl.bindings, f"{tid} has no binding for {p}"
        assert "prompt" in tpl.bindings and "seed" in tpl.bindings


def test_build_graph_sets_typed_values_without_string_injection():
    m = get_registry().model("z-image-turbo")
    params = resolve_params(m, "text_to_image", {"prompt": '"}, "evil": {"class_type": "Exec"', "seed": 5})
    params["filename_prefix"] = "las/x"
    g = build_graph(load_template("z_image_t2i"), params)
    assert "evil" not in g
    assert g["27"]["inputs"]["text"].startswith('"}')
    assert g["3"]["inputs"]["seed"] == 5


def test_wan14b_split_steps():
    m = get_registry().model("wan2.2-i2v-14b")
    p = resolve_params(m, "image_to_video", {"prompt": "x", "steps": 6})
    p.update(input_image="las/a.png", filename_prefix="x")
    g = build_graph(load_template("wan22_i2v_14b"), p)
    assert g["86"]["inputs"]["end_at_step"] == 3 and g["85"]["inputs"]["start_at_step"] == 3
    assert g["86"]["inputs"]["steps"] == g["85"]["inputs"]["steps"] == 6


def test_presets_apply_and_validate():
    m = get_registry().model("wan2.2-ti2v-5b")
    p = resolve_params(m, "image_to_video", {"prompt": "x"}, "draft")
    assert (p["width"], p["height"], p["frames"]) == (832, 480, 49)
    with pytest.raises(ParamError):
        resolve_params(m, "image_to_video", {"prompt": "x"}, "nonexistent")


def test_every_preset_of_every_model_is_valid():
    """A preset outside its own model's limits makes that quality level unusable from every client."""
    reg = get_registry()
    for m in reg.models.values():
        for task in m.tasks:
            for preset in m.presets:
                resolve_params(m, task, {"prompt": "x"}, preset)  # raises ParamError if invalid


def test_oom_detection():
    assert is_oom("torch.OutOfMemoryError", "CUDA out of memory. Tried to allocate 2.00 GiB")
    assert is_oom(None, "Allocation on device 0 would exceed allowed memory")
    assert not is_oom("ValueError", "bad shape")


def test_queue_one_job_at_a_time_priority_and_recovery():
    with session_scope() as s:
        a, _ = enqueue(s, device_id=None, task="text_to_image", model_id="z-image-turbo", params={"prompt": "a"})
        b, _ = enqueue(s, device_id=None, task="text_to_image", model_id="z-image-turbo", params={"prompt": "b"})
        c, _ = enqueue(s, device_id=None, task="text_to_image", model_id="z-image-turbo", params={"prompt": "c"},
                       priority=5)
        ids = (a.id, b.id, c.id)
    with session_scope() as s:
        first = claim_next(s)
        assert first.id == ids[2]  # higher priority first
        assert claim_next(s) is None  # one GPU job at a time
    with session_scope() as s:
        assert recover_interrupted(s) == 1
        assert s.get(Job, ids[2]).status == "interrupted"
    with session_scope() as s:
        nxt = claim_next(s)
        assert nxt.id == ids[0]
        requeue_front(s, nxt.id, "oom")
    with session_scope() as s:
        again = claim_next(s)
        assert again.id == ids[0] and again.attempts == 2
        finish(s, again.id, "completed")
        finish(s, ids[1], "cancelled")


class _FakeTransport(httpx.BaseTransport):
    def __init__(self, payload: bytes, fail_after: int | None = None) -> None:
        self.payload, self.fail_after, self.calls = payload, fail_after, 0

    def handle_request(self, request):
        self.calls += 1
        rng = request.headers.get("range")
        start = int(rng.split("=")[1].split("-")[0]) if rng else 0
        body = self.payload[start:]
        if self.fail_after is not None and self.calls == 1:
            body = body[: self.fail_after]
            return httpx.Response(206 if rng else 200, stream=_Broken(body))
        return httpx.Response(206 if rng else 200, content=body)


class _Broken(httpx.SyncByteStream):
    def __init__(self, data: bytes) -> None:
        self.data = data

    def __iter__(self):
        yield self.data
        raise httpx.RemoteProtocolError("connection reset")


def _patch_client(monkeypatch, transport):
    real = httpx.Client

    def fake(*a, **kw):
        kw["transport"] = transport
        return real(*a, **kw)

    monkeypatch.setattr(downloader.httpx, "Client", fake)
    monkeypatch.setattr(downloader.time, "sleep", lambda s: None)


def test_download_resume_and_verify(monkeypatch, tmp_path):
    reg = get_registry()
    payload = b"x" * (3 * 1024 * 1024 + 123)
    f = ModelFile(id="t", source="z_image", path="split_files/vae/test.safetensors", dest="vae",
                  size=len(payload), sha256=hashlib.sha256(payload).hexdigest())
    transport = _FakeTransport(payload, fail_after=1024 * 1024)
    _patch_client(monkeypatch, transport)
    out = downloader.download_file(reg, f, tmp_path)
    assert out.read_bytes() == payload and transport.calls >= 2
    assert downloader.file_status(reg, f, tmp_path) == "verified"
    # Second call is a no-op (deduplicated by the verified index).
    calls = transport.calls
    downloader.download_file(reg, f, tmp_path)
    assert transport.calls == calls


def test_download_rejects_corrupt_file(monkeypatch, tmp_path):
    reg = get_registry()
    payload = b"y" * 2048
    f = ModelFile(id="t", source="z_image", path="split_files/vae/bad.safetensors", dest="vae",
                  size=len(payload), sha256="0" * 64)
    _patch_client(monkeypatch, _FakeTransport(payload))
    with pytest.raises(downloader.DownloadError, match="SHA-256"):
        downloader.download_file(reg, f, tmp_path)
    assert not (tmp_path / "vae" / "bad.safetensors").exists()


def test_disk_space_check(tmp_path):
    with pytest.raises(downloader.DownloadError, match="disk space"):
        downloader.check_disk_space(tmp_path, 10**15, 50)


def test_download_file_lock_is_exclusive_and_released(tmp_path):
    """Two downloaders (gateway + CLI) must never append to the same .part file at once."""
    from studio.model_manager.downloader import DownloadBusy, file_lock

    target = tmp_path / "model.safetensors"
    with file_lock(target):
        with pytest.raises(DownloadBusy):
            with file_lock(target):
                pass
    with file_lock(target):  # released after the holder exits
        pass
    assert not (tmp_path / "model.safetensors.lock").exists()


def test_power_hold_is_idempotent_and_released():
    from studio.monitoring import power

    power.release_awake()
    power.hold_awake()
    power.hold_awake()
    assert power.is_held()
    power.release_awake()
    assert not power.is_held()


def test_hf_token_from_env_or_dotenv_and_never_printed(tmp_path, monkeypatch):
    from studio.config import Settings

    monkeypatch.delenv("HF_TOKEN", raising=False)
    monkeypatch.delenv("LAS_HF_TOKEN", raising=False)
    assert Settings(_env_file=None).hf_token_value() is None

    env = tmp_path / ".env"
    env.write_text("HF_TOKEN=hf_fromdotenv\n", encoding="utf-8")
    s = Settings(_env_file=str(env))
    assert s.hf_token_value() == "hf_fromdotenv"
    assert "hf_fromdotenv" not in repr(s) and "hf_fromdotenv" not in str(s.model_dump())

    monkeypatch.setenv("HF_TOKEN", "hf_fromenv")
    assert Settings(_env_file=None).hf_token_value() == "hf_fromenv"
