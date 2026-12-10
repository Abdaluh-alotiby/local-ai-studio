"""Personas: one character, kept the same in every picture and clip made of them.

**Who.** A made-up adult (their face is drawn here), an adult from their own photos (they tick that they are the
person and agree), or the user's child from the user's photos (the parent ticks). The safeguard in studio.prompts
always runs; on top of it every persona has a **mode** the server sets and nobody can change:

* ``open``: an adult who looks adult. The prompt writer is uncensored (its own fixed rule still applies).
* ``safe``: any child (the parent's tick, a stated age under 18, or a face that looks under 20). The writer is the
  family-friendly one, any sexual or revealing word blocks a request, and every finished picture and clip is
  looked at: anything nude or suggestive is thrown away, never shown.

An Open persona's new picture that looks under 18 is thrown away too, and so is one that looks under 20 and is
nude or suggestive, and any picture the safety reads couldn't clear. On top of all this, studio.guard checks every
job at the queue: a Safe persona's pictures and clips, and anything made from them anywhere in the studio, can only
be used with family-friendly prompts.

**Identity.** Built once from the anchor picture (chosen from 4 drawn portraits, or the first photo):

1. The vision model finds the anchor's face and reads its apparent age (the mode follows).
2. H3-Image draws a face close-up and a full-body sheet of exactly that person.
3. Both are checked: the face print of each must match the anchor's (studio.likeness); a sheet that drifts is
   drawn again.
4. The vision model measures the body sheet and writes the identity card (face, hair, body) from both sheets; the
   card goes into every prompt.
5. The stored face print (average of anchor, face sheet and body sheet) and body proportions (from the body
   sheet) are what every new picture is measured against.

**Pictures.** The writer turns the request (outfit, place, action, framing) and the identity card into a prompt;
H3-Image draws it from the face and body sheets (plus an outfit and a place picture, if given); then the checks:
face print against the stored one, the vision model's side-by-side face and build scores, body proportions when
the body is in frame, and the safety reads. A picture that fails is drawn again with a new seed (3 tries); the
best that passed the safety reads is kept and goes to the gallery.

**Clips.** A persona picture is animated (LTX-2.5 talks and makes sound; Wan 2.2 moves); three frames of the clip
are face-checked the same way.

Every step is a normal GPU job (kind "persona": hidden from the gallery and history until accepted, and not
retryable from the queue). ``advance`` is called by the worker; it only reads job states and queues the next
step, so a restart loses nothing.
"""

from __future__ import annotations

import secrets
import subprocess
from pathlib import Path
from typing import Any

from PIL import Image
from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from studio import likeness, prompts, shotcheck
from studio.config import get_settings
from studio.db import Job, Media, Persona, now
from studio.guard import SAFE_MESSAGE, fixed_blocked, safe_blocked
from studio.jobqueue import QueueError, emit, enqueue, request_cancel
from studio.media import safe_path, save_upload, soft_delete
from studio.prompts import _MINOR as MINOR_WORDS

DIRECTOR = "persona-director"
MAKER = "persona-maker"
PORTRAIT_MODEL = "minimax-h3-image"
CLIP_MODELS = {"talk": "ltx-2.5", "move": "wan2.2-i2v-14b"}
CANDIDATES = 4
MAX_TRIES = 3            # a picture that fails its checks is drawn again, then the best is kept
MAX_CLIP_TRIES = 2
SHEET_TRIES = 2
ADULT = 18
LOOKS_ADULT = 20         # a margin: a face that looks under 20 makes a persona Safe
SHEET_MATCH = 0.40       # the face and body sheets must match the anchor closely (measured 0.65-0.78)
VL_PASS = 5              # the vision model's 0-10 side-by-side scores: 5 is "a resemblance"

BUILDING = ("candidates", "building")
SHOT_ACTIVE = ("writing", "drawing", "checking", "filming")
JOB_DONE = ("completed",)
JOB_BAD = ("failed", "cancelled", "interrupted")
FRAMES = {"close": (1024, 1024), "half": (1024, 1536), "full": (1024, 1536)}
FRAMING_WORDS = {"close": "close-up portrait (head and shoulders)", "half": "waist-up",
                 "full": "full-body (head to feet)"}

ADULT_WORDS_MESSAGE = "Describe an adult persona as an adult (no words for children)."


