"""Personas (studio.persona, studio.likeness): the maths of the face and body checks, the safety rules, and the
whole state machine, driven by finishing its jobs by hand (no GPU; the face model is replaced by fixed prints)."""

from __future__ import annotations

import io
import json
import math
from pathlib import Path

import pytest
from PIL import Image

from studio import likeness
from studio import persona as personas
from studio.db import Job, Media, Persona, new_id, session_scope
from studio.jobqueue import QueueError, finish, retry
from studio.media import media_root

FACE = {"faces": 1, "left_eye": [400, 400], "right_eye": [600, 400], "nose": [500, 500], "mouth_left": [420, 600],
        "mouth_right": [580, 600], "apparent_age": 28, "nude": False, "suggestive": False}
BODY = {"head_top": [500, 100], "chin": [500, 220], "shoulder_left": [400, 260], "shoulder_right": [600, 260],
        "hip_left": [430, 520], "hip_right": [570, 520], "knee_left": [435, 710], "knee_right": [565, 710],
        "ankle_left": [440, 900], "ankle_right": [560, 900]}
CARD = {"face": "oval face, green eyes", "hair": "long auburn waves", "body": "tall, slim, long legs", "age": 28}
ME = [1.0] + [0.0] * 511
SOMEONE_ELSE = [0.0, 1.0] + [0.0] * 510


def png_bytes(color=(200, 50, 50), size=(256, 256)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, "PNG")
    return buf.getvalue()


def upload(client, h, color=(200, 50, 50)) -> str:
    r = client.post("/api/v1/media/upload", files={"file": ("p.png", png_bytes(color), "image/png")}, headers=h)
    return r.json()["id"]


def real_media(sess, size=(256, 384)) -> str:
    """A finished job's picture, with a real file (the checks open it)."""
    mid = new_id()
    rel = f"outputs/{mid}.png"
    path = media_root() / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", size, (120, 110, 100)).save(path)
    sess.add(Media(id=mid, kind="image", role="output", rel_path=rel, mime="image/png", bytes=path.stat().st_size,
                   width=size[0], height=size[1]))
    sess.flush()
    return mid


def complete(job_id: str, *, text: str | dict | None = None, image: bool = False) -> str | None:
    """Finish a queued job as the worker would (persona outputs start hidden, as the worker saves them)."""
    with session_scope() as s:
        j = s.get(Job, job_id)
        assert j.kind == "persona" and j.device_id is None
        mid = real_media(s) if image else None
        if mid:
            s.get(Media, mid).role = "work"
            s.get(Media, mid).job_id = job_id
        j.output_text = json.dumps(text) if isinstance(text, dict) else text
        finish(s, job_id, "completed", result_media_ids=[mid] if mid else [])
        return mid


def tick(pid: str) -> dict:
    with session_scope() as s:
        p = s.get(Persona, pid)
        personas.advance(s, p)
        return {"status": p.status, "mode": p.mode, "error": p.error, "identity": dict(p.identity),
                "shots": [dict(x) for x in p.shots]}


def job(jid: str) -> dict:
    with session_scope() as s:
        j = s.get(Job, jid)
        return {"task": j.task, "model": j.model_id, "params": dict(j.params), "inputs": list(j.input_media_ids),
                "status": j.status}


@pytest.fixture
def prints(monkeypatch):
    """The face model, replaced: every face is ME unless a test says otherwise."""
    state = {"next": ME}
    monkeypatch.setattr(likeness, "face_model_ready", lambda: True)
    monkeypatch.setattr(likeness, "embed", lambda crops: [list(state["next"]) for _ in crops])
    return state


# ---- likeness maths ----------------------------------------------------------------------------------------------
def test_parse_json_finds_the_object_in_a_chatty_answer():
    assert likeness.parse_json('Sure!\n```json\n{"a": {"b": 1}, "c": [1, 2]}\n```\nDone.') == {"a": {"b": 1},
                                                                                             "c": [1, 2]}
    assert likeness.parse_json("no json {here") == {}
    assert likeness.parse_json('{bad} then {"ok": true}') == {"ok": True}


