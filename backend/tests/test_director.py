"""Director 2 (studio.director, studio.shotcheck and the shot path in studio.film): plans, carried state, prompts,
checks, and a film driven through helper pictures, frame checks, clip checks and a continuous shot without a GPU."""

from __future__ import annotations

import io
import json
import random
import shutil
import subprocess
from pathlib import Path

import pytest
from PIL import Image, ImageDraw

from studio import director, shotcheck
from studio import film as films
from studio.db import Film, Job, Media, session_scope
from studio.jobqueue import finish
from studio.media import save_upload

PLAN = {
    "title": "الرسالة", "style": "70s 35 mm, green lamp light",
    "world": {"layout": "desk in the middle, window behind it, door opposite", "light": "one green desk lamp",
              "axis": {"left": "mara", "right": "Leo"},
              "start": {"Mara": {"where": "behind the desk", "facing": "the door", "holding": "nothing",
                                 "emotion": "tired"},
                        "Leo": {"where": "in the doorway", "facing": "Mara", "holding": "a sealed envelope",
                                "emotion": "nervous"}}},
    "shots": [
        {"seconds": 5, "summary": "ليو يدخل", "purpose": "where we are", "type": "Establishing", "angle": "high",
         "move": "static", "view": "main", "transition": "continuous", "characters": ["Mara", "Leo", "Nobody"],
         "action": "Leo steps in from the doorway and stops at the desk.",
         "end": {"Leo": {"where": "at the desk"}}},
        {"seconds": 5, "summary": "he hands it over", "type": "over_shoulder", "view": "opposite",
         "characters": ["Mara", "Leo"], "action": "Leo holds out the envelope and Mara takes it.",
         "end": {"Mara": {"holding": "the envelope"}}},
        {"seconds": 4, "summary": "she reads", "type": "close_up", "move": "push_in", "characters": ["Mara"],
         "start": {"Mara": {"holding": "a letter"}}, "action": "Mara reads; her face hardens.",
         "end": {"Mara": {"emotion": "cold anger"}}},
        {"seconds": 4, "summary": "she burns it", "type": "wide", "transition": "continuous",
         "characters": ["Mara"], "action": "Mara holds the letter to her lighter's flame.", "sound": "a flick"},
    ],
}


def pattern(seed: int, size=(320, 180)) -> bytes:
    """A picture with its own composition (plain colours all have the same difference hash)."""
    rnd = random.Random(seed)  # noqa: S311 - test pictures, not secrets
    im = Image.new("RGB", size, (rnd.randrange(256), rnd.randrange(256), rnd.randrange(256)))
    d = ImageDraw.Draw(im)
    for _ in range(12):
        x, y = rnd.randrange(size[0]), rnd.randrange(size[1])
        d.rectangle([x, y, x + rnd.randrange(20, 140), y + rnd.randrange(20, 100)],
                    fill=(rnd.randrange(256), rnd.randrange(256), rnd.randrange(256)))
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


# ---- the plan ----------------------------------------------------------------------------------------------------
def test_plan_is_parsed_into_checked_shots():
    plan = director.parse("```json\n" + json.dumps(PLAN, ensure_ascii=False) + "\n```", ["Mara", "Leo"], 4)
    s1, s2, s3, s4 = plan["shots"]
    assert plan["world"]["axis"] == {"left": "Mara", "right": "Leo"}  # names as the user typed them
    assert (s1["type"], s1["angle"], s1["lens_mm"]) == ("establishing", "high", 24)
    assert s1["transition"] == "cut"  # the first shot can't continue anything
    assert s1["characters"] == ["Mara", "Leo"]  # unknown names dropped
    assert (s2["view"], s2["move"], s2["transition"]) == ("opposite", "static", "cut")
    assert (s4["type"], s4["lens_mm"]) == ("close_up", 85)  # continuous: the set-up of the shot before
    assert director.review(plan["shots"]) == []
    with pytest.raises(ValueError):
        director.parse("I can't do that.", ["Mara"], 4)