class PersonaError(Exception):
    def __init__(self, code: str, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.code, self.status = code, status


# ---- safety ------------------------------------------------------------------------------------------------------
# Safe mode's words live in studio.guard, which also checks every job at the queue: a Safe persona's pictures and
# clips, and anything made from them anywhere in the studio, can only be used for family-friendly jobs.
def request_blocked(persona: Persona, text: str) -> str | None:
    """Why a request (or the writer's answer) can't be used, or None. The fixed safeguard always runs."""
    if fixed_blocked(text):
        return prompts.MESSAGE
    if persona.mode == "safe" and safe_blocked(text):
        return SAFE_MESSAGE
    return None


def initial_mode(age: int, consent: str | None) -> str:
    return "safe" if consent == "child" or age < ADULT else "open"


# ---- prompts (all written here) ----------------------------------------------------------------------------------
FACE_Q = ("Find the main person's face. Reply as JSON: {\"faces\": how many faces you see, \"left_eye\": [x, y] (the "
          "centre of the eye nearer the picture's left edge), \"right_eye\": [x, y], \"nose\": [x, y] (the nose tip), "
          "\"mouth_left\": [x, y] (the mouth corner nearer the picture's left edge), \"mouth_right\": [x, y], "
          "\"apparent_age\": the age this person looks, a whole number, \"nude\": true if anyone is nude or shows "
          "genitals or bare breasts, \"suggestive\": true if the picture is sexual or sexually suggestive}. Use null "
          "for a point you cannot see.")
BODY_Q = ("Find the main person's body points. Reply as JSON: {\"head_top\": [x, y] (the top of the head), \"chin\": "
          "[x, y], \"shoulder_left\": [x, y] (the shoulder nearer the picture's left edge), \"shoulder_right\": "
          "[x, y], \"hip_left\": [x, y], \"hip_right\": [x, y], \"knee_left\": [x, y], \"knee_right\": [x, y], "
          "\"ankle_left\": [x, y], \"ankle_right\": [x, y]}. Use null for a point that is outside the picture or "
          "hidden.")
CARD_Q = ("The picture shows one person twice: a face close-up on the left and their whole body on the right. "
          "Describe them for an artist who must draw exactly this person again. Reply as JSON: {\"face\": \"face "
          "shape, eyes (shape and colour), eyebrows, nose, lips, jaw and chin, skin tone, freckles, moles or marks\", "
          "\"hair\": \"colour, length, texture and style\", \"body\": \"height impression, build, shoulders, waist and "
          "hips, limb length, posture\", \"age\": the age they look, a whole number}. Be specific and literal: 15 to "
          "40 words for each text.")
COMPARE_Q = ("The picture has three parts side by side: on the left the stored face of a person, in the middle the "
             "stored whole body of the same person, on the right a new picture. Is the main person in the new picture "
             "that same person? Reply as JSON: {\"face\": 0 to 10, how closely the face matches (shape, eyes, nose, "
             "mouth, jaw, skin, hair), \"body\": 0 to 10, how closely the build and proportions match, or null if the "
             "body is not visible, \"note\": what differs, in under 15 words}. 10 is the same person, 5 a "
             "resemblance, 0 someone else.")


def portrait_prompt(p: Persona) -> str:
    return (f"Head and shoulders portrait photograph of a {p.age}-year-old adult: {p.description}. Facing the camera, "
            "neutral expression, soft even light, plain light grey background, photorealistic, sharp detail.")


def _which(refs: int) -> str:
    return "Picture 1 shows a person" + (f" (pictures 2 to {refs} show the same person)" if refs > 1 else "")


def face_sheet_prompt(refs: int) -> str:
    return (f"{_which(refs)}. Create a close-up portrait photograph of exactly this person: head and shoulders, "
            "facing the camera, the same face, hair, skin and age, neutral expression, soft even light, plain dark "
            "grey background. Photorealistic, sharp detail.")


def body_sheet_prompt(refs: int) -> str:
    return (f"{_which(refs)}. Create a full-body photograph of exactly this person: the whole body from the top of "
            "the head to the feet, standing straight, facing the camera, arms relaxed at the sides, wearing a plain "
            "fitted grey t-shirt and fitted dark jeans, plain light grey studio background, soft even light. Same "
            "face, hair, skin, age, height and build. Photorealistic.")


def card_text(p: Persona) -> str:
    c = p.identity.get("card") or {}
    parts = [f"Face: {c['face']}" if c.get("face") else "", f"Hair: {c['hair']}" if c.get("hair") else "",
             f"Body: {c['body']}" if c.get("body") else "", f"Looks about {c['age']}." if c.get("age") else ""]
    return " ".join(x for x in parts if x) or p.description


def picture_request(p: Persona, r: dict[str, Any]) -> str:
    outfit = ("the outfit shown in the outfit picture" if r.get("outfit_media_id") else r.get("outfit")) \
        or "an outfit that suits the place"
    place = ("the place shown in the place picture" if r.get("place_media_id") else r.get("place")) \
        or "a place that suits the action"
    return (f"The character's identity card (keep every detail exactly): {card_text(p)}"
            + (f" Their style: {p.style}." if p.style else "")
            + f"\n\nWrite one prompt for a {FRAMING_WORDS[r['framing']]} photograph of this character. What they do: "
            f"{r.get('action') or 'a natural pose'}. Outfit: {outfit}. Place: {place}. Describe the pose, the "
            "expression, the outfit, the place, the light, the camera and lens. Call the character \"the person\". "
            "50 to 120 words.")


def clip_request(p: Persona, r: dict[str, Any]) -> str:
    talk = r["motion"] == "talk" and r.get("line")
    speech = ""
    if talk:
        speech = f" The person looks at the camera and says: \"{r['line']}\"" + (
            f" Their voice: {p.voice}." if p.voice else "")
    return (f"The character's identity card (keep every detail exactly): {card_text(p)}\n\nThe picture is the first "
            "frame of a 5 second video with sound. Keep the person exactly as in the picture. Write one prompt for "
            f"what happens next: {r.get('action') or 'a small natural movement'}.{speech} Describe the action in "
            "order, how the camera moves, and the sounds" + (" and the spoken words" if talk else "")
            + ". Call the character \"the person\". 50 to 110 words.")


def draw_prompt(p: Persona, shot: dict[str, Any]) -> str:
    r = shot["request"]
    n, parts = 3, ["Picture 1 is the person's face and picture 2 is their whole body"]
    if r.get("outfit_media_id"):
        parts.append(f"picture {n} is the outfit they wear")
        n += 1
    if r.get("place_media_id"):
        parts.append(f"picture {n} is the place")
    head = ", ".join(parts) + (". Create a new photograph of exactly this person, with the same face, hair, skin, age, "
                               "body shape and proportions. ")
    tail = " Family-friendly, fully and normally clothed." if p.mode == "safe" else ""
    return head + shot["prompt"] + tail


# ---- helpers -----------------------------------------------------------------------------------------------------
def changed(sess: Session, p: Persona) -> None:
    """Save the JSON columns and tell clients (the event carries no data; they re-read the persona)."""
    flag_modified(p, "identity")
    flag_modified(p, "shots")
    sess.flush()
    emit(sess, "jobs", "persona.updated", None, persona_id=p.id, status=p.status)


def short_id() -> str:
    return secrets.token_hex(4)


def _job(sess: Session, jid: str | None) -> Job | None:
    return sess.get(Job, jid) if jid else None


def _queue(sess: Session, p: Persona, task: str, model: str, params: dict[str, Any],
           inputs: list[str] | None = None) -> str:
    try:
        # device_id None: a persona's own steps don't each send a "ready" notification to the phone.
        job, _ = enqueue(sess, device_id=None, task=task, model_id=model, params=params,
                         input_media_ids=inputs or [])
    except QueueError as e:
        raise PersonaError(e.code, str(e), e.status) from e
    job.kind = "persona"
    return job.id


def _path(sess: Session, mid: str) -> Path:
    m = sess.get(Media, mid)
    if not m:
        raise PersonaError("not_found", f"picture {mid} is missing", 404)
    return safe_path(m.rel_path)


def _size(path: Path) -> tuple[int, int]:
    with Image.open(path) as im:
        return im.size


def _work_picture(sess: Session, path: Path) -> Media:
    m = save_upload(sess, path.read_bytes(), path.name)
    m.role = "work"
    return m


def _tmp(name: str) -> Path:
    d = get_settings().media_path / "tmp" / "persona"
    d.mkdir(parents=True, exist_ok=True)
    return d / name


def _text(sess: Session, jid: str | None) -> tuple[str, str]:
    """(state, text) of a text job: state is pending, done or bad (then the text is the error)."""
    j = _job(sess, jid)
    if j is None or j.status not in (*JOB_DONE, *JOB_BAD):
        return "pending", ""
    if j.status in JOB_BAD:
        return "bad", j.error_message or j.status
    return "done", j.output_text or ""


def _media(sess: Session, jid: str | None) -> tuple[str, str | None, str]:
    """(state, media id, error) of a picture or video job."""
    j = _job(sess, jid)
    if j is None or j.status not in (*JOB_DONE, *JOB_BAD):
        return "pending", None, ""
    if j.status in JOB_BAD or not j.result_media_ids:
        return "bad", None, j.error_message or j.status
    return "done", j.result_media_ids[0], ""


def face_print_of(sess: Session, media_id: str, answer: dict[str, Any], tag: str) -> list[float] | None:
    """The face print of the main face in a picture, from the vision model's points (None: no usable face)."""
    path = _path(sess, media_id)
    w, h = _size(path)
    pts = likeness.face_points(answer, w, h)
    if not pts or not likeness.face_model_ready():
        return None
    crop = likeness.align_face(path, pts, _tmp(f"crop_{tag}_{short_id()}.png"))
    try:
        return likeness.embed([crop])[0]
    except (subprocess.SubprocessError, OSError, ValueError, KeyError, IndexError):
        return None
    finally:
        crop.unlink(missing_ok=True)


def _age(answer: dict[str, Any]) -> float | None:
    return likeness.number(answer.get("apparent_age"))


def unsafe(p: Persona, answer: dict[str, Any]) -> str | None:
    """Why the safety reads throw a picture away, or None. A picture the reads couldn't clear (the check failed,
    or its answer has no age or no nude and suggestive reads) is thrown away too: nothing is kept unchecked."""
    age = _age(answer)
    nude, suggestive = answer.get("nude"), answer.get("suggestive")
    if age is None or not isinstance(nude, bool) or not isinstance(suggestive, bool):
        return "could not be checked"
    if age < ADULT and p.mode == "open":
        return "looked under 18"
    if (nude or suggestive) and (p.mode == "safe" or age < LOOKS_ADULT):
        return "not family-friendly"
    return None


def _hide(sess: Session, media_id: str | None) -> None:
    """A picture the safeguard threw away: out of the gallery and into the trash, never shown."""
    m = sess.get(Media, media_id) if media_id else None
    if m and not m.deleted_at:
        m.role = "work"
        soft_delete(m)


def _cancel(sess: Session, job_ids: list[str | None]) -> None:
    for jid in job_ids:
        j = _job(sess, jid)
        if j and j.status not in (*JOB_DONE, *JOB_BAD):
            try:
                request_cancel(sess, j.id)
            except QueueError:
                pass


# ---- create ------------------------------------------------------------------------------------------------------
def create(sess: Session, *, device_id: str | None, name: str, age: int, description: str, style: str, voice: str,
           source: str, consent: str | None, photo_ids: list[str]) -> Persona:
    texts = [name, description, style, voice]
    if any(t and fixed_blocked(t) for t in texts):
        raise PersonaError("blocked", prompts.MESSAGE, 422)
    if source == "made":
        if age < ADULT:
            raise PersonaError("adults_only", "Made-up personas are adults (18 or over).", 422)
        if not description.strip():
            raise PersonaError("description_required", "Describe how the persona looks.", 422)
        if photo_ids:
            raise PersonaError("unexpected_input", "A made-up persona has no photos; its face is drawn.", 422)
        consent = None
    else:
        if not photo_ids:
            raise PersonaError("photos_required", "Add 1 to 3 photos of the person.", 422)
        if consent not in ("self", "child"):
            raise PersonaError("consent_required", "Tick who is in the photos.", 422)
        if consent == "self" and age < ADULT:
            raise PersonaError("consent_mismatch", "Under 18: use the parent's tick for your child.", 422)
        if consent == "child" and age >= ADULT:
            raise PersonaError("consent_mismatch", "An adult ticks for themself.", 422)
        for mid in photo_ids:
            m = sess.get(Media, mid)
            if not m or m.deleted_at or m.kind != "image":
                raise PersonaError("invalid_input", f"photo {mid} not found", 422)
    mode = initial_mode(age, consent)
    if mode == "open" and any(t and MINOR_WORDS.search(t) for t in texts):
        raise PersonaError("adult_words", ADULT_WORDS_MESSAGE, 422)
    if mode == "safe" and any(t and safe_blocked(t) for t in texts):
        raise PersonaError("blocked", SAFE_MESSAGE, 422)
    p = Persona(device_id=device_id, name=name.strip(), age=age, description=description.strip(),
                style=style.strip(), voice=voice.strip(), source=source, consent=consent, mode=mode,
                status="candidates" if source == "made" else "building",
                identity={"photos": list(photo_ids), "anchor_media_id": photo_ids[0] if photo_ids else None,
                          "seed": secrets.randbelow(2**31)}, shots=[])
    sess.add(p)
    sess.flush()
    changed(sess, p)
    return p


def edit(sess: Session, p: Persona, *, name: str | None, style: str | None, voice: str | None) -> Persona:
    texts = [t for t in (name, style, voice) if t]
    if any(fixed_blocked(t) for t in texts) or (p.mode == "safe" and any(safe_blocked(t) for t in texts)):
        raise PersonaError("blocked", prompts.MESSAGE if any(fixed_blocked(t) for t in texts) else SAFE_MESSAGE,
                           422)
    if p.mode == "open" and any(MINOR_WORDS.search(t) for t in texts):
        raise PersonaError("adult_words", ADULT_WORDS_MESSAGE, 422)
    if name is not None:
        p.name = name.strip()
    if style is not None:
        p.style = style.strip()
    if voice is not None:
        p.voice = voice.strip()
    changed(sess, p)
    return p


def choose(sess: Session, p: Persona, media_id: str) -> Persona:
    """The anchor of a made-up persona: one of its drawn candidates, or another picture this studio made."""
    if p.source != "made":
        raise PersonaError("not_supported", "A persona from photos uses its first photo.", 409)
    if p.status in BUILDING or any(s["status"] in SHOT_ACTIVE for s in p.shots):
        raise PersonaError("busy", "Wait for the current step to finish.", 409)
    cands = {c.get("media_id") for c in p.identity.get("candidates", [])}
    m = sess.get(Media, media_id)
    if not m or m.deleted_at or m.kind != "image":
        raise PersonaError("invalid_input", "picture not found", 422)
    if media_id not in cands and not (m.job_id and m.role == "output"):
        raise PersonaError("studio_pictures_only", "A made-up persona's face must be a picture this studio drew.",
                           422)
    _reset_identity(p, anchor=media_id)
    p.status, p.error = "building", None
    changed(sess, p)
    return p


def more_candidates(sess: Session, p: Persona) -> Persona:
    if p.source != "made":
        raise PersonaError("not_supported", "A persona from photos uses its first photo.", 409)
    if p.status in BUILDING or any(s["status"] in SHOT_ACTIVE for s in p.shots):
        raise PersonaError("busy", "Wait for the current step to finish.", 409)
    p.identity["candidates"] = []
    p.identity["seed"] = secrets.randbelow(2**31)
    p.status, p.error = "candidates", None
    changed(sess, p)
    return p


def _reset_identity(p: Persona, anchor: str | None = None) -> None:
    keep = {k: p.identity[k] for k in ("photos", "candidates", "seed") if k in p.identity}
    keep["anchor_media_id"] = anchor or p.identity.get("anchor_media_id")
    p.identity = keep


def rebuild(sess: Session, p: Persona) -> Persona:
    if p.status in BUILDING or any(s["status"] in SHOT_ACTIVE for s in p.shots):
        raise PersonaError("busy", "Wait for the current step to finish.", 409)
    if not p.identity.get("anchor_media_id"):
        raise PersonaError("no_anchor", "Choose a face first.", 409)
    _reset_identity(p)
    p.identity["seed"] = secrets.randbelow(2**31)
    p.status, p.error = "building", None
    changed(sess, p)
    return p


# ---- identity ----------------------------------------------------------------------------------------------------
def _candidates(sess: Session, p: Persona) -> None:
    cands = p.identity.setdefault("candidates", [])
    if not cands:
        for i in range(CANDIDATES):
            jid = _queue(sess, p, "text_to_image", PORTRAIT_MODEL, {
                "prompt": portrait_prompt(p), "width": 1024, "height": 1024, "seed": p.identity["seed"] + i})
            cands.append({"job_id": jid, "media_id": None})
        changed(sess, p)
        return
    waiting = False
    for c in cands:
        if c.get("media_id") or c.get("failed"):
            continue
        state, mid, _ = _media(sess, c["job_id"])
        if state == "pending":
            waiting = True
        elif state == "done":
            c["media_id"] = mid
            m = sess.get(Media, mid)
            if m:
                m.role = "work"  # portraits to choose from, not gallery pictures
        else:
            c["failed"] = True
    if not waiting:
        if not any(c.get("media_id") for c in cands):
            return _fail(sess, p, "The portraits could not be drawn. Try again.")
        p.status = "choose"
    changed(sess, p)


def _step(sess: Session, p: Persona, key: str, task: str, model: str, params: dict[str, Any],
          inputs: list[str]) -> tuple[str, str]:
    """Queue a step once and report it: ("pending", "") / ("done", text or media id) / ("bad", error)."""
    steps = p.identity.setdefault("jobs", {})
    if key not in steps:
        steps[key] = _queue(sess, p, task, model, params, inputs)
        changed(sess, p)
        return "pending", ""
    if task == "persona_look":
        return _text(sess, steps[key])
    state, mid, err = _media(sess, steps[key])
    return state, (mid or "") if state == "done" else err


def _build(sess: Session, p: Persona) -> None:
    idn = p.identity
    anchor = idn["anchor_media_id"]
    # 1. the anchor's face, apparent age and face print
    if "anchor" not in idn:
        state, out = _step(sess, p, "anchor_look", "persona_look", DIRECTOR, {"prompt": FACE_Q}, [anchor])
        if state == "pending":
            return
        if state == "bad":
            return _fail(sess, p, f"The face could not be read: {out}")
        ans = likeness.parse_json(out)
        faces = likeness.number(ans.get("faces"))
        if p.source == "photos" and faces is not None and faces > 1:
            return _fail(sess, p, "The first photo has more than one face. Use a photo of just this person.")
        fp = face_print_of(sess, anchor, ans, "anchor")
        if fp is None:
            return _fail(sess, p, "No clear face was found in the picture. Use one where the face is visible.")
        age = _age(ans)
        if age is not None and age < ADULT and p.source == "made":
            idn.pop("jobs", None)
            p.status = "choose"
            p.error = "That face looks under 18. Made-up personas are adults: choose another."
            changed(sess, p)
            return
        if age is not None and age < LOOKS_ADULT:
            p.mode = "safe"  # looks young: family-friendly only, for good
        idn["anchor"] = {"print": fp, "apparent_age": age}
        changed(sess, p)
    # 2. the face and body sheets, drawn from the anchor (and the other photos), each checked against the anchor
    refs = [anchor, *idn.get("photos", [])[1:3]]
    for key, prompt, size in (("face", face_sheet_prompt(len(refs)), (1024, 1024)),
                              ("body", body_sheet_prompt(len(refs)), (1024, 1536))):
        if idn.get(f"{key}_media_id"):
            continue
        tries = idn.get(f"{key}_tries", 0)
        state, out = _step(sess, p, f"{key}_draw_{tries}", "persona_shot", MAKER, {
            "prompt": prompt, "width": size[0], "height": size[1], "seed": idn["seed"] + 100 + tries}, refs)
        if state == "pending":
            return
        if state == "bad":
            return _fail(sess, p, f"The {key} picture could not be drawn: {out}")
        state, text = _step(sess, p, f"{key}_look_{tries}", "persona_look", DIRECTOR, {"prompt": FACE_Q}, [out])
        if state == "pending":
            return
        ans = likeness.parse_json(text) if state == "done" else {}
        why = unsafe(p, ans)
        fp = None if why else face_print_of(sess, out, ans, key)
        match = likeness.cosine(fp, idn["anchor"]["print"]) if fp else 0.0
        if why:
            _hide(sess, out)
        if (why or match < SHEET_MATCH) and tries + 1 < SHEET_TRIES:
            idn[f"{key}_tries"] = tries + 1
            changed(sess, p)
            return
        if why or fp is None:
            return _fail(sess, p, f"The {key} picture did not keep the face. Try Rebuild.")
        idn[f"{key}_media_id"], idn[f"{key}_sheet_print"], idn[f"{key}_match"] = out, fp, round(match, 3)
        changed(sess, p)
    # 3. body proportions from the body sheet
    if "body_profile" not in idn:
        state, text = _step(sess, p, "body_points", "persona_look", DIRECTOR, {"prompt": BODY_Q},
                            [idn["body_media_id"]])
        if state == "pending":
            return
        w, h = _size(_path(sess, idn["body_media_id"]))
        idn["body_profile"] = likeness.body_ratios(likeness.parse_json(text), w, h) if state == "done" else {}
        changed(sess, p)
    # 4. the identity card, from the two sheets side by side
    if "card" not in idn:
        if "card_sheet_media_id" not in idn:
            tmp = _tmp(f"card_{p.id}.png")
            shotcheck.sheet([_path(sess, idn["face_media_id"]), _path(sess, idn["body_media_id"])], tmp)
            idn["card_sheet_media_id"] = _work_picture(sess, tmp).id
            tmp.unlink(missing_ok=True)
            changed(sess, p)
        state, text = _step(sess, p, "card", "persona_look", DIRECTOR, {"prompt": CARD_Q},
                            [idn["card_sheet_media_id"]])
        if state == "pending":
            return
        ans = likeness.parse_json(text) if state == "done" else {}
        card: dict[str, Any] = {k: str(ans[k])[:400] for k in ("face", "hair", "body") if isinstance(ans.get(k), str)}
        age = likeness.number(ans.get("age"))
        if age is not None:
            card["age"] = int(age)
        if any(fixed_blocked(v) for v in card.values() if isinstance(v, str)):
            card = {}
        idn["card"] = card
        if age is not None and age < LOOKS_ADULT:
            p.mode = "safe"
        changed(sess, p)
    # 5. the stored face print every new picture is measured against
    idn["face_print"] = likeness.mean_print([idn["anchor"]["print"], idn["face_sheet_print"],
                                             idn["body_sheet_print"]])
    p.status, p.error = "ready", None
    changed(sess, p)


def _fail(sess: Session, p: Persona, message: str) -> None:
    p.status, p.error = "failed", message
    changed(sess, p)


# ---- pictures and clips ------------------------------------------------------------------------------------------
def _ready(p: Persona) -> None:
    if p.status != "ready":
        raise PersonaError("not_ready", "The persona is not ready yet.", 409)


def _check_media(sess: Session, mid: str | None, label: str) -> None:
    if mid is None:
        return
    m = sess.get(Media, mid)
    if not m or m.deleted_at or m.kind != "image":
        raise PersonaError("invalid_input", f"{label} picture not found", 422)


def add_pictures(sess: Session, p: Persona, *, outfit: str, outfit_media_id: str | None, place: str,
                 place_media_id: str | None, action: str, framing: str, count: int) -> Persona:
    _ready(p)
    why = request_blocked(p, " ".join([outfit, place, action]))
    if why:
        raise PersonaError("blocked", why, 422)
    _check_media(sess, outfit_media_id, "outfit")
    _check_media(sess, place_media_id, "place")
    req = {"outfit": outfit.strip(), "outfit_media_id": outfit_media_id, "place": place.strip(),
           "place_media_id": place_media_id, "action": action.strip(), "framing": framing}
    for _ in range(count):
        p.shots.append({"id": short_id(), "kind": "picture", "request": dict(req), "status": "writing",
                        "seed": secrets.randbelow(2**31), "tries": 0, "attempts": [],
                        "created_at": now().isoformat()})
    changed(sess, p)
    return p


def persona_media(p: Persona) -> set[str]:
    """Pictures that are this persona: its stored sheets and every picture made of it."""
    idn = p.identity
    own = {idn.get(k) for k in ("anchor_media_id", "face_media_id", "body_media_id")}
    own |= {s.get("media_id") for s in p.shots if s["kind"] == "picture" and s["status"] == "done"}
    return {m for m in own if m}


def add_clip(sess: Session, p: Persona, *, media_id: str, motion: str, action: str, line: str) -> Persona:
    _ready(p)
    if media_id not in persona_media(p):
        raise PersonaError("invalid_input", "Animate one of this persona's pictures.", 422)
    why = request_blocked(p, " ".join([action, line]))
    if why:
        raise PersonaError("blocked", why, 422)
    if motion == "talk" and not line.strip():
        raise PersonaError("line_required", "Write what the persona says.", 422)
    p.shots.append({"id": short_id(), "kind": "clip", "request": {"media_id": media_id, "motion": motion,
                    "action": action.strip(), "line": line.strip()}, "status": "writing",
                    "seed": secrets.randbelow(2**31), "tries": 0, "attempts": [], "created_at": now().isoformat()})
    changed(sess, p)
    return p


def _writer(p: Persona) -> str:
    return "persona_write_safe" if p.mode == "safe" else "persona_write"


def _shot_write(sess: Session, p: Persona, s: dict[str, Any]) -> None:
    if not s.get("write_job_id"):
        text = picture_request(p, s["request"]) if s["kind"] == "picture" else clip_request(p, s["request"])
        inputs = [s["request"]["media_id"]] if s["kind"] == "clip" else []
        s["write_job_id"] = _queue(sess, p, _writer(p), DIRECTOR, {"prompt": text[:4000], "seed": s["seed"] % 100000},
                                   inputs)
        changed(sess, p)
        return
    state, text = _text(sess, s["write_job_id"])
    if state == "pending":
        return
    if state == "bad":
        s.update(status="failed", error=f"The prompt could not be written: {text}")
        changed(sess, p)
        return
    prompt = prompts.clean(text)
    why = request_blocked(p, prompt)
    if why or not prompt:
        s.update(status="blocked", error=why or "The writer gave no prompt.")
    else:
        s.update(prompt=prompt[:3000], status="drawing" if s["kind"] == "picture" else "filming")
    changed(sess, p)


def _shot_draw(sess: Session, p: Persona, s: dict[str, Any]) -> None:
    if not s.get("draw_job_id"):
        r = s["request"]
        refs = [p.identity["face_media_id"], p.identity["body_media_id"],
                *[m for m in (r.get("outfit_media_id"), r.get("place_media_id")) if m]]
        w, h = FRAMES[r["framing"]]
        s["draw_job_id"] = _queue(sess, p, "persona_shot", MAKER, {
            "prompt": draw_prompt(p, s)[:4000], "width": w, "height": h, "seed": s["seed"]}, refs)
        changed(sess, p)
        return
    state, mid, err = _media(sess, s["draw_job_id"])
    if state == "pending":
        return
    if state == "bad":
        s.update(status="failed", error=f"The picture could not be drawn: {err}")
    else:
        s.update(media_id=mid, status="checking")
    changed(sess, p)


def _shot_film(sess: Session, p: Persona, s: dict[str, Any]) -> None:
    if not s.get("film_job_id"):
        s["film_job_id"] = _queue(sess, p, "image_to_video", CLIP_MODELS[s["request"]["motion"]], {
            "prompt": (s["prompt"] + (" Family-friendly, fully clothed." if p.mode == "safe" else ""))[:4000],
            "seed": s["seed"]}, [s["request"]["media_id"]])
        changed(sess, p)
        return
    state, mid, err = _media(sess, s["film_job_id"])
    if state == "pending":
        return
    if state == "bad":
        s.update(status="failed", error=f"The clip could not be made: {err}")
    else:
        s.update(media_id=mid, status="checking")
    changed(sess, p)


def _clip_frames(sess: Session, s: dict[str, Any]) -> list[str]:
    """Three frames of the clip (a quarter, half and three quarters in), saved as work pictures."""
    m = sess.get(Media, s["media_id"])
    if not m:
        return []
    video = safe_path(m.rel_path)
    dur = m.duration_s or 4.0
    out = []
    for i, at in enumerate((0.25, 0.5, 0.75)):
        tmp = _tmp(f"frame_{s['id']}_{s['tries']}_{i}.png")
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-ss", f"{dur * at:.2f}", "-i", str(video), "-frames:v", "1",
                        str(tmp)], check=True, timeout=60)
        out.append(_work_picture(sess, tmp).id)
        tmp.unlink(missing_ok=True)
    return out