def test_face_points_must_be_face_shaped():
    pts = likeness.face_points(FACE, 1000, 2000)
    assert pts is not None and pts[0] == (400.0, 800.0)
    swapped = {**FACE, "left_eye": FACE["right_eye"], "right_eye": FACE["left_eye"]}
    assert likeness.face_points(swapped, 1000, 1000) is None
    upside_down = {**FACE, "nose": [500, 700]}
    assert likeness.face_points(upside_down, 1000, 1000) is None
    assert likeness.face_points({**FACE, "nose": None}, 1000, 1000) is None
    assert likeness.face_points({**FACE, "nose": {"x": 500, "y": 500}}, 1000, 1000) is not None


def test_similarity_transform_recovers_rotation_scale_and_shift():
    src = [(10.0, 20.0), (50.0, 25.0), (30.0, 60.0), (15.0, 80.0)]
    ang, k, tx, ty = math.radians(20), 1.7, 5.0, -3.0
    dst = [(k * (math.cos(ang) * x - math.sin(ang) * y) + tx, k * (math.sin(ang) * x + math.cos(ang) * y) + ty)
           for x, y in src]
    a, b, ox, oy = likeness.similarity_transform(src, dst)
    assert a == pytest.approx(k * math.cos(ang)) and b == pytest.approx(k * math.sin(ang))
    assert (ox, oy) == (pytest.approx(tx), pytest.approx(ty))


def test_align_face_puts_the_eyes_on_the_template(tmp_path: Path):
    im = Image.new("RGB", (400, 400), (0, 0, 0))
    for x, y in ((150, 160), (250, 160)):  # two white eyes
        for dx in range(-3, 4):
            for dy in range(-3, 4):
                im.putpixel((x + dx, y + dy), (255, 255, 255))
    im.save(tmp_path / "f.png")
    pts = likeness.face_points({"left_eye": [375, 400], "right_eye": [625, 400], "nose": [500, 500],
                                "mouth_left": [400, 625], "mouth_right": [600, 625]}, 400, 400)
    out = likeness.align_face(tmp_path / "f.png", pts, tmp_path / "crop.png")
    a, b, tx, ty = likeness.similarity_transform(pts, likeness.ARCFACE)
    with Image.open(out) as crop:
        assert crop.size == (112, 112)
        for (x, y), (u, v) in zip(pts[:2], likeness.ARCFACE[:2], strict=True):
            # The eye lands where the fitted transform says, and that is near the template (this face isn't
            # template-shaped, so the 5-point fit can't put every point exactly on it).
            fx, fy = a * x - b * y + tx, b * x + a * y + ty
            assert math.dist((fx, fy), (u, v)) < 4
            assert max(crop.getpixel((int(fx), int(fy)))) > 128


def test_cosine_and_mean_print():
    assert likeness.cosine(ME, ME) == pytest.approx(1.0)
    assert likeness.cosine(ME, SOMEONE_ELSE) == pytest.approx(0.0)
    m = likeness.mean_print([ME, SOMEONE_ELSE])
    assert math.hypot(*m[:2]) == pytest.approx(1.0, abs=1e-5) and m[0] == pytest.approx(m[1])


