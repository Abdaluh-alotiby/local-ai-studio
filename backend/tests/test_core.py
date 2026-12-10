"""Unit tests for the registry, templates, queue and downloader (CPU only)."""

from __future__ import annotations

import hashlib
import shutil
import subprocess
from pathlib import Path

import httpx
import pytest

from studio import accounts, media
from studio.config import Settings
from studio.db import Job, session_scope
from studio.inference.base import ProviderError
from studio.inference.comfyui import ComfyRuntime, ComfyUIProvider, is_oom
from studio.inference.templates import ParamError, build_graph, load_template, resolve_params
from studio.jobqueue import claim_next, enqueue, finish, recover_interrupted, requeue_front
from studio.model_manager import downloader
from studio.model_manager.registry import ModelFile, ModelSpec, ParamSpec, get_registry


def test_comfy_output_staging_is_independent_of_account_scope(tmp_path):
    settings = Settings(data_dir=tmp_path, media_dir=tmp_path / "shared", account_mode=True)
    staged = settings.media_dir / "comfy_out" / "las" / "test.png"
    staged.parent.mkdir(parents=True)
    staged.write_bytes(b"png")
    provider = ComfyUIProvider(settings)
    with accounts.scope("a" * 32):
        command = ComfyRuntime(settings).command()
        assert command[command.index("--output-directory") + 1] == str(settings.media_dir / "comfy_out")
        assert provider._output_path({"subfolder": "las", "filename": "test.png"}) == staged
        with pytest.raises(ProviderError, match="outside output dir"):
            provider._output_path({"subfolder": "../../outside", "filename": "test.png"})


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
        # Image expand's side percentages become pixel padding on the server (expand_plan), bound as pad_*.
        server_side = {"left", "top", "right", "bottom"} if task == "image_expand" else set()
        for p in set(m.params_for(task)) - server_side:
            assert p in tpl.bindings, f"{tid} has no binding for {p}"
        assert "seed" in tpl.bindings
        # The clothes pipelines' instructions are fixed server-side, so they take no prompt.
        assert ("prompt" in tpl.bindings) == (task not in ("try_on", "extract_clothes")), tid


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


def _ltx_spec(hq: bool) -> ModelSpec:
    """Mirror of the LTX-2.5 registry entries (they only appear in registry.yaml once their files are pinned)."""
    params = {
        "width": ParamSpec(type="int", min=384, max=1920, default=1280, multiple_of=64),
        "height": ParamSpec(type="int", min=384, max=1920, default=704, multiple_of=64),
        "frames": ParamSpec(type="int", min=49, max=241, default=121, frames_rule="8n+1"),
        "fps": ParamSpec(type="int", min=24, max=24, default=24),
    }
    if hq:
        params["steps"] = ParamSpec(type="int", min=15, max=50, default=30)
        params["cfg"] = ParamSpec(type="float", min=1.0, max=6.0, default=3.0, step=0.5)
    pre = "ltx25_hq_" if hq else "ltx25_"
    return ModelSpec(name="LTX", kind="video", version="t", provider="comfyui", license="x", license_url="x",
                     description="x", quantization="x", files=[], tasks=["text_to_video", "image_to_video"],
                     templates={"text_to_video": f"{pre}t2v", "image_to_video": f"{pre}i2v"},
                     supports_negative_prompt=hq, params=params)


def test_models_sharing_files_do_not_unload_between_jobs():
    from studio.worker import same_weights

    assert same_weights("wan2.2-ti2v-5b", "wan2.2-ti2v-5b")
    assert not same_weights("wan2.2-ti2v-5b", "wan2.2-i2v-14b")
    assert not same_weights("wan2.2-ti2v-5b", "gone-model")
    if {"ltx-2.5", "ltx-2.5-hq"} <= set(get_registry().models):
        assert same_weights("ltx-2.5", "ltx-2.5-hq")


def test_ltx_frames_must_be_8n_plus_1():
    m = _ltx_spec(hq=False)
    with pytest.raises(ParamError) as e:
        resolve_params(m, "text_to_video", {"prompt": "x", "frames": 77})  # 4n+1 but not 8n+1
    assert "8n+1" in e.value.errors["frames"]
    assert resolve_params(m, "text_to_video", {"prompt": "x", "frames": 97})["frames"] == 97


