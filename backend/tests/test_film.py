"""Film pipeline (studio.film): the state machine is driven by finishing its jobs by hand, so no GPU is needed."""

from __future__ import annotations

import io
import json
import shutil
import subprocess

import pytest
from PIL import Image

from studio import film as films
from studio.db import Film, Job, Media, session_scope
from studio.inference.templates import build_graph, load_template, resolve_params
from studio.jobqueue import finish
from studio.model_manager.registry import get_registry


def png_bytes(color=(200, 50, 50)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), color).save(buf, "PNG")
    return buf.getvalue()


def upload(client, h, color=(200, 50, 50)) -> str:
    r = client.post("/api/v1/media/upload", files={"file": ("p.png", png_bytes(color), "image/png")}, headers=h)
    return r.json()["id"]


def fake_media(sess, kind="image") -> str:
    m = Media(kind=kind, role="output", rel_path=f"outputs/x.{'png' if kind == 'image' else 'mp4'}",
              mime="image/png" if kind == "image" else "video/mp4", bytes=1, width=1664, height=928)
    sess.add(m)
    sess.flush()
    return m.id


def tick(film_id: str) -> Film:
    with session_scope() as s:
        f = s.get(Film, film_id)
        films.advance(s, f)
        return f


def complete(job_id: str, *, text: str | None = None, kind: str | None = None) -> str | None:
    """Finish a queued job as the worker would; returns the media made, if any."""
    with session_scope() as s:
        j = s.get(Job, job_id)
        mid = fake_media(s, kind) if kind else None
        j.output_text = text
        finish(s, job_id, "completed", result_media_ids=[mid] if mid else [])
        return mid


@pytest.fixture
def director1(monkeypatch):
    """The first director (free scenes, no checks): films made before director 2 still run through it."""
    monkeypatch.setattr(films, "DIRECTOR_VERSION", 1)


STORY = """```json
{"title": "القهوة", "style": "warm 35mm, shallow depth of field",
 "scenes": [
  {"seconds": 5, "summary": "عمر يصب القهوة", "characters": ["omar"], "first_frame": "Omar sits by the window.",
   "motion": "Omar lifts the pot and pours slowly."},
  {"seconds": 40, "summary": "Layla arrives", "characters": ["Layla", "Omar"],
   "first_frame": "Layla stands at the door.", "motion": "Layla walks in and smiles."},
  {"seconds": 4, "summary": "", "characters": [], "first_frame": "", "motion": "missing frame: dropped"}
 ]}
```"""


def test_storyboard_reply_is_parsed_forgivingly():
    f = Film(idea="x", cast=[{"role": "character", "name": "Omar"}, {"role": "character", "name": "Layla"}],
             settings={})
    title, style, setting, scenes = films.parse_storyboard(STORY, f)
    assert title == "القهوة" and style.startswith("warm 35mm") and setting == ""
    assert [s["characters"] for s in scenes] == [["Omar"], ["Layla", "Omar"]]  # names as the user typed them
    assert [s["seconds"] for s in scenes] == [5, films.SCENE_MAX_S]  # clamped to what LTX-2.5 can make
    with pytest.raises(ValueError):
        films.parse_storyboard("I cannot help with that.", f)


def test_scene_length_becomes_ltx_frames():
    assert films.frames_for(5) == 121 and films.frames_for(1) == 49 and films.frames_for(30) == 241
    assert all((films.frames_for(s) - 1) % 8 == 0 for s in range(1, 12))


def test_scene_frame_graph_takes_one_to_three_pictures():
    reg = get_registry()
    m = reg.model(reg.defaults["scene_keyframe"])
    tpl = load_template(m.templates["scene_keyframe"])
    p = resolve_params(m, "scene_keyframe", {"prompt": "Picture 1 shows Omar.", "seed": 1})
    assert (p["width"], p["height"]) == (1664, 928)
    p.update(filename_prefix="las/x", input_image="las/omar.png", input_image_2="las/place.png")
    g = build_graph(tpl, p)
    edit = g["14"]["inputs"]
    assert "23" not in g and "images.image_3" not in edit  # the empty third slot is dropped
    assert edit["images.image_1"] == ["21", 0] and edit["images.image_2"] == ["22", 0]
    assert edit["resolution"] == 768  # at 1536, three pictures needed a 27.7 GB cache on a 16 GB card
    assert g["15"]["inputs"]["latent_image"] == ["13", 0] and g["13"]["inputs"]["width"] == 1664