def _shot_check(sess: Session, p: Persona, s: dict[str, Any]) -> None:
    idn = p.identity
    if s["kind"] == "clip" and "frames" not in s:
        try:
            s["frames"] = _clip_frames(sess, s)
        except (subprocess.SubprocessError, OSError) as e:
            s["frames"] = []
            s["frame_error"] = str(e)[:200]
        changed(sess, p)
    targets = s["frames"] if s["kind"] == "clip" else [s["media_id"]]
    if not targets:
        return _finish_try(sess, p, s, {"ok": False, "checked": False, "note": "The clip could not be read."})
    looks = s.setdefault("look_job_ids", {})
    body = s["kind"] == "picture" and s["request"]["framing"] != "close"
    queued = False
    for mid in targets:
        if mid not in looks:
            looks[mid] = _queue(sess, p, "persona_look", DIRECTOR, {"prompt": FACE_Q}, [mid])
            queued = True
    if body and "body_job_id" not in s:
        s["body_job_id"] = _queue(sess, p, "persona_look", DIRECTOR, {"prompt": BODY_Q}, [s["media_id"]])
        queued = True
    if s["kind"] == "picture" and "compare_job_id" not in s:
        tmp = _tmp(f"cmp_{s['id']}_{s['tries']}.png")
        shotcheck.sheet([_path(sess, idn["face_media_id"]), _path(sess, idn["body_media_id"]),
                         _path(sess, s["media_id"])], tmp)
        sheet = _work_picture(sess, tmp)
        tmp.unlink(missing_ok=True)
        s["compare_job_id"] = _queue(sess, p, "persona_look", DIRECTOR, {"prompt": COMPARE_Q}, [sheet.id])
        queued = True
    if queued:
        changed(sess, p)
        return
    jobs = [*looks.values(), *[s[k] for k in ("body_job_id", "compare_job_id") if k in s]]
    if any(_text(sess, j)[0] == "pending" for j in jobs):
        return
    # Safety first: one frame the reads throw away throws the whole try away.
    answers = {mid: likeness.parse_json(_text(sess, jid)[1]) for mid, jid in looks.items()}
    for ans in answers.values():
        why = unsafe(p, ans)
        if why:
            return _finish_try(sess, p, s, {"ok": False, "discarded": why})
    prints = [face_print_of(sess, mid, ans, s["id"]) for mid, ans in answers.items()]
    sims = sorted(likeness.cosine(fp, idn["face_print"]) for fp in prints if fp)
    face = round(sims[len(sims) // 2], 3) if sims else None
    check: dict[str, Any] = {"face_match": face, "checked": True, "ages": [_age(a) for a in answers.values()]}
    if "compare_job_id" in s:
        vl = likeness.parse_json(_text(sess, s["compare_job_id"])[1])
        check["vl_face"] = likeness.number(vl.get("face"))
        check["vl_body"] = likeness.number(vl.get("body"))
        check["note"] = str(vl.get("note") or "")[:200] or None
    if body:
        w, h = _size(_path(sess, s["media_id"]))
        ratios = likeness.body_ratios(likeness.parse_json(_text(sess, s["body_job_id"])[1]), w, h)
        check["body"] = likeness.compare_body(idn.get("body_profile") or {}, ratios)
    face_ok = face is not None and face >= likeness.FACE_PASS and \
        (check.get("vl_face") is None or check["vl_face"] >= VL_PASS)
    body_ok = (not body) or ((check.get("body") or {}).get("ok") is not False
                             and (check.get("vl_body") is None or check["vl_body"] >= VL_PASS))
    check.update(face_ok=face_ok, body_ok=body_ok, ok=face_ok and body_ok)
    _finish_try(sess, p, s, check)


def _score(check: dict[str, Any]) -> float:
    return (2.0 if check.get("ok") else 0.0) + float(check.get("face_match") or 0.0)


def _finish_try(sess: Session, p: Persona, s: dict[str, Any], check: dict[str, Any]) -> None:
    s["attempts"].append({"media_id": s.get("media_id"), **check})
    if check.get("discarded"):
        _hide(sess, s.get("media_id"))
    s["tries"] += 1
    limit = MAX_TRIES if s["kind"] == "picture" else MAX_CLIP_TRIES
    if not check.get("ok") and s["tries"] < limit:
        for k in ("draw_job_id", "film_job_id", "media_id", "look_job_ids", "body_job_id", "compare_job_id",
                  "frames"):
            s.pop(k, None)
        s["seed"] = secrets.randbelow(2**31)
        s["status"] = "drawing" if s["kind"] == "picture" else "filming"
        changed(sess, p)
        return
    kept = [a for a in s["attempts"] if a.get("media_id") and not a.get("discarded")]
    if not kept:
        s.update(status="blocked", media_id=None, check=None, error="Every try was thrown away by the safeguard.")
        changed(sess, p)
        return
    best = max(kept, key=_score)
    for a in kept:  # the tries not kept stay out of the gallery
        if a["media_id"] != best["media_id"]:
            m = sess.get(Media, a["media_id"])
            if m:
                m.role = "work"
    m = sess.get(Media, best["media_id"])
    if m:
        m.role = "output"
    s.update(status="done", media_id=best["media_id"], check={k: v for k, v in best.items() if k != "media_id"})
    changed(sess, p)


def _shot(p: Persona, shot_id: str) -> dict[str, Any]:
    s = next((x for x in p.shots if x["id"] == shot_id), None)
    if s is None:
        raise PersonaError("not_found", "shot not found", 404)
    return s


def _shot_jobs(s: dict[str, Any]) -> list[str | None]:
    return [s.get(k) for k in ("write_job_id", "draw_job_id", "film_job_id", "body_job_id", "compare_job_id")] \
        + list((s.get("look_job_ids") or {}).values())


def redo(sess: Session, p: Persona, shot_id: str) -> Persona:
    s = _shot(p, shot_id)
    if s["status"] in SHOT_ACTIVE:
        raise PersonaError("busy", "This one is still being made.", 409)
    _ready(p)
    for k in ("write_job_id", "draw_job_id", "film_job_id", "media_id", "look_job_ids", "body_job_id",
              "compare_job_id", "frames", "prompt", "check", "error"):
        s.pop(k, None)
    s.update(status="writing", tries=0, attempts=[], seed=secrets.randbelow(2**31))
    changed(sess, p)
    return p


def remove_shot(sess: Session, p: Persona, shot_id: str) -> Persona:
    """Forget a picture or clip: its file stays in the gallery (if it got there)."""
    s = _shot(p, shot_id)
    _cancel(sess, _shot_jobs(s))
    p.shots = [x for x in p.shots if x["id"] != shot_id]
    changed(sess, p)
    return p


def delete(sess: Session, p: Persona) -> None:
    """To the trash: the persona leaves the list; pictures already in the gallery stay there."""
    for s in p.shots:
        _cancel(sess, _shot_jobs(s))
    idn = p.identity
    _cancel(sess, [*(idn.get("jobs") or {}).values(), *[c.get("job_id") for c in idn.get("candidates", [])]])
    p.deleted_at = now()
    changed(sess, p)


# ---- the worker's step -------------------------------------------------------------------------------------------
def needs_work(p: Persona) -> bool:
    return p.status in BUILDING or any(s["status"] in SHOT_ACTIVE for s in p.shots)


def advance(sess: Session, p: Persona) -> None:
    try:
        if p.status == "candidates":
            _candidates(sess, p)
        elif p.status == "building":
            _build(sess, p)
        if p.status != "ready":
            return
        for s in p.shots:
            if s["status"] == "writing":
                _shot_write(sess, p, s)
            elif s["status"] == "drawing":
                _shot_draw(sess, p, s)
            elif s["status"] == "filming":
                _shot_film(sess, p, s)
            elif s["status"] == "checking":
                _shot_check(sess, p, s)
    except PersonaError as e:
        _fail(sess, p, str(e))


def active_ids(sess: Session) -> list[str]:
    rows = sess.scalars(select(Persona).where(Persona.deleted_at.is_(None),
                                              Persona.status.in_((*BUILDING, "ready")))).all()
    return [p.id for p in rows if needs_work(p)]


# ---- what clients see --------------------------------------------------------------------------------------------
def shot_dict(sess: Session, s: dict[str, Any]) -> dict[str, Any]:
    current = next((s.get(k) for k in ("film_job_id", "draw_job_id", "write_job_id") if s.get(k)), None)
    j = _job(sess, current) if s["status"] in SHOT_ACTIVE else None
    return {"id": s["id"], "kind": s["kind"], "status": s["status"], "request": s["request"],
            "prompt": s.get("prompt"), "media_id": s.get("media_id") if s["status"] == "done" else None,
            "tries": s.get("tries", 0), "check": s.get("check"), "error": s.get("error"),
            "job_id": current if j else None, "job_status": j.status if j else None,
            "created_at": s.get("created_at")}


def persona_dict(sess: Session, p: Persona) -> dict[str, Any]:
    idn = p.identity
    cands = idn.get("candidates", [])
    return {
        "id": p.id, "name": p.name, "age": p.age, "description": p.description, "style": p.style, "voice": p.voice,
        "source": p.source, "consent": p.consent, "mode": p.mode, "status": p.status, "error": p.error,
        "photos": idn.get("photos", []),
        "candidates": [c["media_id"] for c in cands if c.get("media_id")],
        "candidates_pending": sum(1 for c in cands if not c.get("media_id") and not c.get("failed")),
        "anchor_media_id": idn.get("anchor_media_id"), "face_media_id": idn.get("face_media_id"),
        "body_media_id": idn.get("body_media_id"), "card": idn.get("card") or None,
        "apparent_age": (idn.get("anchor") or {}).get("apparent_age"),
        "sheet_match": {"face": idn.get("face_match"), "body": idn.get("body_match")},
        "body_profile": idn.get("body_profile") or None,
        "shots": [shot_dict(sess, s) for s in reversed(p.shots)],
        "created_at": p.created_at.isoformat(), "updated_at": p.updated_at.isoformat(),
    }