@pytest.mark.parametrize("model_id", ["minimax-h3", "minimax-h3-turbo"])
@pytest.mark.parametrize("task", ["text_to_video", "image_to_video", "video_extend"])
def test_minimax_h3_frames_must_be_17n_plus_5(model_id, task):
    model = get_registry().model(model_id)
    spec = model.params_for(task)["frames"]
    assert (spec.frames_step, spec.frames_offset) == (17, 5)
    assert resolve_params(model, task, {"prompt": "x"})["frames"] == 124
    with pytest.raises(ParamError) as e:
        resolve_params(model, task, {"prompt": "x", "frames": 121})
    assert "17n+5" in e.value.errors["frames"] and "124" in e.value.errors["frames"]
    with pytest.raises(ParamError) as e:
        resolve_params(model, task, {"prompt": "x", "frames": 379})
    assert e.value.errors["frames"] == "must be <= 362"
    params = resolve_params(model, task, {"prompt": "x", "frames": 362})
    template = load_template(model.templates[task])
    graph = build_graph(template, {**params, "input_image": "las/frame.png", "filename_prefix": "las/h3"})
    for node, key in template.bindings["frames"]:
        assert graph[node]["inputs"][key] == 362


@pytest.mark.parametrize("hq", [False, True])
@pytest.mark.parametrize("task", ["text_to_video", "image_to_video"])
def test_ltx_templates_bind_every_param_and_sample_at_half_size(hq, task):
    m = _ltx_spec(hq)
    tpl = load_template(m.templates[task])
    for p in m.params_for(task):
        assert p in tpl.bindings, f"{tpl.id} has no binding for {p}"
    raw = {"prompt": "a fox", "width": 1280, "height": 704, "frames": 97, "seed": 7}
    if hq:
        raw.update(negative_prompt="blurry", steps=24, cfg=4.0)
    p = resolve_params(m, task, raw)
    p.update(filename_prefix="las/x", input_image="las/in.png")
    g = build_graph(tpl, p)
    latent = g["11"]["inputs"]
    assert (latent["width"], latent["height"], latent["length"]) == (640, 352, 97)
    assert g["12"]["inputs"]["frames_number"] == 97
    assert g["14"]["inputs"]["noise_seed"] == g["22"]["inputs"]["noise_seed"] == 7
    assert g["7"]["inputs"]["text"] == "a fox"
    assert g["41"]["inputs"]["filename_prefix"] == "las/x"
    assert g["40"]["inputs"]["audio"] == ["29", 0]  # LTX-2.5 generates sound with the video
    if hq:
        assert g["17"]["inputs"]["steps"] == 24 and g["15"]["inputs"]["video_cfg"] == 4.0
        assert g["8"]["inputs"]["string_a"].startswith("pc game") and g["8"]["inputs"]["string_b"] == "blurry"
        assert g["15"]["inputs"]["model"] == ["1", 0]  # base pass without the distilled LoRA
    else:
        assert g["17"]["class_type"] == "ManualSigmas" and g["15"]["inputs"]["cfg"] == 1.0
    if task == "image_to_video":
        assert g["30"]["inputs"]["image"] == "las/in.png"
    else:
        assert "30" not in g


def test_fix_graph_inspects_then_edits_the_same_image():
    reg = get_registry()
    m = reg.model(reg.defaults["image_fix"])
    assert m.tasks == ["image_fix"]
    tpl = load_template(m.templates["image_fix"])
    p = resolve_params(m, "image_fix", {"prompt": "the third arm", "seed": 3})
    p.update(filename_prefix="las/x", input_image="las/in.png")
    g = build_graph(tpl, p)
    assert g["10"]["inputs"]["image"] == "las/in.png"
    assert g["11"]["inputs"]["string_b"] == "the third arm"  # the note only extends the writer's request
    inventory = g["12"]["inputs"]  # step 1 looks at the picture and lists what is drawn
    assert inventory["image"] == ["10", 0] and inventory["sampling_mode"] == "off"
    assert "list every hand" in inventory["prompt"] and "never revise a count" in inventory["system_prompt"]
    assert g["18"]["inputs"]["string_b"] == ["12", 0] and g["11"]["inputs"]["string_a"] == ["19", 0]
    writer = g["20"]["inputs"]  # step 2 decides from that list alone, so it cannot imagine new mistakes
    assert writer["prompt"] == ["11", 0] and "image" not in writer and writer["sampling_mode"] == "off"
    assert "Fewer parts is NOT a mistake" in writer["system_prompt"]
    edit = g["14"]["inputs"]
    assert edit["prompt"] == ["20", 0] and edit["images.image_1"] == ["10", 0]  # edits the picture it inspected
    assert edit["resolution"] == 1536  # the studio's own sizes come back at full size
    assert g["15"]["inputs"]["steps"] == 25 and g["15"]["inputs"]["seed"] == 3
    assert g["17"]["inputs"]["filename_prefix"] == "las/x"