def test_body_ratios_and_compare():
    r = likeness.body_ratios(BODY, 1000, 1000)
    assert set(r) == {"shoulder_hip", "heads_tall", "leg_share", "torso_leg"}
    assert r["heads_tall"] == pytest.approx(800 / 120, rel=1e-3)
    assert r["shoulder_hip"] == pytest.approx(200 / 140, rel=1e-3)
    same = likeness.compare_body(r, r)
    assert same["ok"] is True and all(v == 0 for v in same["drift"].values())
    # A different build: much wider shoulders and shorter legs.
    other = likeness.body_ratios({**BODY, "shoulder_left": [330, 260], "shoulder_right": [670, 260],
                                  "ankle_left": [440, 700], "ankle_right": [560, 700],
                                  "knee_left": [435, 610], "knee_right": [565, 610]}, 1000, 1000)
    assert likeness.compare_body(r, other)["ok"] is False
    # One slip among four is forgiven; nothing visible (a close-up) is "not checked".
    one = dict(r, shoulder_hip=r["shoulder_hip"] * 1.5)
    assert likeness.compare_body(r, one)["ok"] is True
    assert likeness.compare_body(r, {})["ok"] is None
    # A waist-up picture shows only shoulder to hip: one number, too little to judge (the vision model decides).
    waist_up = likeness.compare_body(r, {"shoulder_hip": r["shoulder_hip"] * 1.3})
    assert waist_up["ok"] is None and waist_up["drift"] == {"shoulder_hip": 0.3}
    close = likeness.body_ratios({k: BODY[k] for k in ("head_top", "chin", "shoulder_left", "shoulder_right")},
                                 1000, 1000)
    assert close == {}


# ---- safety ------------------------------------------------------------------------------------------------------
def make(client, h, **kw):
    body = {"name": "Ava", "age": 28, "description": "a woman with auburn hair and green eyes", **kw}
    return client.post("/api/v1/personas", json=body, headers=h)


def test_who_a_persona_can_be(client, auth):
    h = auth()
    assert make(client, h, age=16).json()["error"]["code"] == "adults_only"  # made-up ones are adults
    assert make(client, h, description="").json()["error"]["code"] == "description_required"
    assert make(client, h, description="a teen girl").json()["error"]["code"] == "adult_words"
    photo = upload(client, h)
    assert make(client, h, photo_media_ids=[photo]).json()["error"]["code"] == "unexpected_input"
    r = make(client, h, source="photos", photo_media_ids=[photo])
    assert r.status_code == 422 and r.json()["error"]["code"] == "consent_required"
    assert make(client, h, source="photos", consent="self", age=12,
                photo_media_ids=[photo]).json()["error"]["code"] == "consent_mismatch"
    assert make(client, h, source="photos", consent="child", age=30,
                photo_media_ids=[photo]).json()["error"]["code"] == "consent_mismatch"
    assert make(client, h, source="photos", consent="self",
                photo_media_ids=[]).json()["error"]["code"] == "photos_required"
    # The fixed safeguard, whatever the source.
    assert make(client, h, description="a naked schoolgirl").json()["error"]["code"] == "blocked"

    me = make(client, h, source="photos", consent="self", photo_media_ids=[photo]).json()
    assert (me["mode"], me["status"], me["anchor_media_id"]) == ("open", "building", photo)
    kid = make(client, h, name="Sara", age=9, description="", source="photos", consent="child",
               photo_media_ids=[photo]).json()
    assert kid["mode"] == "safe"  # a child is always Safe; nothing can change it
    r = make(client, h, name="Sara", age=9, description="in a swimsuit", source="photos", consent="child",
             photo_media_ids=[photo])
    assert r.json()["error"]["code"] == "blocked"


def test_safe_mode_blocks_revealing_requests_and_open_mode_keeps_the_safeguard():
    safe = Persona(mode="safe", identity={}, shots=[])
    assert personas.request_blocked(safe, "at the beach in a bikini") == personas.SAFE_MESSAGE
    assert personas.request_blocked(safe, "a romantic dinner") == personas.SAFE_MESSAGE
    assert personas.request_blocked(safe, "playing football in the park") is None
    open_ = Persona(mode="open", identity={}, shots=[])
    assert personas.request_blocked(open_, "lingerie photo shoot in a bedroom") is None  # adults: uncensored
    assert personas.request_blocked(open_, "nude, looking like a teen") is not None  # the safeguard still runs
    assert personas.request_blocked(open_, "BLOCKED") is not None