def test_the_rules_live_in_the_template_and_each_request_fits():
    from studio.inference.templates import MAX_PROMPT_CHARS, load_template

    system = load_template("vl_shotplan").graph["2"]["inputs"]["system_prompt"]
    assert director.RULES in system
    assert "One fixed rule you never break: no sexual or nude content involving anyone under 18" in system
    assert director.MAX_CHARS == MAX_PROMPT_CHARS
    notes = " ".join(["word"] * 120)  # continuity notes ask for at most 90 words
    flat = [{"type": "medium", "angle": "eye_level", "view": "main", "move": "push_in", "transition": "cut",
             "characters": ["A", "B"]}] * 12
    idea = "y" * 3000  # the longest idea a film accepts
    req = director.brief(idea=idea, title="t" * 200, seconds=60, count=12, chars=[("Mara", notes), ("Leo", notes)],
                         place=notes, scene_min=1, scene_max=10, problems=director.review(flat))
    assert len(req) <= MAX_PROMPT_CHARS and f"Idea: {idea}\n" in req  # the idea is never cut
    assert "- Leo: word word" in req and "…" in req and "Your previous plan had these problems" in req
    short = director.brief(idea="a", title="", seconds=10, count=2, chars=[("Mara", "tall")], place="a room",
                           scene_min=1, scene_max=10)
    assert short.endswith("- Mara: tall\nPlace (every shot happens here, at the same time of day): a room")


def test_review_names_what_a_flat_plan_gets_wrong():
    flat = [{"type": "medium", "angle": "eye_level", "view": "main", "move": "push_in", "transition": "cut",
             "characters": ["A", "B"]} for _ in range(4)]
    problems = director.review(flat)
    assert any("establishing" in p for p in problems)
    assert any("repeats the set-up of shot 2" in p for p in problems)
    assert any("three different shot sizes" in p for p in problems)
    assert any("push-ins" in p for p in problems)
    assert any("reverse angle" in p for p in problems)


def test_state_is_carried_and_objects_stay_in_hand():
    plan = director.parse(json.dumps(PLAN), ["Mara", "Leo"], 4)
    notes = director.carry(plan["world"], plan["shots"])
    s1, s2, s3, s4 = plan["shots"]
    assert s1["start"]["Leo"]["holding"] == "a sealed envelope" and s1["end"]["Leo"]["where"] == "at the desk"
    assert s2["start"]["Leo"]["where"] == "at the desk"  # starts where shot 1 ended
    assert s2["end"]["Mara"]["holding"] == "the envelope" and s2["end"]["Leo"]["holding"] == "nothing"  # handed on
    assert s3["start"]["Mara"]["holding"] == "a letter"  # the plan's own words win; the jump is noted
    assert notes == ["shot 3: Mara ended the shot before holding the envelope; this shot starts with a letter"]
    assert s4["start"]["Mara"]["holding"] == "a letter"  # not said in shot 4: carried over
    assert director._same_thing("a sealed envelope in his right hand", "the envelope, torn open")
    assert not director._same_thing("lighter in her right hand", "the letter in her left hand")
    assert s4["start"]["Mara"]["emotion"] == "cold anger"


def test_prompts_are_written_from_the_shot():
    plan = director.parse(json.dumps(PLAN), ["Mara", "Leo"], 4)
    director.carry(plan["world"], plan["shots"])
    s1, s2, s3, _ = plan["shots"]
    f1 = director.first_frame(s1, plan["world"])
    assert f1.startswith("Establishing wide shot, 24 mm lens, from a high angle, looking down: the whole room is "
                         "visible")
    assert "Mara on the left of the frame; Leo on the right of the frame" in f1
    assert "Leo: in the doorway, facing Mara, holding a sealed envelope" in f1 and "one green desk lamp" in f1
    assert "Seen over Leo's shoulder" in director.first_frame(s2, plan["world"])
    assert "Mara is framed a little to the left, looking toward frame right" in director.first_frame(s3, plan["world"])
    m2 = director.motion(s2, plan["world"])
    assert m2.startswith("The camera holds perfectly still. Leo holds out the envelope")
    assert "Mara ends holding the envelope; Leo ends empty-handed" in m2 and director.CALM_MOTION in m2
    assert director.label(s3) == "Close-up · eye level · 85 mm · push in · cut"