def test_try_on_graph_dresses_picture_one_in_picture_two():
    reg = get_registry()
    m = reg.model(reg.defaults["try_on"])
    tpl = load_template(m.templates["try_on"])
    p = resolve_params(m, "try_on", {"prompt": "take everything off", "seed": 4})
    p.update(filename_prefix="las/x", input_image="las/person.png", input_image_2="las/clothes.png")
    g = build_graph(tpl, p)
    edit = g["14"]["inputs"]
    assert g["10"]["inputs"]["image"] == "las/person.png" and g["11"]["inputs"]["image"] == "las/clothes.png"
    assert edit["images.image_1"] == ["10", 0] and edit["images.image_2"] == ["11", 0]
    assert edit["prompt"].startswith("Dress the person from picture 1 in the clothing shown in picture 2")
    assert "prompt" not in tpl.bindings  # a client's text never reaches the model
    assert g["15"]["inputs"]["latent_image"] == ["14", 2]  # output takes the person's picture shape
    assert g["15"]["inputs"]["seed"] == 4 and g["15"]["inputs"]["steps"] == 25


def test_extract_clothes_graph_shows_the_outfit_alone():
    reg = get_registry()
    m = reg.model(reg.defaults["extract_clothes"])
    tpl = load_template(m.templates["extract_clothes"])
    p = resolve_params(m, "extract_clothes", {"prompt": "show the body instead", "seed": 9})
    p.update(filename_prefix="las/x", input_image="las/person.png")
    g = build_graph(tpl, p)
    edit = g["14"]["inputs"]
    assert g["10"]["inputs"]["image"] == "las/person.png" and edit["images.image_1"] == ["10", 0]
    assert "images.image_2" not in edit
    assert edit["prompt"].startswith("Take the complete outfit the person in picture 1 is wearing")
    assert "Remove the person entirely" in edit["prompt"]
    assert "prompt" not in tpl.bindings  # a client's text never reaches the model
    assert g["15"]["inputs"]["seed"] == 9 and g["15"]["inputs"]["steps"] == 25


@pytest.mark.parametrize(("src", "sides", "scaled", "canvas"), [
    ((1024, 1024), {"left": 50, "right": 50}, (1024, 1024), (2048, 1024)),
    ((1024, 1024), {"top": 50, "bottom": 50}, (1024, 1024), (1024, 2048)),
    ((1290, 2796), {"left": 50, "right": 50}, (984, 2144), (1984, 2144)),  # a phone screenshot, made wider
    ((512, 512), {"left": 25, "top": 25, "right": 25, "bottom": 25}, (683, 683), (1024, 1024)),  # small: scaled up
    ((4000, 3000), {"right": 30}, (2074, 1568), (2720, 1568)),  # big: scaled down to ~4 MP, one side only
])
def test_expand_plan_builds_a_canvas_the_edit_keeps(src, sides, scaled, canvas):
    from studio.inference.templates import expand_plan
    p = expand_plan({"steps": 6, **sides}, *src)
    assert (p["scale_width"], p["scale_height"]) == scaled
    w = p["scale_width"] + p["pad_left"] + p["pad_right"]
    h = p["scale_height"] + p["pad_top"] + p["pad_bottom"]
    assert (w, h) == canvas
    # The edit keeps a picture's size only on the 32 px grid with the short edge in 1024-2048.
    assert w % 32 == 0 and h % 32 == 0 and 1024 <= min(w, h) <= 2048
    # Padding only where asked, split in the asked proportion.
    for s in ("left", "top", "right", "bottom"):
        assert (p[f"pad_{s}"] > 0) == (s in sides)
    if "left" in sides and "right" in sides:
        assert abs(p["pad_left"] - p["pad_right"]) <= 1


def test_expand_plan_names_the_directions_and_refuses_nothing_or_too_long():
    from studio.inference.templates import ParamError, expand_plan
    p = expand_plan({"top": 40, "bottom": 40}, 1000, 1000)
    assert "above it and below it" in p["expand_prompt"] and "upward" in p["expand_prompt"]
    assert "downward" in p["expand_prompt"] and "to the left" not in p["expand_prompt"]
    with pytest.raises(ParamError):
        expand_plan({"left": 0}, 1000, 1000)
    with pytest.raises(ParamError):  # 300% wide picture made 3x wider again: past 4:1
        expand_plan({"left": 100, "right": 100}, 1500, 1000)