def test_persona_jobs_are_hidden_and_not_retryable(client, auth, prints):
    h = auth()
    pid = make(client, h).json()["id"]
    t = tick(pid)
    jid = t["identity"]["candidates"][0]["job_id"]
    complete(jid, image=True)
    with session_scope() as s:
        with pytest.raises(QueueError) as e:
            retry(s, jid, None)
        assert e.value.code == "not_retryable"
    r = client.get("/api/v1/jobs", headers=h)
    assert jid not in [j["id"] for j in r.json()["items"]]


# ---- the state machine -------------------------------------------------------------------------------------------
def build(client, h, prints) -> tuple[str, dict]:
    """A made-up persona from idea to ready."""
    pid = make(client, h, style="streetwear", voice="warm, low").json()["id"]
    t = tick(pid)
    cands = [c["job_id"] for c in t["identity"]["candidates"]]
    assert len(cands) == personas.CANDIDATES
    first = job(cands[0])
    assert (first["task"], first["model"]) == ("text_to_image", personas.PORTRAIT_MODEL)
    assert "28-year-old adult" in first["params"]["prompt"] and "Ava" not in first["params"]["prompt"]
    faces = [complete(j, image=True) for j in cands]
    t = tick(pid)
    assert t["status"] == "choose"
    r = client.post(f"/api/v1/personas/{pid}/choose", json={"media_id": faces[1]}, headers=h)
    assert r.status_code == 200 and r.json()["status"] == "building", r.text

    t = tick(pid)  # 1. the anchor is read
    look = t["identity"]["jobs"]["anchor_look"]
    assert job(look)["task"] == "persona_look" and job(look)["inputs"] == [faces[1]]
    complete(look, text=FACE)
    t = tick(pid)  # 2. the face sheet is drawn from the anchor
    assert t["identity"]["anchor"]["apparent_age"] == 28 and t["identity"]["anchor"]["print"] == ME
    draw = job(t["identity"]["jobs"]["face_draw_0"])
    assert (draw["task"], draw["model"], draw["inputs"]) == ("persona_shot", personas.MAKER, [faces[1]])
    face_sheet = complete(t["identity"]["jobs"]["face_draw_0"], image=True)
    t = tick(pid)
    complete(t["identity"]["jobs"]["face_look_0"], text=FACE)
    t = tick(pid)  # checked: same print as the anchor, so the body sheet is next
    assert t["identity"]["face_media_id"] == face_sheet and t["identity"]["face_match"] == 1.0
    body_sheet = complete(t["identity"]["jobs"]["body_draw_0"], image=True)
    t = tick(pid)
    complete(t["identity"]["jobs"]["body_look_0"], text=FACE)
    t = tick(pid)  # 3. body points
    assert t["identity"]["body_media_id"] == body_sheet
    complete(t["identity"]["jobs"]["body_points"], text=BODY)
    t = tick(pid)  # 4. the identity card, from both sheets side by side
    assert t["identity"]["body_profile"]["heads_tall"] > 6
    complete(t["identity"]["jobs"]["card"], text=CARD)
    t = tick(pid)
    assert t["status"] == "ready" and t["identity"]["card"]["hair"] == "long auburn waves"
    assert t["identity"]["face_print"][0] == pytest.approx(1.0)
    return pid, t