def test_a_film_goes_from_idea_to_joined_scenes(client, auth, director1):
    h = auth()
    omar = upload(client, h)
    body = {"idea": "Omar pours coffee for Layla in an old coffee house", "seconds": 10, "scenes": 2,
            "characters": [{"name": "Omar", "media_ids": [omar]},
                           {"name": "Layla", "description": "a young woman in a beige abaya and black scarf"}],
            "place": {"description": "an old Arabic coffee house with brass pots"}}
    r = client.post("/api/v1/films", json=body, headers=h)
    assert r.status_code == 201, r.text
    fid = r.json()["id"]
    assert r.json()["status"] == "planning"

    # Cast: Omar's picture is described; Layla and the place have none, so they are drawn first.
    f = tick(fid)
    omar_c, layla_c, place_c = f.cast
    with session_scope() as s:
        d = s.get(Job, omar_c["describe_job_id"])
        assert (d.task, d.model_id, d.input_media_ids) == ("describe_image", "film-director", [omar])
        assert d.device_id is None  # film steps don't each notify the phone
        pl = s.get(Job, layla_c["portrait_job_id"])
        assert pl.task == "text_to_image" and "beige abaya" in pl.params["prompt"]
        assert (pl.params["width"], pl.params["height"]) == (1104, 1472)
        assert s.get(Job, place_c["portrait_job_id"]).params["width"] == 1664
    assert f.storyboard_job_id is None  # waits for the whole cast
    complete(omar_c["describe_job_id"], text="A bearded man in a grey T-shirt and jeans.")
    layla_ref = complete(layla_c["portrait_job_id"], kind="image")
    place_ref = complete(place_c["portrait_job_id"], kind="image")
    f = tick(fid)  # drawn pictures are used as-is (their notes are the description), so the storyboard starts
    assert f.cast[1]["ref_media_id"] == layla_ref and f.cast[1]["notes"].startswith("a young woman")
    with session_scope() as s:
        sb = s.get(Job, f.storyboard_job_id)
        assert sb.task == "storyboard"
        assert "- Omar: A bearded man in a grey T-shirt" in sb.params["prompt"]
        assert "Every scene happens here" in sb.params["prompt"]

    # An unreadable storyboard is written again (new seed), up to three times.
    complete(f.storyboard_job_id, text="Sorry, no.")
    f = tick(fid)
    assert f.status == "planning" and f.storyboard_job_id is None and f.settings["storyboard_tries"] == 1
    f = tick(fid)
    complete(f.storyboard_job_id, text=STORY)
    f = tick(fid)
    assert f.status == "review" and f.title == "القهوة" and len(f.scenes) == 2

    # Review: read and edit the scenes; nothing is drawn until the user asks.
    out = client.get(f"/api/v1/films/{fid}", headers=h).json()
    assert [(s["start_s"], s["end_s"]) for s in out["scenes"]] == [(0, 5), (5, 15)]
    sid = out["scenes"][1]["id"]
    keep = ("id", "seconds", "summary", "characters", "first_frame", "motion")
    edited = [{k: out["scenes"][0][k] for k in keep},
              {"id": sid, "seconds": 6, "summary": "Layla arrives", "characters": ["Layla"],
               "first_frame": "Layla at the door.", "motion": "She walks in and sits."}]
    r = client.patch(f"/api/v1/films/{fid}", json={"scenes": edited}, headers=h)
    assert r.status_code == 200 and r.json()["scenes"][1]["seconds"] == 6
    assert client.post(f"/api/v1/films/{fid}/videos", headers=h).status_code == 409  # frames come first
    assert client.post(f"/api/v1/films/{fid}/frames", headers=h).json()["status"] == "framing"

    # Frames: each scene from the pictures of its characters, then the place.
    f = tick(fid)
    with session_scope() as s:
        k1, k2 = (s.get(Job, sc["frame_job_id"]) for sc in f.scenes)
        assert k1.task == "scene_keyframe" and k1.input_media_ids == [omar, place_ref]
        assert k2.input_media_ids == [layla_ref, place_ref]
        assert k1.params["prompt"].startswith("Picture 1 shows Omar. Picture 2 shows the place.")
        assert "The place: an old Arabic coffee house with brass pots Keep it exactly as in picture 2" in (
            k1.params["prompt"])
        assert "in that place, seen from this shot's camera angle: Omar sits" in k1.params["prompt"]
        assert "Omar must look exactly like the person in picture 1" in k1.params["prompt"]
        assert (k1.params["width"], k1.params["height"]) == (1664, 928)  # not the reference's shape
    for sc in f.scenes:
        complete(sc["frame_job_id"], kind="image")
    tick(fid)
    f = tick(fid)
    assert f.status == "frames"
    assert client.patch(f"/api/v1/films/{fid}", json={"title": "x"}, headers=h).status_code == 409
    # A film's steps can't be deleted from the job history: the film still needs their pictures.
    r = client.delete(f"/api/v1/jobs/{f.scenes[1]['frame_job_id']}", headers=h)
    assert r.status_code == 409 and r.json()["error"]["code"] == "in_use"

    # Redo one frame, then make the videos (all frames before any video: each model loads once).
    old_seed = f.scenes[0]["seed"]
    r = client.post(f"/api/v1/films/{fid}/scenes/{f.scenes[0]['id']}/redo", json={"part": "frame"}, headers=h)
    assert r.json()["status"] == "framing" and r.json()["scenes"][1]["frame_state"] == "done"
    f = tick(fid)
    assert f.scenes[0]["seed"] != old_seed
    complete(f.scenes[0]["frame_job_id"], kind="image")
    tick(fid)
    f = tick(fid)
    assert client.post(f"/api/v1/films/{fid}/videos", headers=h).json()["status"] == "filming"
    f = tick(fid)
    with session_scope() as s:
        c1, c2 = (s.get(Job, sc["clip_job_id"]) for sc in f.scenes)
        assert (c1.task, c1.model_id) == ("image_to_video", "ltx-2.5")
        assert c1.input_media_ids == [f.scenes[0]["frame_media_id"]]
        assert c1.params["frames"] == 121 and c2.params["frames"] == 145  # 5 s and 6 s
        assert c1.params["prompt"].startswith("Omar lifts the pot") and "warm 35mm" in c1.params["prompt"]
        assert "the setting stays the same: an old Arabic coffee house" in c1.params["prompt"]
    for sc in f.scenes:
        complete(sc["clip_job_id"], kind="video")
    tick(fid)
    with session_scope() as s:
        f = s.get(Film, fid)
        assert films.advance(s, f) and f.status == "assembling"  # the worker now joins the clips
        assert [mid for mid, _ in films.clip_paths(s, f)] == [sc["clip_media_id"] for sc in f.scenes]