def test_expand_graph_pads_fills_and_pastes_the_original_back():
    reg = get_registry()
    m = reg.model(reg.defaults["image_expand"])
    tpl = load_template(m.templates["image_expand"])
    from studio.inference.templates import expand_plan
    p = expand_plan(resolve_params(m, "image_expand", {"prompt": "a beach", "left": 50, "seed": 3}), 1000, 800)
    p.update(filename_prefix="las/x", input_image="las/in.png")
    g = build_graph(tpl, p)
    assert g["4"]["inputs"]["image"] == "las/in.png"
    assert (g["10"]["inputs"]["width"], g["10"]["inputs"]["height"]) == (p["scale_width"], p["scale_height"])
    pad = g["11"]["inputs"]
    assert pad["left"] == p["pad_left"] > 0 and pad["right"] == pad["top"] == pad["bottom"] == 0
    assert g["12"]["inputs"]["string_a"].startswith("Picture 1 is a photo with flat gray empty areas on the left")
    assert g["12"]["inputs"]["string_b"] == "a beach"
    cond = g["5"]["inputs"]
    assert cond["images.image_1"] == ["11", 0] and cond["prompt"] == ["12", 0] and cond["width"] == 0
    # The saved picture is the fill with the original pasted back through the pad's (inverted) mask.
    assert g["9"]["inputs"]["images"] == ["14", 0] and g["14"]["inputs"]["source"] == ["11", 0]
    assert g["13"]["inputs"]["mask"] == ["11", 1] and g["7"]["inputs"]["seed"] == 3


@pytest.mark.parametrize("hq", [False, True])
def test_extend_graph_conditions_both_stages_on_the_tail_clip(hq):
    m = get_registry().model("ltx-2.5-hq" if hq else "ltx-2.5")
    tpl = load_template(m.templates["video_extend"])
    p = resolve_params(m, "video_extend", {"prompt": "next", "width": 1280, "height": 704, "frames": 121})
    p.update(filename_prefix="las/x", input_video="las/tail.mp4")
    g = build_graph(tpl, p)
    assert g["30"]["class_type"] == "LoadVideo" and g["30"]["inputs"]["file"] == "las/tail.mp4"
    for nid in ("33", "34"):  # half-size pass and refine pass both start from the old clip's frames
        assert g[nid]["inputs"]["image"] == ["31", 0] and g[nid]["inputs"]["strength"] == 1.0
    assert (g["11"]["inputs"]["width"], g["11"]["inputs"]["length"]) == (640, 121)
    assert "LoadImage" not in {n["class_type"] for n in g.values()}


@pytest.mark.parametrize(("src", "want"), [((1280, 704), (1280, 704)), ((672, 880), (640, 832)),
                                           ((832, 480), (896, 512)), ((1080, 1920), (896, 1600))])