def test_made_persona_builds_and_draws_checked_pictures(client, auth, prints):
    h = auth()
    pid, t = build(client, h, prints)
    idn = t["identity"]

    r = client.post(f"/api/v1/personas/{pid}/pictures", json={"outfit": "a black leather jacket",
                    "place": "a rainy Tokyo street at night", "action": "laughing", "framing": "full"}, headers=h)
    assert r.status_code == 200, r.text
    t = tick(pid)
    s = t["shots"][0]
    w = job(s["write_job_id"])
    assert w["task"] == "persona_write" and "long auburn waves" in w["params"]["prompt"]
    assert "streetwear" in w["params"]["prompt"] and "Ava" not in w["params"]["prompt"]
    complete(s["write_job_id"], text='Prompt: "The person laughs under neon signs, black leather jacket."')
    t = tick(pid)
    s = t["shots"][0]
    assert s["status"] == "drawing" and s["prompt"].startswith("The person laughs")
    t = tick(pid)
    s = t["shots"][0]
    d = job(s["draw_job_id"])
    assert d["inputs"] == [idn["face_media_id"], idn["body_media_id"]]
    assert d["params"]["prompt"].startswith("Picture 1 is the person's face and picture 2 is their whole body")
    assert (d["params"]["width"], d["params"]["height"]) == (1024, 1536)
    pic = complete(s["draw_job_id"], image=True)
    tick(pid)
    t = tick(pid)  # the checks are queued: face, body points, side-by-side
    s = t["shots"][0]
    assert {job(x)["task"] for x in [*s["look_job_ids"].values(), s["body_job_id"], s["compare_job_id"]]} == \
        {"persona_look"}
    complete(s["look_job_ids"][pic], text=FACE)
    complete(s["body_job_id"], text=BODY)
    complete(s["compare_job_id"], text={"face": 8, "body": 7, "note": "same person"})
    t = tick(pid)
    s = t["shots"][0]
    assert s["status"] == "done" and s["media_id"] == pic and s["tries"] == 1
    assert s["check"]["ok"] and s["check"]["face_match"] == 1.0 and s["check"]["body"]["ok"] is True
    with session_scope() as sess:
        assert sess.get(Media, pic).role == "output"  # kept: into the gallery

    out = client.get(f"/api/v1/personas/{pid}", headers=h).json()
    assert out["shots"][0]["check"]["vl_face"] == 8 and out["card"]["age"] == 28


def test_a_picture_of_someone_else_is_drawn_again_and_the_best_kept(client, auth, prints):
    h = auth()
    pid, _ = build(client, h, prints)
    client.post(f"/api/v1/personas/{pid}/pictures", json={"framing": "close"}, headers=h)
    prints["next"] = SOMEONE_ELSE  # every try draws a different face
    tries = [run_one_try(pid, FACE) for _ in range(personas.MAX_TRIES)]
    assert [t["status"] for t in tries[:-1]] == ["drawing"] * (personas.MAX_TRIES - 1)  # drawn again
    s = tries[-1]
    assert s["status"] == "done" and s["tries"] == personas.MAX_TRIES and s["check"]["ok"] is False
    assert s["check"]["face_match"] == 0.0 and s["check"]["face_ok"] is False
    kept = [t["pic"] for t in tries]
    with session_scope() as sess:
        roles = [sess.get(Media, m).role for m in kept]
    assert roles.count("output") == 1 and roles.count("work") == personas.MAX_TRIES - 1


def run_one_try(pid: str, look: dict) -> dict:
    """Write (if needed), draw and check one try; the face read says ``look``."""
    s = tick(pid)["shots"][0]
    while s["status"] in ("writing", "drawing") and not s.get("draw_job_id"):
        if s["status"] == "writing" and s.get("write_job_id"):
            complete(s["write_job_id"], text="The person reads a book in a garden.")
        s = tick(pid)["shots"][0]
    pic = complete(s["draw_job_id"], image=True)
    tick(pid)
    s = tick(pid)["shots"][0]
    complete(s["look_job_ids"][pic], text=look)
    complete(s["compare_job_id"], text={"face": 9, "body": None})
    return {"pic": pic, **tick(pid)["shots"][0]}