def test_check_replies_are_read_and_judged():
    s = director.scores('Sure: {"identity": {"Mara": 4.6, "Leo": "2"}, "place": 9, "framing": 3, '
                        '"problems": "Leo has a beard"} done')
    assert s == {"identity": {"Mara": 5, "Leo": 2}, "place": 5, "framing": 3, "problems": "Leo has a beard"}
    assert not director.frame_ok(s)  # Leo is not recognisably Leo
    assert director.frame_ok({}) and director.scores("no json") == {}  # an unreadable check passes
    assert not director.frame_ok(director.scores('{"identity": 1, "place": 5}'))  # one number for one person
    good = {"action_done": 4, "same_people": 5, "repetitive": False}
    assert director.clip_ok(good, 2.0)
    assert not director.clip_ok(good, director.STILL_CLIP / 2)  # a still picture, not a shot
    assert director.clip_ok({**good, "repetitive": True}, 2.0)  # seen with action_done 5 and "problems: none"
    assert not director.clip_ok({**good, "repetitive": True, "action_done": 3}, 2.0)
    assert director.clip_ok(good, 0.46, "wide") and not director.clip_ok(good, 0.46, "medium")
    assert not director.clip_ok({**good, "action_done": 2}, 2.0)


# ---- measurable checks -------------------------------------------------------------------------------------------
def test_sheet_and_difference_hash(tmp_path: Path):
    a, b, c = (tmp_path / f"{n}.png" for n in "abc")
    a.write_bytes(pattern(1))
    b.write_bytes(pattern(2))
    Image.open(io.BytesIO(pattern(1))).resize((640, 360)).save(c)  # the same picture, larger
    assert shotcheck.similar(a, c) and not shotcheck.similar(a, b)
    out = shotcheck.sheet([a, b], tmp_path / "s.png", height=100, gap=10)
    with Image.open(out) as im:
        assert im.size == (round(320 * 100 / 180) * 2 + 10, 100)


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="needs ffmpeg")
def test_motion_energy_tells_a_moving_clip_from_a_still_one(tmp_path: Path):
    still, moving = tmp_path / "still.mp4", tmp_path / "moving.mp4"
    for src, dest in (("color=c=gray:s=320x180:d=1", still), ("testsrc2=s=320x180:d=1", moving)):
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", src, "-pix_fmt", "yuv420p", str(dest)],
                       check=True)
    assert shotcheck.motion_energy(still) < director.STILL_CLIP < shotcheck.motion_energy(moving)
    grid = shotcheck.grid(moving, tmp_path / "g.png", width=160)
    with Image.open(grid) as im:
        assert im.size == (320, 180)


# ---- a film through director 2 -----------------------------------------------------------------------------------
def upload(client, h, seed: int) -> str:
    r = client.post("/api/v1/media/upload", files={"file": ("p.png", pattern(seed), "image/png")}, headers=h)
    return r.json()["id"]


def tick(film_id: str) -> Film:
    with session_scope() as s:
        f = s.get(Film, film_id)
        films.advance(s, f)
        return f


def done(job_id: str, *, text: str | None = None, seed: int | None = None, video: bool = False) -> str | None:
    """Finish a queued job as the worker would, with a real picture (seed) or a stand-in video."""
    with session_scope() as s:
        mid = None
        if seed is not None:
            m = save_upload(s, pattern(seed), "out.png")
            m.role = "output"
            mid = m.id
        elif video:
            m = Media(kind="video", role="output", rel_path="outputs/clip.mp4", mime="video/mp4", bytes=1,
                      width=1280, height=720)
            s.add(m)
            s.flush()
            mid = m.id
        s.get(Job, job_id).output_text = text
        finish(s, job_id, "completed", result_media_ids=[mid] if mid else [])
        return mid


def job(job_id: str) -> Job:
    with session_scope() as s:
        j = s.get(Job, job_id)
        s.expunge(j)
        return j


GOOD_FRAME = json.dumps({"identity": {"Mara": 4, "Leo": 4}, "place": 4, "framing": 4, "state": 4,
                         "problems": "none"})
BAD_FRAME = json.dumps({"identity": {"Mara": 1}, "place": 4, "framing": 4, "state": 4,
                        "problems": "a different woman"})
GOOD_CLIP = json.dumps({"action_done": 4, "same_people": 5, "repetitive": False, "camera": 4, "plausible": 4})
IDLE_CLIP = json.dumps({"action_done": 2, "same_people": 5, "repetitive": True, "problems": "she only sways"})