def test_without_a_place_the_director_chooses_one_and_it_is_drawn_once(client, auth, director1):
    h = auth()
    omar = upload(client, h)
    fid = client.post("/api/v1/films", json={"idea": "Omar waits in a cafe", "seconds": 10,
                                             "characters": [{"name": "Omar", "media_ids": [omar]}]},
                      headers=h).json()["id"]
    f = tick(fid)
    complete(f.cast[0]["describe_job_id"], text="A bearded man in a grey T-shirt.")
    f = tick(fid)
    with session_scope() as s:
        prompt = s.get(Job, f.storyboard_job_id).params["prompt"]
    assert '"setting"' in prompt and "choose ONE place" in prompt and "no cuts" in prompt and "shot size" in prompt
    story = json.loads(STORY.strip("`").removeprefix("json"))
    story["setting"] = "A narrow 1950s cafe with green tiles. Rain on the front window. Evening, warm lamps."
    complete(f.storyboard_job_id, text=json.dumps(story))
    f = tick(fid)  # the storyboard is read; the place it chose is drawn before the review
    assert f.status == "planning" and len(f.scenes) == 2
    assert f.cast[-1]["role"] == "place" and f.cast[-1]["notes"].startswith("A narrow 1950s cafe")
    place = tick(fid).cast[-1]  # the next pass queues its picture
    with session_scope() as s:
        pj = s.get(Job, place["portrait_job_id"])
        assert pj.task == "text_to_image" and "green tiles" in pj.params["prompt"] and pj.params["width"] == 1664
    place_ref = complete(place["portrait_job_id"], kind="image")
    f = tick(fid)
    assert f.status == "review" and f.cast[-1]["ref_media_id"] == place_ref and f.storyboard_job_id
    assert client.get(f"/api/v1/films/{fid}", headers=h).json()["cast"][-1]["role"] == "place"

    # Every frame is built on that one picture of the place.
    client.post(f"/api/v1/films/{fid}/frames", headers=h)
    f = tick(fid)
    with session_scope() as s:
        k1, k2 = (s.get(Job, sc["frame_job_id"]) for sc in f.scenes)
        assert k1.input_media_ids == [omar, place_ref] and k2.input_media_ids == [omar, place_ref]
        assert "green tiles" in k2.params["prompt"] and k2.task == "scene_keyframe"

    # A new storyboard chooses its place again; the user's own cast stays.
    with session_scope() as s:
        f = s.get(Film, fid)
        f.status = "review"
        films.rewrite(s, f)
        assert [c["role"] for c in f.cast] == ["character"] and f.scenes == []