def test_open_persona_picture_that_looks_under_18_is_thrown_away(client, auth, prints):
    h = auth()
    pid, _ = build(client, h, prints)
    client.post(f"/api/v1/personas/{pid}/pictures", json={"framing": "close"}, headers=h)
    pics = []
    for _ in range(personas.MAX_TRIES):
        s = run_one_try(pid, {**FACE, "apparent_age": 15})
        pics.append(s["pic"])
    assert s["status"] == "blocked" and s["media_id"] is None
    with session_scope() as sess:
        assert all(sess.get(Media, m).deleted_at is not None for m in pics)  # never shown


def test_safe_persona_throws_away_anything_suggestive(client, auth, prints):
    h = auth()
    photo = upload(client, h)
    kid = make(client, h, name="Sara", age=9, description="", source="photos", consent="child",
               photo_media_ids=[photo]).json()
    pid = kid["id"]
    t = tick(pid)
    complete(t["identity"]["jobs"]["anchor_look"], text={**FACE, "apparent_age": 9})
    for key in ("face", "body"):
        t = tick(pid)
        complete(t["identity"]["jobs"][f"{key}_draw_0"], image=True)
        t = tick(pid)
        complete(t["identity"]["jobs"][f"{key}_look_0"], text={**FACE, "apparent_age": 9})
    t = tick(pid)
    complete(t["identity"]["jobs"]["body_points"], text=BODY)
    t = tick(pid)
    complete(t["identity"]["jobs"]["card"], text={**CARD, "age": 9})
    t = tick(pid)
    assert (t["status"], t["mode"]) == ("ready", "safe")

    r = client.post(f"/api/v1/personas/{pid}/pictures", json={"outfit": "a bikini"}, headers=h)
    assert r.json()["error"]["code"] == "blocked"
    r = client.post(f"/api/v1/personas/{pid}/pictures", json={"place": "a park", "framing": "close"}, headers=h)
    assert r.status_code == 200
    s = tick(pid)["shots"][0]
    assert job(s["write_job_id"])["task"] == "persona_write_safe"  # the family-friendly writer
    first = run_one_try(pid, {**FACE, "apparent_age": 9, "suggestive": True})
    assert first["tries"] == 1 and first["status"] == "drawing"
    with session_scope() as sess:
        assert sess.get(Media, first["pic"]).deleted_at is not None
    ok = run_one_try(pid, {**FACE, "apparent_age": 9})
    assert ok["status"] == "done" and ok["media_id"] == ok["pic"]
    d = job(ok["draw_job_id"]) if ok.get("draw_job_id") else None
    assert d is None or "Family-friendly" in d["params"]["prompt"]


def test_made_face_that_looks_young_goes_back_to_choosing(client, auth, prints):
    h = auth()
    pid = make(client, h).json()["id"]
    t = tick(pid)
    faces = [complete(c["job_id"], image=True) for c in t["identity"]["candidates"]]
    tick(pid)
    client.post(f"/api/v1/personas/{pid}/choose", json={"media_id": faces[0]}, headers=h)
    t = tick(pid)
    complete(t["identity"]["jobs"]["anchor_look"], text={**FACE, "apparent_age": 16})
    t = tick(pid)
    assert t["status"] == "choose" and "under 18" in t["error"]
    client.post(f"/api/v1/personas/{pid}/choose", json={"media_id": faces[1]}, headers=h)
    t = tick(pid)
    complete(t["identity"]["jobs"]["anchor_look"], text={**FACE, "apparent_age": 19})
    t = tick(pid)
    assert t["mode"] == "safe"  # looks under 20: family-friendly from now on


def test_choose_only_takes_studio_pictures(client, auth, prints):
    h = auth()
    pid = make(client, h).json()["id"]
    t = tick(pid)
    for c in t["identity"]["candidates"]:
        complete(c["job_id"], image=True)
    tick(pid)
    photo = upload(client, h)  # a real person's photo can't become a made-up persona's face
    r = client.post(f"/api/v1/personas/{pid}/choose", json={"media_id": photo}, headers=h)
    assert r.json()["error"]["code"] == "studio_pictures_only"