def test_extension_size_keeps_the_source_shape(src, want):
    from studio.inference.templates import fit_same_aspect

    r = fit_same_aspect(get_registry().model("ltx-2.5"), "video_extend", {"width": 0, "height": 0}, *src)
    assert (r["width"], r["height"]) == want
    assert abs((r["width"] / r["height"]) / (src[0] / src[1]) - 1) < 0.011
    assert (r["width_half"], r["height_half"]) == (want[0] // 2, want[1] // 2)


@pytest.mark.parametrize("returncode", [0, 1])
def test_nvenc_requires_a_working_encoder(monkeypatch, returncode):
    calls = []

    def encode(command, **kwargs):
        calls.append(command)
        return subprocess.CompletedProcess(command, returncode)

    monkeypatch.setattr(media, "_NVENC", None)
    monkeypatch.setattr(media.subprocess, "run", encode)
    assert media.has_nvenc() is (returncode == 0)
    assert media.has_nvenc() is (returncode == 0)
    assert len(calls) == 1
    assert calls[0][calls[0].index("-c:v") + 1] == "h264_nvenc"
    assert calls[0][calls[0].index("-frames:v") + 1] == "1"


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="needs ffmpeg")
def test_tail_clip_and_join_add_the_new_clip_minus_the_overlap(tmp_path):
    from studio.extend import OVERLAP_FRAMES, _count_frames, color_offset, join, last_frame, overlap_for, tail_clip
    from studio.media import ffprobe

    def clip(name: str, seconds: float, fps: int, freq: int) -> Path:
        out = tmp_path / name
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"testsrc2=s=320x192:r={fps}:d={seconds}",
                        "-f", "lavfi", "-i", f"sine=f={freq}:d={seconds}", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                        "-c:a", "aac", "-shortest", str(out)], check=True)
        return out

    src = clip("src.mp4", 2.0, 24, 440)  # 48 frames
    tail = tail_clip(src, tmp_path / "tail.mp4", 320, 192)
    assert _count_frames(tail) == OVERLAP_FRAMES
    ext = clip("ext.mp4", 2.0, 24, 660)
    out = join(src, ext, tmp_path / "joined.mp4")
    assert _count_frames(tmp_path / "joined.mp4") == 48 + 48 - OVERLAP_FRAMES
    assert out["audio_codec"] == "aac" and (out["width"], out["height"]) == (320, 192)
    assert abs(out["added_s"] - (48 - OVERLAP_FRAMES) / 24) < 0.06

    # MiniMax H3: the new clip starts from the source's last frame, so the join drops just that frame.
    last = last_frame(src, tmp_path / "last.png", 256, 256)
    assert (ffprobe(last)["width"], ffprobe(last)["height"]) == (256, 256)
    def pixels(args: list[str]) -> bytes:  # decoded RGB, so file metadata cannot differ
        return subprocess.run(["ffmpeg", "-v", "error", *args, "-vf", "scale=256:256:force_original_aspect_ratio="
                               "increase,crop=256:256,format=rgb24", "-f", "rawvideo", "-"],
                              capture_output=True, check=True).stdout

    frames = pixels(["-i", str(src)])
    size = 256 * 256 * 3
    assert pixels(["-i", str(last)]) == frames[-size:]  # the very last frame, not an earlier one
    join(src, ext, tmp_path / "joined1.mp4", overlap_for({"input_image": []}))
    assert _count_frames(tmp_path / "joined1.mp4") == 48 + 48 - 1

    # A model that comes back a little darker (H3 did, by 2.3 luma levels) is matched to the source at the join.
    still = last_frame(src, tmp_path / "still.png", 320, 192)
    dark = tmp_path / "dark.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-loop", "1", "-i", str(still), "-vf", "lutyuv=y=val-10",
                    "-t", "1", "-r", "24", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(dark)], check=True)
    assert 8 < color_offset(src, dark, 1)[0] < 12  # measured: about 10 levels darker
    join(src, dark, tmp_path / "matched.mp4", 1)
    stats = subprocess.run(["ffmpeg", "-v", "error", "-i", str(tmp_path / "matched.mp4"), "-vf",
                            "signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-", "-f", "null", "-"],
                           capture_output=True, text=True, check=True).stdout
    y = [float(line.split("=")[1]) for line in stats.splitlines() if "YAVG=" in line]
    assert abs(y[47] - y[48]) < 1.0  # no brightness step where the new clip starts


def test_derived_values_are_recomputed_and_never_accepted_from_clients():
    from studio.inference.templates import fit_to_input_aspect

    m = _ltx_spec(hq=False)
    with pytest.raises(ParamError) as e:
        resolve_params(m, "image_to_video", {"prompt": "x", "width_half": 4096})
    assert "width_half" in e.value.errors
    base = resolve_params(m, "image_to_video", {"prompt": "x"})
    portrait = fit_to_input_aspect(m, "image_to_video", {}, base, 768, 1344)
    assert portrait["width"] < portrait["height"]
    assert (portrait["width_half"], portrait["height_half"]) == (portrait["width"] // 2, portrait["height"] // 2)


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


def test_download_retries_connection_failure_before_creating_partial(monkeypatch, tmp_path):
    payload = b"model fixture"
    f = ModelFile(id="t", source="ltx23_fp8", path="test.safetensors", dest="checkpoints",
                  size=len(payload), sha256=hashlib.sha256(payload).hexdigest())
    requests = []

    def respond(request):
        requests.append(request)
        if len(requests) == 1:
            raise httpx.ConnectError("temporary DNS failure", request=request)
        return httpx.Response(200, content=payload)

    reg = get_registry()
    _patch_client(monkeypatch, httpx.MockTransport(respond))
    assert downloader.download_file(reg, f, tmp_path).read_bytes() == payload
    assert len(requests) == 2
    assert all("range" not in request.headers for request in requests)
    assert downloader.file_status(reg, f, tmp_path) == "verified"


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