def test_place_notes_are_cut_at_a_sentence_for_short_prompts():
    long = "A wide hall with stone arches. " * 30
    line = films._place_line({"notes": long}, 240)
    assert len(line) <= 240 and line.endswith("arches.")


def test_failed_step_stops_the_film_and_retry_runs_only_that_step(client, auth, director1):
    h = auth()
    fid = client.post("/api/v1/films", json={"idea": "a cat naps in the sun", "seconds": 6,
                                             "characters": [{"name": "Cat", "media_ids": [upload(client, h)]}]},
                      headers=h).json()["id"]
    f = tick(fid)
    jid = f.cast[0]["describe_job_id"]
    with session_scope() as s:
        finish(s, jid, "failed", error_code="out_of_memory", error_message="GPU ran out of memory")
    f = tick(fid)
    assert f.status == "failed" and "GPU ran out of memory" in f.error
    r = client.post(f"/api/v1/films/{fid}/retry", headers=h)
    assert r.json()["status"] == "planning"
    f = tick(fid)
    assert f.cast[0]["describe_job_id"] not in (None, jid)
    assert client.post(f"/api/v1/films/{fid}/cancel", headers=h).json()["status"] == "cancelled"
    with session_scope() as s:
        assert s.get(Job, f.cast[0]["describe_job_id"]).status == "cancelled"


def test_film_input_is_checked(client, auth):
    h = auth()
    bad = [
        {"idea": "x" * 4000},
        {"idea": "two Omars",
         "characters": [{"name": "Omar", "description": "a"}, {"name": "omar", "description": "b"}]},
        {"idea": "nobody to draw", "characters": [{"name": "Ghost"}]},
        {"idea": "a missing picture", "characters": [{"name": "Omar", "media_ids": ["0" * 32]}]},
        {"idea": "too long", "seconds": 600},
    ]
    for body in bad:
        assert client.post("/api/v1/films", json=body, headers=h).status_code == 422, body
    # Film steps are internal: a client cannot queue them as jobs.
    r = client.post("/api/v1/jobs", json={"task": "storyboard", "params": {"prompt": "x"}}, headers=h)
    assert r.status_code == 422


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="needs ffmpeg")
def test_assemble_joins_scenes_in_order_with_sound(tmp_path):
    clips = []
    for i, (secs, sound) in enumerate([(1.0, True), (1.5, False), (1.0, True)]):
        p = tmp_path / f"c{i}.mp4"
        args = ["-f", "lavfi", "-i", f"testsrc2=s=320x176:r=24:d={secs}"]
        if sound:
            args += ["-f", "lavfi", "-i", f"sine=f=440:d={secs}", "-shortest"]
        subprocess.run(["ffmpeg", "-v", "error", "-y", *args, "-pix_fmt", "yuv420p", str(p)], check=True)
        clips.append(p)
    info = films.assemble(clips, tmp_path / "film.mp4")
    assert (info["width"], info["height"]) == (320, 176) and info["audio_codec"] == "aac"
    assert abs(info["duration_s"] - 3.5) < 0.2


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="needs ffmpeg")
def test_finished_film_lands_in_the_gallery(tmp_path):
    p = tmp_path / "film.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x176:r=24:d=1",
                    "-pix_fmt", "yuv420p", str(p)], check=True)
    with session_scope() as s:
        f = Film(idea="idea", title="My film", status="assembling", cast=[],
                 scenes=[films.new_scene(seconds=1, summary="", characters=[], first_frame="a", motion="b")],
                 settings={"quality": "fast"})
        s.add(f)
        s.flush()
        m = films.finish_assembly(s, f, p, ["clip1"])
        assert f.status == "completed" and f.final_media_id == m.id
        assert m.kind == "video" and m.title == "My film" and m.meta["film_id"] == f.id
        assert json.loads(json.dumps(films.film_dict(s, f)))["final_media_id"] == m.id