def test_clips_animate_the_personas_own_pictures(client, auth, prints, monkeypatch):
    h = auth()
    pid, t = build(client, h, prints)
    other = upload(client, h)
    r = client.post(f"/api/v1/personas/{pid}/clips", json={"media_id": other, "motion": "move"}, headers=h)
    assert r.json()["error"]["code"] == "invalid_input"
    face = t["identity"]["face_media_id"]
    r = client.post(f"/api/v1/personas/{pid}/clips", json={"media_id": face, "motion": "talk"}, headers=h)
    assert r.json()["error"]["code"] == "line_required"
    r = client.post(f"/api/v1/personas/{pid}/clips", json={"media_id": face, "motion": "talk",
                    "line": "Hi, I'm back!"}, headers=h)
    assert r.status_code == 200
    s = tick(pid)["shots"][0]
    w = job(s["write_job_id"])
    assert w["inputs"] == [face] and "Hi, I'm back!" in w["params"]["prompt"] and "warm, low" in w["params"]["prompt"]
    complete(s["write_job_id"], text="The person smiles and says hi.")
    tick(pid)
    s = tick(pid)["shots"][0]
    f = job(s["film_job_id"])
    assert (f["task"], f["model"], f["inputs"]) == ("image_to_video", "ltx-2.5", [face])

    frames: list[str] = []

    def fake_frames(sess, shot):
        frames[:] = [real_media(sess) for _ in range(3)]
        return list(frames)

    monkeypatch.setattr(personas, "_clip_frames", fake_frames)
    with session_scope() as sess:
        clip = real_media(sess)
        sess.get(Media, clip).role = "work"
        j = sess.get(Job, s["film_job_id"])
        j.status = "completed"
        j.result_media_ids = [clip]
    tick(pid)
    s = tick(pid)["shots"][0]
    assert set(s["look_job_ids"]) == set(frames) and "compare_job_id" not in s
    for m in frames:
        complete(s["look_job_ids"][m], text=FACE)
    s = tick(pid)["shots"][0]
    assert s["status"] == "done" and s["media_id"] == clip and s["check"]["face_ok"]


def test_a_worker_save_from_a_stale_copy_cannot_drop_a_new_request(client, auth, prints):
    """The race the GPU run found: the worker read the persona, the API added a picture, the worker saved its old
    copy and the picture was gone. Now the worker's save fails and the request survives."""
    from sqlalchemy.orm.exc import StaleDataError

    h = auth()
    pid, _ = build(client, h, prints)
    with pytest.raises(StaleDataError):
        with session_scope() as s:  # the worker, mid-step
            p = s.get(Persona, pid)
            _ = p.shots
            r = client.post(f"/api/v1/personas/{pid}/pictures", json={"framing": "close"}, headers=h)
            assert r.status_code == 200, r.text  # the API's change is saved meanwhile
            p.error = "worker step"
            personas.changed(s, p)
    with session_scope() as s:
        p = s.get(Persona, pid)
        assert len(p.shots) == 1 and p.error is None
    for _ in range(3):  # and several requests in a row all land
        client.post(f"/api/v1/personas/{pid}/pictures", json={"framing": "half"}, headers=h)
        tick(pid)
    assert len(client.get(f"/api/v1/personas/{pid}", headers=h).json()["shots"]) == 4


def test_delete_is_soft_and_cancels_work(client, auth, prints):
    h = auth()
    pid = make(client, h).json()["id"]
    t = tick(pid)
    assert client.delete(f"/api/v1/personas/{pid}", headers=h).status_code == 204
    assert client.get(f"/api/v1/personas/{pid}", headers=h).status_code == 404
    assert pid not in [p["id"] for p in client.get("/api/v1/personas", headers=h).json()["items"]]
    assert all(job(c["job_id"])["status"] == "cancelled" for c in t["identity"]["candidates"])
    with session_scope() as s:
        assert s.get(Persona, pid).deleted_at is not None  # still in the database