def test_a_film_is_shot_with_helpers_checks_and_a_continuous_shot(client, auth, monkeypatch):
    def fake_grid(video, dest, width=640):
        dest.write_bytes(pattern(99))
        return dest

    def fake_last_frame(src, dest, w, h):
        dest.write_bytes(pattern(77))
        return dest

    monkeypatch.setattr(shotcheck, "grid", fake_grid)
    monkeypatch.setattr(shotcheck, "motion_energy", lambda video: 2.5)
    monkeypatch.setattr("studio.extend.last_frame", fake_last_frame)
    h = auth()
    mara, leo, office = upload(client, h, 1), upload(client, h, 2), upload(client, h, 3)
    r = client.post("/api/v1/films", headers=h, json={
        "idea": "Leo brings Mara a letter; she burns it", "seconds": 18, "scenes": 4,
        "characters": [{"name": "Mara", "media_ids": [mara]}, {"name": "Leo", "media_ids": [leo]}],
        "place": {"description": "a 1970s detective's office", "media_ids": [office]}})
    assert r.status_code == 201, r.text
    fid = r.json()["id"]

    # Planning: notes on the three pictures, then the shot plan.
    f = tick(fid)
    for c in f.cast:
        done(c["describe_job_id"], text=f"Notes on {c['name']}.")
    f = tick(fid)
    plan_job = job(f.storyboard_job_id)
    assert plan_job.task == "shot_plan" and plan_job.template == "vl_shotplan"
    assert "Make exactly 4 shots" in plan_job.params["prompt"]
    flat = {**PLAN, "shots": [{**s, "type": "medium", "view": "main", "transition": "cut"} for s in PLAN["shots"]]}
    done(f.storyboard_job_id, text=json.dumps(flat))
    f = tick(fid)  # a flat plan is sent back once, with its problems spelled out
    assert f.status == "planning" and f.storyboard_job_id is None and f.settings["plan_problems"]
    f = tick(fid)
    assert "Your previous plan had these problems; fix them: the first shot" in job(f.storyboard_job_id).params[
        "prompt"]
    done(f.storyboard_job_id, text=json.dumps(PLAN))
    f = tick(fid)
    assert f.status == "review" and f.title == "الرسالة"
    out = client.get(f"/api/v1/films/{fid}", headers=h).json()
    assert out["director"] == 2 and "this shot starts with a letter" in out["plan_notes"][0]
    assert [s["transition"] for s in out["scenes"]] == ["cut", "cut", "cut", "continuous"]
    assert out["scenes"][2]["shot"] == "Close-up · eye level · 85 mm · push in · cut"
    assert out["scenes"][0]["first_frame"].startswith("Establishing wide shot, 24 mm lens")
    assert client.post(f"/api/v1/films/{fid}/frames", headers=h).json()["status"] == "framing"

    # Framing: first the helper pictures (the office from the other side, Mara's close-up), nothing else.
    f = tick(fid)
    place, mara_c = f.cast[2], f.cast[0]
    assert [sc.get("frame_job_id") for sc in f.scenes] == [None] * 4
    plate, face = job(place["opposite_job_id"]), job(mara_c["face_job_id"])
    assert plate.input_media_ids == [office] and "opposite direction" in plate.params["prompt"]
    assert face.input_media_ids == [mara] and (face.params["width"], face.params["height"]) == (1024, 1024)
    assert "face_job_id" not in f.cast[1]  # Leo has no single close-up
    plate_id, face_id = done(plate.id, seed=10), done(face.id, seed=11)
    f = tick(fid)
    with session_scope() as s:
        assert s.get(Media, plate_id).role == "work" and s.get(Media, face_id).role == "work"  # not in the gallery
    k1, k2, k3 = (job(f.scenes[i]["frame_job_id"]) for i in range(3))
    assert f.scenes[3].get("frame_job_id") is None and f.scenes[3]["frame_from"] == "previous"
    assert k1.input_media_ids == [mara, leo, office]
    assert k2.input_media_ids == [mara, leo, plate_id]  # the reverse angle sees the other side of the room
    assert k3.input_media_ids == [face_id, mara, office]
    assert k3.params["prompt"].startswith("Picture 1 shows Mara's face. Picture 2 shows Mara. Picture 3 shows the "
                                          "place.")
    assert "Mara must look exactly like the person in picture 1 and 2" in k3.params["prompt"]
    assert "Seen over Leo's shoulder" in k2.params["prompt"]

    # Frame checks: shot 2 repeats shot 1's composition, shot 3 has the wrong face: both are drawn again.
    done(k1.id, seed=20)
    done(k2.id, seed=20)
    done(k3.id, seed=21)
    f = tick(fid)
    checks = [job(f.scenes[i]["frame_check_job_id"]) for i in range(3)]
    assert all(c.task == "shot_check" and c.model_id == "film-director" for c in checks)
    with session_scope() as s:
        sheet = s.get(Media, checks[2].input_media_ids[0])
        assert sheet.role == "work" and sheet.width > sheet.height * 2  # face, Mara, place and the frame
    assert '"Mara": 1-5' in checks[2].params["prompt"]
    for c, text in zip(checks, (GOOD_FRAME, GOOD_FRAME, BAD_FRAME), strict=True):
        done(c.id, text=text)
    seeds = [sc["seed"] for sc in f.scenes]
    f = tick(fid)
    assert f.scenes[0]["frame_qc"]["ok"] and f.scenes[0]["frame_media_id"]
    assert f.scenes[1]["frame_media_id"] is None and f.scenes[1]["frame_attempts"][0]["same_as_previous"]
    assert f.scenes[2]["frame_media_id"] is None and f.scenes[2]["seed"] != seeds[2]
    f = tick(fid)
    done(f.scenes[1]["frame_job_id"], seed=30)
    done(f.scenes[2]["frame_job_id"], seed=31)
    f = tick(fid)
    done(f.scenes[1]["frame_check_job_id"], text=GOOD_FRAME)
    done(f.scenes[2]["frame_check_job_id"], text=BAD_FRAME)  # second try: kept, marked, left to the user
    tick(fid)
    f = tick(fid)
    assert f.status == "frames"
    out = client.get(f"/api/v1/films/{fid}", headers=h).json()
    fc = out["scenes"][2]["frame_check"]
    assert (fc["ok"], fc["tries"], fc["scores"]["identity: Mara"], fc["note"]) == (False, 2, 1, "a different woman")
    assert out["scenes"][3]["frame_from"] == "previous" and out["scenes"][3]["frame_check"] is None

    # Filming: shots 1-3 from their frames; shot 4 waits for shot 3's accepted clip.
    assert client.post(f"/api/v1/films/{fid}/videos", headers=h).json()["status"] == "filming"
    f = tick(fid)
    assert f.scenes[3].get("clip_job_id") is None
    c3 = job(f.scenes[2]["clip_job_id"])
    assert c3.task == "image_to_video" and "Mara reads; her face hardens." in c3.params["prompt"]
    for i in range(3):
        done(f.scenes[i]["clip_job_id"], video=True)
    f = tick(fid)
    for i, text in enumerate((GOOD_CLIP, IDLE_CLIP, GOOD_CLIP)):
        assert f.scenes[i]["clip_motion"] == 2.5
        done(f.scenes[i]["clip_check_job_id"], text=text)
    f = tick(fid)
    assert f.scenes[1]["clip_media_id"] is None and f.scenes[1]["clip_tries"] == 1  # idle: filmed again
    assert f.scenes[2]["clip_qc"]["ok"]
    f = tick(fid)  # shot 4 starts from the last frame of shot 3's clip
    with session_scope() as s:
        assert s.get(Media, f.scenes[3]["frame_media_id"]).role == "work"
    assert job(f.scenes[3]["clip_job_id"]).input_media_ids == [f.scenes[3]["frame_media_id"]]
    done(f.scenes[1]["clip_job_id"], video=True)
    done(f.scenes[3]["clip_job_id"], video=True)
    f = tick(fid)
    done(f.scenes[1]["clip_check_job_id"], text=GOOD_CLIP)
    done(f.scenes[3]["clip_check_job_id"], text=GOOD_CLIP)
    tick(fid)
    f = tick(fid)
    assert f.status == "assembling"
    ids = films.job_ids(f)
    assert place["opposite_job_id"] in ids and f.scenes[1]["clip_check_job_id"] in ids

    # Redoing shot 3's video also redoes shot 4, which continues from it.
    with session_scope() as s:
        f = s.get(Film, fid)
        f.status = "completed"
        films.redo(s, f, f.scenes[2]["id"], "video")
        assert f.scenes[3]["frame_media_id"] is None and f.scenes[3]["clip_media_id"] is None
        assert f.scenes[0]["clip_media_id"]
