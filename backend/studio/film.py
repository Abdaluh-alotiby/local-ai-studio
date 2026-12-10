"""Films: an idea becomes a storyboard of scenes, each scene its own clip, and the clips one video.

The pipeline, one GPU job at a time through the normal queue (so progress, cancel and memory recovery work):

1. **Cast.** Each character and the place come from the user's pictures. One without a picture gets a portrait
   (Qwen-Image 2.1) drawn from its description. The director (Qwen3-VL 8B) writes continuity notes for each
   user picture: face, hair, build and clothes, or the place's look.
2. **Storyboard.** The director turns the idea, length and notes into scenes. Each scene has a length, a summary
   in the idea's language, a first-frame description and a motion description in English.
   Status ``review``: the user reads and edits the scenes, then asks for the frames.
3. **Frames.** Each scene's first frame is composed from the pictures of the characters in it plus the place
   (Qwen-Image 2.1 Edit, ``scene_keyframe``). That is what keeps faces, clothes and the place the same from scene
   to scene. Status ``frames``: the user can redo any frame, then asks for the videos.
4. **Videos.** LTX-2.5 animates each frame with its motion description and makes the sound: one clip per scene,
   kept as its own video.
5. **Film.** FFmpeg joins the clips in order, with a fade in and out, into one video in the gallery.

Frames are all made before any video, so the 20 GB image model and the 48 GB video model each load once.
``advance`` is called by the worker on every loop; it only reads job states and queues the next step, so a
restart loses nothing.
"""

from __future__ import annotations

import json
import re
import secrets
import subprocess
import uuid
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from studio import director, prompts, shotcheck
from studio.db import Film, Job, Media
from studio.jobqueue import QueueError, emit, enqueue, request_cancel
from studio.media import ffprobe, has_nvenc, safe_path, save_upload

ACTIVE = ("planning", "framing", "filming", "assembling")   # the worker has something to do
WAITING = ("review", "frames")                               # waiting for the user
DONE = ("completed", "failed", "cancelled")
JOB_DONE = ("completed",)
JOB_BAD = ("failed", "cancelled", "interrupted")

DIRECTOR = "film-director"
FRAME_MODEL = "qwen-image-2.1-scene"
PORTRAIT_MODEL = "qwen-image-2.1"
VIDEO_MODELS = {"fast": "ltx-2.5", "best": "ltx-2.5-hq"}
FPS = 24
SCENE_MIN_S, SCENE_MAX_S = 2, 10   # LTX-2.5: 49 to 241 frames
FRAME_W, FRAME_H = 1664, 928      # Qwen-Image's native 16:9; LTX scales it to the chosen video size
MAX_REFS = 3                       # measured: 3 references at 768 px fit in 16 GB
# Director 2 (studio.director): shots with a carried world state, helper pictures (the place from the opposite side,
# close-up references), checks of every frame and clip, and shots that continue from the previous clip.
DIRECTOR_VERSION = 2
MAX_FRAME_TRIES = 2                # a frame that fails its check is drawn once more, then left for the user
MAX_CLIP_TRIES = 2


class FilmError(Exception):
    def __init__(self, code: str, message: str, status: int = 409) -> None:
        super().__init__(message)
        self.code, self.status = code, status


def scene_blocked(scene: dict[str, Any]) -> bool:
    """The safeguard, always on: a scene is checked as one text, the way it is drawn and filmed."""
    return prompts.blocked(" ".join(str(scene.get(k) or "") for k in ("summary", "first_frame", "motion")))


def short_id() -> str:
    return uuid.uuid4().hex[:8]


def frames_for(seconds: float) -> int:
    """LTX-2.5 length for a scene: 8n+1 frames at 24 fps, 49 to 241."""
    n = round(seconds * FPS / 8)
    return max(49, min(241, 8 * n + 1))


# ---- creating ---------------------------------------------------------------------------------------------------
def create(sess: Session, *, device_id: str | None, idea: str, title: str = "", seconds: int = 30,
           scene_count: int | None = None, quality: str = "fast", size: str = "balanced",
           characters: list[dict[str, Any]] | None = None, place: dict[str, Any] | None = None) -> Film:
    texts = [idea, title, *((c.get("description") or "") for c in characters or []), (place or {}).get("description")]
    if any(t and prompts.blocked(t) for t in texts):
        raise FilmError("blocked", prompts.MESSAGE, 422)
    cast: list[dict[str, Any]] = []
    for c in characters or []:
        cast.append({"id": short_id(), "role": "character", "name": c["name"].strip(),
                     "description": (c.get("description") or "").strip(), "media_ids": list(c.get("media_ids") or [])})
    if place and (place.get("description") or place.get("media_ids")):
        cast.append({"id": short_id(), "role": "place", "name": "place",
                     "description": (place.get("description") or "").strip(),
                     "media_ids": list(place.get("media_ids") or [])})
    names = [c["name"].lower() for c in cast if c["role"] == "character"]
    if len(names) != len(set(names)):
        raise FilmError("duplicate_names", "Give each character a different name.", 422)
    for c in cast:
        if not c["media_ids"] and not c["description"]:
            who = c["name"] if c["role"] == "character" else "The place"
            raise FilmError("cast_incomplete", f"{who} needs a picture or a description.", 422)
        for mid in c["media_ids"]:
            m = sess.get(Media, mid)
            if not m or m.deleted_at or m.kind != "image":
                raise FilmError("invalid_input", f"picture {mid} not found or not an image", 422)
        c["ref_media_id"] = c["media_ids"][0] if c["media_ids"] else None
        c["notes"] = None if c["media_ids"] else c["description"]
    film = Film(device_id=device_id, idea=idea.strip(), title=title.strip(), status="planning", cast=cast, scenes=[],
                settings={"seconds": seconds, "scene_count": scene_count or max(2, min(12, round(seconds / 6))),
                          "quality": quality, "size": size, "seed": secrets.randbelow(2**31),
                          "director": DIRECTOR_VERSION, "checks": True})
    sess.add(film)
    sess.flush()
    changed(sess, film)
    return film


def changed(sess: Session, film: Film) -> None:
    """Save a JSON column change and tell clients (the event carries no data; they re-read the film)."""
    for col in ("cast", "scenes", "settings"):  # JSON columns don't see in-place changes
        flag_modified(film, col)
    sess.flush()
    emit(sess, "jobs", "film.updated", None, film_id=film.id, status=film.status)


# ---- prompts (all written here, server-side) ---------------------------------------------------------------------
def describe_prompt(item: dict[str, Any]) -> str:
    if item["role"] == "place":
        ask = ("Describe this place for continuity: what kind of place it is, architecture, materials, colors, "
               "furniture or landscape, light and time of day.")
    else:
        ask = (f"This is {item['name']}. Describe them for continuity: apparent age, face, hair and facial hair, "
               "skin tone, build, and every piece of clothing and accessory with its color and material.")
    if item["description"]:
        ask += f" The user adds: {item['description']}"
    return ask


def portrait_prompt(item: dict[str, Any]) -> str:
    if item["role"] == "place":
        return (f"Wide establishing photograph of {item['description']}. No people. Photorealistic, natural light, "
                "cinematic composition, sharp detail.")
    return (f"Full-body photograph of {item['name']}: {item['description']}. Standing, facing the camera, whole body "
            "and face clearly visible, plain light grey studio background, soft even light, photorealistic.")


def _v2(film: Film) -> bool:
    """Films made since the shot director; earlier films keep the scene pipeline they were planned with."""
    return (film.settings or {}).get("director", 1) >= 2


def brief(film: Film) -> str:
    s = film.settings
    chars = [c for c in film.cast if c["role"] == "character"]
    place = next((c for c in film.cast if c["role"] == "place"), None)
    if _v2(film):
        return director.brief(idea=film.idea, title=film.title, seconds=s["seconds"], count=s["scene_count"],
                              chars=[(c["name"], c["notes"] or c["description"]) for c in chars],
                              place=(place["notes"] or place["description"]) if place else None,
                              scene_min=SCENE_MIN_S, scene_max=SCENE_MAX_S, problems=s.get("plan_problems"))
    lines = [f"Idea: {film.idea}"]
    if film.title:
        lines.append(f"Title: {film.title}")
    lines.append(f"Length: about {s['seconds']} seconds in {s['scene_count']} scenes. Each scene lasts "
                 f"{SCENE_MIN_S + 1} to {SCENE_MAX_S} seconds; the lengths add up to about {s['seconds']}.")
    if chars:
        lines.append("Characters (use exactly these names; nobody else has a speaking or main role):")
        lines += [f"- {c['name']}: {c['notes'] or c['description']}" for c in chars]
    else:
        lines.append("Characters: invent at most two and describe their look the same way in every scene.")
    if place:
        lines.append(f"Place: {place['notes'] or place['description']}. Every scene happens here, at the same time "
                     "of day.")
    else:
        lines.append("Place: choose ONE place that fits the idea; every scene happens there, at the same time of day. "
                     'Describe it in "setting" (English, 2 to 4 sentences): what kind of place, its architecture, '
                     "walls, windows, furniture or landscape, materials, colors, light and time of day.")
    lines.append(
        "Continuity: each scene is one continuous shot in that place, with no cuts, flashbacks or other places. "
        "Begin each first_frame with the shot size and angle (close-up, medium close-up, medium shot or wide shot) "
        "and vary them from scene to scene as a film would, mostly close and medium shots of the characters. Then "
        "say where in the place the shot is and what of the place is behind the characters, using the place's own "
        "details. In motion, the camera moves slowly and little (a gentle push-in, a slight pan or a steady hold) "
        "and never leaves the place.")
    setting = '' if place else '"setting": "the one place, described for a painter", '
    lines.append(
        'Reply with this JSON: {"title": "short title", "style": "one line: the film\'s look, e.g. lens, light, '
        f'color grade", {setting}"scenes": [{{"seconds": 5, "summary": "what happens, one sentence", '
        '"characters": ["Name"], "first_frame": "Medium shot, eye level: who is where in the place, their pose, '
        'what is behind them", "motion": "what moves and what is heard, in order"}]}. Write the title and each summary '
        "in the same language as the idea. Write style, setting, first_frame and motion in English.")
    return "\n".join(lines)


def _place(film: Film) -> dict[str, Any] | None:
    return next((c for c in film.cast if c["role"] == "place"), None)


def _place_line(place: dict[str, Any], limit: int = 400) -> str:
    """The place's notes cut at a sentence end, for prompts that must stay short."""
    text = " ".join((place.get("notes") or place.get("description") or "").split())
    if len(text) <= limit:
        return text
    cut = text[:limit]
    end = cut.rfind(". ")
    return cut[:end + 1] if end > 80 else cut.rsplit(" ", 1)[0] + "."


def scene_refs(film: Film, scene: dict[str, Any]) -> list[dict[str, Any]]:
    """Reference pictures for a scene's frame: the characters in it (in the scene's order), then the place. Not the
    place first: the edit model builds on its first picture, so with the place first every frame came out as that
    same wide view with the people pasted in (measured)."""
    place = _place(film)
    place = place if place and place.get("ref_media_id") else None
    room = MAX_REFS - (1 if place else 0)
    by_name = {c["name"].lower(): c for c in film.cast if c["role"] == "character" and c.get("ref_media_id")}
    chars = [by_name[n.lower()] for n in scene.get("characters", []) if n.lower() in by_name][:room]
    return chars + ([place] if place else [])


def frame_prompt(film: Film, scene: dict[str, Any], refs: list[dict[str, Any]]) -> str:
    style = film.settings.get("style") or "cinematic, photorealistic, natural film grain"
    parts = [f"Picture {i} shows the place." if r["role"] == "place" else f"Picture {i} shows {r['name']}."
             for i, r in enumerate(refs, 1)]
    at = next((i for i, r in enumerate(refs, 1) if r["role"] == "place"), None)
    if at:
        # The place first and short, the shot last: a long description of the room pulls the camera back to a
        # wide view of all of it (measured), while the shot text sets the framing.
        parts.append(f"The place: {_place_line(refs[at - 1], 240)} Keep it exactly as in picture {at}: the same "
                     "walls, windows, furniture, materials, colors and light. Do not invent another room.")
        parts.append(f"Create a new cinematic film frame, wide 16:9, in that place, seen from this shot's camera "
                     f"angle: {scene['first_frame']}")
    else:
        parts.append(f"Create a new cinematic film frame, wide 16:9: {scene['first_frame']}")
    for i, r in enumerate(refs, 1):
        if r["role"] != "place":
            parts.append(f"{r['name']} must look exactly like the person in picture {i}: the same face, hair, "
                         "skin, body and clothes.")
    parts.append(f"Look: {style}.")
    return " ".join(parts)


def motion_prompt(film: Film, scene: dict[str, Any]) -> str:
    """The scene's motion, anchored to the place so the video model doesn't pan or cut into somewhere new."""
    parts = [scene["motion"]]
    place = _place(film)
    if place:
        parts.append(f"One continuous shot; the setting stays the same: {_place_line(place, 240)}")
    if film.settings.get("style"):
        parts.append(f"{film.settings['style']}.")
    return " ".join(parts)


# ---- the storyboard ----------------------------------------------------------------------------------------------
def parse_storyboard(text: str, film: Film) -> tuple[str, str, str, list[dict[str, Any]]]:
    """(title, style, setting, scenes) from the director's reply; raises ValueError when it isn't a usable
    storyboard. ``setting`` is the place the director chose, when the user gave none."""
    t = re.sub(r"^```(?:json)?|```$", "", text.strip(), flags=re.M).strip()
    start, end = t.find("{"), t.rfind("}")
    if start < 0 or end <= start:
        raise ValueError("no JSON object in the reply")
    data = json.loads(t[start:end + 1])
    raw = data.get("scenes")
    if not isinstance(raw, list) or not raw:
        raise ValueError("no scenes")
    known = {c["name"].lower(): c["name"] for c in film.cast if c["role"] == "character"}
    scenes = []
    for item in raw[:12]:
        if not isinstance(item, dict):
            continue
        first, motion = str(item.get("first_frame") or "").strip(), str(item.get("motion") or "").strip()
        if not first or not motion:
            continue
        try:
            secs = float(item.get("seconds") or 5)
        except (TypeError, ValueError):
            secs = 5.0
        who = item.get("characters") if isinstance(item.get("characters"), list) else []
        names = [known.get(str(n).strip().lower(), str(n).strip()) for n in who if str(n).strip()][:4]
        scenes.append(new_scene(seconds=secs, summary=str(item.get("summary") or "").strip()[:500],
                                characters=names, first_frame=first[:1500], motion=motion[:1500]))
    if not scenes:
        raise ValueError("no complete scenes")
    return (str(data.get("title") or "").strip()[:200], str(data.get("style") or "").strip()[:300],
            str(data.get("setting") or "").strip()[:1200], scenes)


def new_scene(*, seconds: float, summary: str, characters: list[str], first_frame: str, motion: str) -> dict[str, Any]:
    return {"id": short_id(), "seconds": int(max(SCENE_MIN_S, min(SCENE_MAX_S, round(seconds)))), "summary": summary,
            "characters": characters, "first_frame": first_frame, "motion": motion, "seed": secrets.randbelow(2**31),
            "frame_job_id": None, "frame_media_id": None, "clip_job_id": None, "clip_media_id": None}


# ---- director 2: shots, helper pictures, checks -----------------------------------------------------------------
def shot_scene(shot: dict[str, Any], world: dict[str, Any]) -> dict[str, Any]:
    """A planned shot as a scene: its prompts are written from the shot's fields and the carried world state, and
    the shot itself is kept so the frame, its references and the checks can use it."""
    sc = new_scene(seconds=shot["seconds"], summary=shot["summary"] or shot["action"][:200],
                   characters=shot["characters"], first_frame=director.first_frame(shot, world),
                   motion=director.motion(shot, world))
    sc["shot"] = shot
    return sc


def _continues(film: Film, i: int) -> bool:
    """Shot i keeps the camera rolling from shot i-1: its first frame is that clip's last frame, not a new one."""
    sh = film.scenes[i].get("shot") or {}
    return i > 0 and sh.get("transition") == "continuous"


def face_prompt(c: dict[str, Any]) -> str:
    return (f"Picture 1 shows {c['name']}. Create a close-up portrait photograph of exactly this person: head and "
            "shoulders, three-quarter view, the same face, hair, skin, age and clothes, neutral expression, soft "
            "even light, plain dark background. Photorealistic, sharp detail.")


def plate_prompt(film: Film, place: dict[str, Any]) -> str:
    layout = (film.settings.get("world") or {}).get("layout")
    return ("Picture 1 shows a place. Create a photograph of the same place seen from the opposite direction: the "
            "camera now stands at the far side of picture 1 and looks back toward where picture 1 was taken from, "
            "showing the side of the place that picture 1 does not show. Keep the same architecture, materials, "
            "colors, furniture style, light and time of day. No people. Wide 16:9, photorealistic, cinematic."
            + (f" The place's layout: {layout}" if layout else ""))


def _helper(sess: Session, film: Film, item: dict[str, Any], key: str, prompt: str, size: tuple[int, int]) -> str:
    """A helper picture drawn once from ``item``'s own picture and kept on it (``<key>_media_id``): "done",
    "pending", or "none" when it could not be made (frames then use the plain picture)."""
    if item.get(f"{key}_media_id") is not None:
        return "done" if item[f"{key}_media_id"] else "none"
    j = _job(sess, item.get(f"{key}_job_id"))
    if j is None:
        item[f"{key}_job_id"] = _queue(sess, film, "scene_keyframe", FRAME_MODEL, {
            "prompt": prompt, "width": size[0], "height": size[1], "seed": film.settings["seed"]},
            [item["ref_media_id"]])
        changed(sess, film)
        return "pending"
    if j.status in JOB_DONE and j.result_media_ids:
        item[f"{key}_media_id"] = j.result_media_ids[0]
        _as_work(sess, j.result_media_ids[0])
        changed(sess, film)
        return "done"
    if j.status in JOB_BAD:
        item[f"{key}_media_id"] = ""
        changed(sess, film)
        return "none"
    return "pending"


def _as_work(sess: Session, media_id: str) -> None:
    """A picture the film made for itself (helper, check sheet, extracted frame): kept, but out of the gallery."""
    m = sess.get(Media, media_id)
    if m:
        m.role = "work"


def _work_picture(sess: Session, path: Path) -> Media:
    m = save_upload(sess, path.read_bytes(), path.name)
    m.role = "work"
    return m


def shot_refs(film: Film, sc: dict[str, Any]) -> list[tuple[str, str]]:
    """(media id, what it shows) for a shot's frame: a single character in a close shot by their close-up and
    their full picture; otherwise each character's picture; then the place, seen from the side the camera looks
    at. Characters first (see scene_refs)."""
    shot = sc["shot"]
    place = _place(film)
    plate: tuple[str, str] | None = None
    if place and place.get("ref_media_id"):
        if shot["view"] == "opposite" and place.get("opposite_media_id"):
            plate = (place["opposite_media_id"], "the place, seen from the side this shot looks at")
        else:
            plate = (place["ref_media_id"], "the place")
    by_name = {c["name"]: c for c in film.cast if c["role"] == "character" and c.get("ref_media_id")}
    who = [by_name[n] for n in shot["characters"] if n in by_name]
    refs: list[tuple[str, str]] = []
    if len(who) == 1 and shot["type"] in director.CLOSE and who[0].get("face_media_id"):
        refs = [(who[0]["face_media_id"], f"{who[0]['name']}'s face"), (who[0]["ref_media_id"], who[0]["name"])]
    else:
        refs = [(c["ref_media_id"], c["name"]) for c in who]
    room = MAX_REFS - (1 if plate else 0)
    return refs[:room] + ([plate] if plate else [])


def shot_frame_prompt(film: Film, sc: dict[str, Any], refs: list[tuple[str, str]]) -> str:
    style = film.settings.get("style") or "cinematic, photorealistic, natural film grain"
    parts = [f"Picture {i} shows {what}." for i, (_, what) in enumerate(refs, 1)]
    at = next((i for i, (_, what) in enumerate(refs, 1) if what.startswith("the place")), None)
    place = _place(film)
    if at and place:
        parts.append(f"The place: {_place_line(place, 240)} Keep it exactly as in picture {at}: the same walls, "
                     "windows, furniture, materials, colors and light. Do not invent another room.")
    parts.append(f"Create a new cinematic film frame, wide 16:9{', in that place' if at else ''}: {sc['first_frame']}")
    for name in dict.fromkeys(what.removesuffix("'s face") for _, what in refs if not what.startswith("the place")):
        pics = " and ".join(str(i) for i, (_, w) in enumerate(refs, 1) if w.removesuffix("'s face") == name)
        parts.append(f"{name} must look exactly like the person in picture {pics}: the same face, hair, skin, "
                     "body and clothes.")
    parts.append(f"Look: {style}.")
    return " ".join(parts)


def _prev_frame(film: Film, i: int) -> Path | None:
    for sc in reversed(film.scenes[:i]):
        if sc.get("frame_media_id") and sc.get("frame_path"):
            return safe_path(sc["frame_path"])
    return None


def _frames_v2(sess: Session, film: Film) -> None:
    pending = False
    place = _place(film)
    shots = [sc.get("shot") or {} for sc in film.scenes]
    helpers: dict[str, str] = {}
    if place and place.get("ref_media_id") and any(s.get("view") == "opposite" for s in shots):
        helpers["place"] = _helper(sess, film, place, "opposite", plate_prompt(film, place), (FRAME_W, FRAME_H))
    close = {n for s in shots if s.get("type") in director.CLOSE and len(s.get("characters", [])) == 1
             for n in s["characters"]}
    for c in film.cast:
        if c["role"] == "character" and c["name"] in close and c.get("ref_media_id"):
            helpers[c["name"]] = _helper(sess, film, c, "face", face_prompt(c), (1024, 1024))
    drawing = "pending" in helpers.values()
    for i, sc in enumerate(film.scenes):
        if _continues(film, i):
            sc["frame_from"] = "previous"
            continue
        if sc.get("frame_media_id"):
            continue
        shot = sc["shot"]
        waits = [helpers.get(n) for n in [*shot["characters"], "place"] if helpers.get(n) == "pending"]
        if waits:
            pending = True
            continue
        j = _job(sess, sc.get("frame_job_id"))
        if j is None:
            refs = shot_refs(film, sc)
            if refs:
                sc["frame_job_id"] = _queue(sess, film, "scene_keyframe", FRAME_MODEL, {
                    "prompt": shot_frame_prompt(film, sc, refs), "seed": sc["seed"]}, [r[0] for r in refs])
            else:
                style = film.settings.get("style") or "cinematic, photorealistic"
                sc["frame_job_id"] = _queue(sess, film, "text_to_image", PORTRAIT_MODEL, {
                    "prompt": f"Cinematic film frame, wide 16:9: {sc['first_frame']} Look: {style}.",
                    "width": FRAME_W, "height": FRAME_H, "seed": sc["seed"]})
            sc["frame_refs"] = [list(r) for r in refs]
            changed(sess, film)
            pending = drawing = True
        elif j.status in JOB_DONE and j.result_media_ids:
            sc["frame_media_id"] = j.result_media_ids[0]
            m = sess.get(Media, sc["frame_media_id"])
            sc["frame_path"] = m.rel_path if m else None
            changed(sess, film)
        elif j.status in JOB_BAD:
            return _fail(sess, film, "framing", f"Shot {i + 1}'s frame failed: {j.error_message or j.status}")
        else:
            pending = drawing = True
    # Checks only once nothing is being drawn, so the image model and the checker each load once per round.
    if not drawing and film.settings.get("checks"):
        for i, sc in enumerate(film.scenes):
            if sc.get("frame_media_id") and not _continues(film, i) and sc.get("frame_qc") is None:
                pending = _check_frame(sess, film, i, sc) or pending
    if not pending:
        film.status = "frames"  # the user looks at the frames before the (slow) videos are made
        changed(sess, film)


def _check_frame(sess: Session, film: Film, i: int, sc: dict[str, Any]) -> bool:
    """Queue or read one frame's check; draw the frame again (new seed) when it fails and tries are left. Returns
    True while something is still to happen."""
    j = _job(sess, sc.get("frame_check_job_id"))
    if j is None:
        refs = [tuple(r) for r in sc.get("frame_refs") or []]
        paths = [safe_path(sess.get(Media, mid).rel_path) for mid, _ in refs if sess.get(Media, mid)]
        tmp = safe_path(sc["frame_path"]).with_name(f"sheet_{sc['id']}_{sc.get('frame_tries', 0)}.png")
        sheet = _work_picture(sess, shotcheck.sheet([*paths, safe_path(sc["frame_path"])], tmp))
        tmp.unlink(missing_ok=True)
        sc["frame_check_job_id"] = _queue(sess, film, "shot_check", DIRECTOR, {
            "prompt": director.frame_check_prompt(sc["shot"], [w for _, w in refs]), "seed": 0}, [sheet.id])
        changed(sess, film)
        return True
    if j.status not in JOB_DONE and j.status not in JOB_BAD:
        return True
    s = director.scores(j.output_text or "") if j.status in JOB_DONE else {}
    prev = _prev_frame(film, i)
    same = bool(prev and prev.exists() and shotcheck.similar(prev, safe_path(sc["frame_path"])))
    ok = director.frame_ok(s) and not same
    tries = sc.get("frame_tries", 0) + 1
    qc = {"ok": ok, "scores": s, "same_as_previous": same, "tries": tries,
          "checked": j.status in JOB_DONE}
    if not ok and tries < MAX_FRAME_TRIES:
        sc.setdefault("frame_attempts", []).append({"media_id": sc["frame_media_id"], **qc})
        sc.update(frame_job_id=None, frame_media_id=None, frame_path=None, frame_check_job_id=None, frame_qc=None,
                  frame_tries=tries, seed=secrets.randbelow(2**31))
        changed(sess, film)
        return True
    sc["frame_qc"] = qc
    changed(sess, film)
    return False


def _videos_v2(sess: Session, film: Film) -> None:
    pending = False
    rolling = False
    model = VIDEO_MODELS.get(film.settings.get("quality", "fast"), "ltx-2.5")
    checks = bool(film.settings.get("checks"))
    for i, sc in enumerate(film.scenes):
        if sc.get("clip_media_id"):
            continue
        if not sc.get("frame_media_id"):
            prev = film.scenes[i - 1] if i else None
            accepted = prev and prev.get("clip_media_id") and (prev.get("clip_qc") is not None or not checks)
            if _continues(film, i) and accepted:
                src = sess.get(Media, prev["clip_media_id"])
                tmp = safe_path(src.rel_path).with_name(f"last_{sc['id']}.png")
                from studio.extend import last_frame
                frame = _work_picture(sess, last_frame(safe_path(src.rel_path), tmp, src.width or FRAME_W,
                                                       src.height or FRAME_H))
                tmp.unlink(missing_ok=True)
                sc.update(frame_media_id=frame.id, frame_path=frame.rel_path)
                changed(sess, film)
            else:
                pending = True
                continue
        j = _job(sess, sc.get("clip_job_id"))
        if j is None:
            sc["clip_job_id"] = _queue(sess, film, "image_to_video", model, {
                "prompt": motion_prompt(film, sc), "frames": frames_for(sc["seconds"]), "seed": sc["seed"]},
                [sc["frame_media_id"]], preset=film.settings.get("size", "balanced"))
            changed(sess, film)
            pending = rolling = True
        elif j.status in JOB_DONE and j.result_media_ids:
            sc["clip_media_id"] = j.result_media_ids[0]
            changed(sess, film)
        elif j.status in JOB_BAD:
            return _fail(sess, film, "filming", f"Shot {i + 1}'s video failed: {j.error_message or j.status}")
        else:
            pending = rolling = True
    if checks and not rolling:  # check clips once the video model is idle for this film
        for i, sc in enumerate(film.scenes):
            if sc.get("clip_media_id") and sc.get("clip_qc") is None:
                pending = _check_clip(sess, film, i, sc) or pending
    if not pending and all(sc.get("clip_media_id") for sc in film.scenes):
        film.status = "assembling"
        changed(sess, film)


def _check_clip(sess: Session, film: Film, i: int, sc: dict[str, Any]) -> bool:
    j = _job(sess, sc.get("clip_check_job_id"))
    clip = sess.get(Media, sc["clip_media_id"])
    if j is None:
        path = safe_path(clip.rel_path)
        sc["clip_motion"] = shotcheck.motion_energy(path)
        tmp = path.with_name(f"grid_{sc['id']}_{sc.get('clip_tries', 0)}.png")
        grid = _work_picture(sess, shotcheck.grid(path, tmp))
        tmp.unlink(missing_ok=True)
        sc["clip_check_job_id"] = _queue(sess, film, "shot_check", DIRECTOR, {
            "prompt": director.clip_check_prompt(sc["shot"]), "seed": 0}, [grid.id])
        changed(sess, film)
        return True
    if j.status not in JOB_DONE and j.status not in JOB_BAD:
        return True
    s = director.scores(j.output_text or "") if j.status in JOB_DONE else {}
    ok = director.clip_ok(s, sc.get("clip_motion"), (sc.get("shot") or {}).get("type"))
    tries = sc.get("clip_tries", 0) + 1
    qc = {"ok": ok, "scores": s, "motion": sc.get("clip_motion"), "tries": tries, "checked": j.status in JOB_DONE,
          "shot_type": (sc.get("shot") or {}).get("type")}
    if not ok and tries < MAX_CLIP_TRIES:
        sc.setdefault("clip_attempts", []).append({"media_id": sc["clip_media_id"], **qc})
        sc.update(clip_job_id=None, clip_media_id=None, clip_check_job_id=None, clip_qc=None, clip_tries=tries,
                  seed=secrets.randbelow(2**31))
        _reset_followers(film, i)
        changed(sess, film)
        return True
    sc["clip_qc"] = qc
    changed(sess, film)
    return False


def _reset_followers(film: Film, i: int) -> None:
    """Shots that continue from shot i's clip start from its last frame: when that clip is made again, so are they."""
    for k in range(i + 1, len(film.scenes)):
        if not _continues(film, k):
            break
        film.scenes[k].update(frame_media_id=None, frame_path=None, clip_job_id=None, clip_media_id=None,
                              clip_check_job_id=None, clip_qc=None)


# ---- moving a film along -----------------------------------------------------------------------------------------
def _job(sess: Session, job_id: str | None) -> Job | None:
    return sess.get(Job, job_id) if job_id else None


def _queue(sess: Session, film: Film, task: str, model_id: str, params: dict[str, Any],
           inputs: list[str] | None = None, preset: str | None = None) -> str:
    # device_id None: the film's own steps don't each send a "ready" notification to the phone.
    job, _ = enqueue(sess, device_id=None, task=task, model_id=model_id, params=params, preset=preset,
                     input_media_ids=inputs or [])
    return job.id


def _fail(sess: Session, film: Film, stage: str, message: str) -> None:
    film.status, film.error = "failed", message[:1000]
    film.settings["failed_stage"] = stage
    changed(sess, film)


def advance(sess: Session, film: Film) -> bool:
    """Queue whatever the film needs next. Returns True when its clips are ready to be joined (the caller runs
    ``assemble`` outside the database session, then ``finish_assembly``)."""
    try:
        if film.status == "planning":
            _plan(sess, film)
        elif film.status == "framing":
            (_frames_v2 if _v2(film) else _frames)(sess, film)
        elif film.status == "filming":
            (_videos_v2 if _v2(film) else _videos)(sess, film)
        return film.status == "assembling"
    except QueueError as e:  # a reference picture was deleted, a model removed, ...
        _fail(sess, film, film.status, f"{e.code}: {e}")
        return False


def _plan(sess: Session, film: Film) -> None:
    waiting = False
    for c in film.cast:
        if not c.get("ref_media_id"):  # no picture: draw one from the description
            j = _job(sess, c.get("portrait_job_id"))
            if j is None:
                c["portrait_job_id"] = _queue(sess, film, "text_to_image", PORTRAIT_MODEL, {
                    "prompt": portrait_prompt(c), "width": 1664 if c["role"] == "place" else 1104,
                    "height": 928 if c["role"] == "place" else 1472, "seed": film.settings["seed"]})
                changed(sess, film)
                waiting = True
            elif j.status in JOB_DONE and j.result_media_ids:
                c["ref_media_id"] = j.result_media_ids[0]
                changed(sess, film)
            elif j.status in JOB_BAD:
                return _fail(sess, film, "planning", f"Could not draw {c['name']}: {j.error_message or j.status}")
            else:
                waiting = True
        if c.get("notes") is None:  # the user's picture: the director writes continuity notes
            j = _job(sess, c.get("describe_job_id"))
            if j is None:
                c["describe_job_id"] = _queue(sess, film, "describe_image", DIRECTOR,
                                              {"prompt": describe_prompt(c)}, [c["ref_media_id"]])
                changed(sess, film)
                waiting = True
            elif j.status in JOB_DONE:
                c["notes"] = (j.output_text or "").strip()[:1200] or c["description"]
                changed(sess, film)
            elif j.status in JOB_BAD:
                return _fail(sess, film, "planning", f"Could not read the picture of {c['name']}: "
                                                     f"{j.error_message or j.status}")
            else:
                waiting = True
    if waiting:
        return
    if film.scenes:  # the storyboard is read and the place it chose is drawn
        film.status = "review"
        changed(sess, film)
        return
    j = _job(sess, film.storyboard_job_id)
    if j is None:
        film.storyboard_job_id = _queue(sess, film, "shot_plan" if _v2(film) else "storyboard", DIRECTOR,
                                        {"prompt": brief(film), "seed": film.settings["seed"]})
        changed(sess, film)
    elif j.status in JOB_DONE:
        if prompts.blocked(j.output_text or ""):  # the director refused by the fixed rule
            return _fail(sess, film, "planning", prompts.MESSAGE)
        try:
            if _v2(film):
                plan = director.parse(j.output_text or "", [c["name"] for c in film.cast if c["role"] == "character"],
                                      film.settings["scene_count"])
                problems = director.review(plan["shots"])
                if problems and not film.settings.get("plan_problems"):  # once more, with what was wrong
                    film.settings["plan_problems"] = problems
                    film.settings["seed"] = secrets.randbelow(2**31)
                    film.storyboard_job_id = None
                    changed(sess, film)
                    return
                film.settings["plan_notes"] = problems + director.carry(plan["world"], plan["shots"])
                film.settings["world"] = plan["world"]
                title, style, setting = plan["title"], plan["style"], plan["setting"]
                scenes = [shot_scene(s, plan["world"]) for s in plan["shots"]]
            else:
                title, style, setting, scenes = parse_storyboard(j.output_text or "", film)
        except (ValueError, json.JSONDecodeError) as e:
            tries = film.settings.get("storyboard_tries", 0) + 1
            film.settings["storyboard_tries"] = tries
            if tries >= 3:
                return _fail(sess, film, "planning", f"The director's storyboard could not be read ({e}). "
                                                     "Try again, or shorten the idea.")
            film.settings["seed"] = secrets.randbelow(2**31)  # write it again
            film.storyboard_job_id = None
            changed(sess, film)
            return
        if any(scene_blocked(s) for s in scenes):
            return _fail(sess, film, "planning", prompts.MESSAGE)
        film.title = film.title or title
        film.settings["style"] = style
        film.scenes = scenes
        if _place(film) is None:
            # No place from the user: draw the one the director chose (next pass), so every scene's frame is
            # built on the same picture of it instead of each inventing its own.
            setting = setting or f"The setting of this story: {film.idea}"
            film.cast.append({"id": short_id(), "role": "place", "name": "place", "description": setting,
                              "media_ids": [], "ref_media_id": None, "notes": setting, "auto": True})
        else:
            film.status = "review"
        changed(sess, film)
    elif j.status in JOB_BAD:
        _fail(sess, film, "planning", f"The storyboard was not written: {j.error_message or j.status}")


def _frames(sess: Session, film: Film) -> None:
    pending = False
    for sc in film.scenes:
        if sc.get("frame_media_id"):
            continue
        j = _job(sess, sc.get("frame_job_id"))
        if j is None:
            refs = scene_refs(film, sc)
            if refs:
                sc["frame_job_id"] = _queue(sess, film, "scene_keyframe", FRAME_MODEL, {
                    "prompt": frame_prompt(film, sc, refs), "seed": sc["seed"]}, [r["ref_media_id"] for r in refs])
            else:  # nobody and nowhere to keep: draw the frame from words alone
                style = film.settings.get("style") or "cinematic, photorealistic"
                sc["frame_job_id"] = _queue(sess, film, "text_to_image", PORTRAIT_MODEL, {
                    "prompt": f"Cinematic film frame, wide 16:9: {sc['first_frame']} Look: {style}.",
                    "width": FRAME_W, "height": FRAME_H, "seed": sc["seed"]})
            changed(sess, film)
            pending = True
        elif j.status in JOB_DONE and j.result_media_ids:
            sc["frame_media_id"] = j.result_media_ids[0]
            changed(sess, film)
        elif j.status in JOB_BAD:
            return _fail(sess, film, "framing", f"Scene {film.scenes.index(sc) + 1}'s frame failed: "
                                                f"{j.error_message or j.status}")
        else:
            pending = True
    if not pending:
        film.status = "frames"  # the user looks at the frames before the (slow) videos are made
        changed(sess, film)


def _videos(sess: Session, film: Film) -> None:
    pending = False
    model = VIDEO_MODELS.get(film.settings.get("quality", "fast"), "ltx-2.5")
    for i, sc in enumerate(film.scenes):
        if sc.get("clip_media_id"):
            continue
        j = _job(sess, sc.get("clip_job_id"))
        if j is None:
            sc["clip_job_id"] = _queue(sess, film, "image_to_video", model, {
                "prompt": motion_prompt(film, sc), "frames": frames_for(sc["seconds"]), "seed": sc["seed"]},
                [sc["frame_media_id"]], preset=film.settings.get("size", "balanced"))
            changed(sess, film)
            pending = True
        elif j.status in JOB_DONE and j.result_media_ids:
            sc["clip_media_id"] = j.result_media_ids[0]
            changed(sess, film)
        elif j.status in JOB_BAD:
            return _fail(sess, film, "filming", f"Scene {i + 1}'s video failed: {j.error_message or j.status}")
        else:
            pending = True
    if not pending:
        film.status = "assembling"
        changed(sess, film)


# ---- what the user does ------------------------------------------------------------------------------------------
def _require(film: Film, *states: str) -> None:
    if film.status not in states:
        raise FilmError("wrong_state", f"The film is {film.status}; this needs it to be {' or '.join(states)}.")


def edit(sess: Session, film: Film, *, title: str | None, scenes: list[dict[str, Any]] | None) -> Film:
    _require(film, "review")
    if title is not None:
        film.title = title.strip()[:200]
    if scenes is not None:
        old = {s["id"]: s for s in film.scenes}
        out = []
        for s in scenes:
            base = old.get(s.get("id") or "") or new_scene(seconds=5, summary="", characters=[], first_frame="",
                                                           motion="")
            merged = {**base, **{k: s[k] for k in ("summary", "characters", "first_frame", "motion") if k in s}}
            if "seconds" in s:
                merged["seconds"] = int(max(SCENE_MIN_S, min(SCENE_MAX_S, round(float(s["seconds"])))))
            if not str(merged["first_frame"]).strip() or not str(merged["motion"]).strip():
                raise FilmError("scene_incomplete", "Every scene needs its opening picture and what happens.", 422)
            if scene_blocked(merged):
                raise FilmError("blocked", prompts.MESSAGE, 422)
            out.append(merged)
        if not out:
            raise FilmError("no_scenes", "A film needs at least one scene.", 422)
        film.scenes = out
    changed(sess, film)
    return film


def rewrite(sess: Session, film: Film) -> Film:
    """A new storyboard from the same idea and cast."""
    _require(film, "review", "failed")
    film.status, film.error, film.storyboard_job_id, film.scenes = "planning", None, None, []
    film.cast = [c for c in film.cast if not c.get("auto")]  # the new storyboard chooses its own place
    film.settings.update(seed=secrets.randbelow(2**31), storyboard_tries=0)
    changed(sess, film)
    return film


def approve_storyboard(sess: Session, film: Film) -> Film:
    _require(film, "review")
    film.status = "framing"
    changed(sess, film)
    return film


def approve_frames(sess: Session, film: Film) -> Film:
    _require(film, "frames")
    film.status = "filming"
    changed(sess, film)
    return film


def redo(sess: Session, film: Film, scene_id: str, part: str) -> Film:
    """Make one scene's frame (and so its video) or only its video again, with a new seed."""
    sc = next((s for s in film.scenes if s["id"] == scene_id), None)
    if sc is None:
        raise FilmError("not_found", "No such scene.", 404)
    fresh = {"clip_job_id": None, "clip_media_id": None, "clip_check_job_id": None, "clip_qc": None, "clip_tries": 0}
    if part == "frame":
        _require(film, "frames", "completed")
        sc.update(frame_job_id=None, frame_media_id=None, frame_path=None, frame_check_job_id=None, frame_qc=None,
                  frame_tries=0, seed=secrets.randbelow(2**31), **fresh)
        film.status = "framing"
    else:
        _require(film, "completed")
        sc.update(seed=secrets.randbelow(2**31), **fresh)
        film.status = "filming"
    _reset_followers(film, film.scenes.index(sc))  # shots continuing from this one start from its new last frame
    if film.final_media_id:
        film.settings.setdefault("earlier_cuts", []).append(film.final_media_id)
        film.final_media_id = None
    changed(sess, film)
    return film


def retry(sess: Session, film: Film) -> Film:
    """After a failure, run the failed step again; everything already made is kept."""
    _require(film, "failed")
    stage = film.settings.get("failed_stage") or "planning"
    for c in film.cast:
        for key in ("portrait_job_id", "describe_job_id"):
            j = _job(sess, c.get(key))
            if j and j.status in JOB_BAD:
                c[key] = None
    j = _job(sess, film.storyboard_job_id)
    if j and j.status in JOB_BAD:
        film.storyboard_job_id = None
    for item in film.cast:
        for key in ("face", "opposite"):  # a helper picture that failed is tried again
            if item.get(f"{key}_media_id") == "":
                item[f"{key}_media_id"] = item[f"{key}_job_id"] = None
    for sc in film.scenes:
        for key in ("frame_job_id", "clip_job_id"):
            j = _job(sess, sc.get(key))
            if j and j.status in JOB_BAD:
                sc[key] = None
    film.status, film.error = stage, None
    changed(sess, film)
    return film


def job_ids(film: Film) -> list[str]:
    ids = [film.storyboard_job_id] + [c.get(k) for c in film.cast
                                      for k in ("portrait_job_id", "describe_job_id", "face_job_id", "opposite_job_id")]
    ids += [s.get(k) for s in film.scenes
            for k in ("frame_job_id", "clip_job_id", "frame_check_job_id", "clip_check_job_id")]
    return [i for i in ids if i]


def cancel(sess: Session, film: Film) -> Film:
    if film.status in DONE:
        raise FilmError("wrong_state", f"The film is already {film.status}.")
    for jid in job_ids(film):
        j = sess.get(Job, jid)
        if j and j.status not in ("completed", *JOB_BAD):
            request_cancel(sess, jid)
    film.status = "cancelled"
    changed(sess, film)
    return film


# ---- joining the clips -------------------------------------------------------------------------------------------
def clip_paths(sess: Session, film: Film) -> list[tuple[str, str]]:
    """(media id, stored relative path) of each scene's clip, in order."""
    out = []
    for sc in film.scenes:
        m = sess.get(Media, sc.get("clip_media_id") or "")
        if not m or m.deleted_at:
            raise FilmError("clip_missing", "A scene's video was deleted; redo that scene.")
        out.append((m.id, m.rel_path))
    return out


def assemble(clips: list[Path], dest: Path, fade_in: float = 0.6, fade_out: float = 1.2) -> dict[str, Any]:
    """Join the clips in order at the first clip's size and 24 fps, with sound (silence where a clip has none),
    fading in from and out to black."""
    infos = [ffprobe(c) for c in clips]
    w, h = infos[0]["width"], infos[0]["height"]
    total = sum(i["duration_s"] for i in infos)
    inputs: list[str] = []
    for c in clips:
        inputs += ["-i", str(c)]
    parts, pairs, n = [], [], len(clips)
    for k, info in enumerate(infos):
        parts.append(f"[{k}:v]scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},fps={FPS},"
                     f"setsar=1,format=yuv420p[v{k}]")
        if info["audio_codec"]:
            parts.append(f"[{k}:a]aresample=48000,aformat=channel_layouts=stereo,apad,"
                         f"atrim=0:{info['duration_s']:.3f}[a{k}]")
        else:
            inputs += ["-f", "lavfi", "-t", f"{info['duration_s']:.3f}", "-i", "anullsrc=r=48000:cl=stereo"]
            parts.append(f"[{n}:a]anull[a{k}]")
            n += 1
        pairs.append(f"[v{k}][a{k}]")
    out_start = max(0.0, total - fade_out)
    parts.append(f"{''.join(pairs)}concat=n={len(clips)}:v=1:a=1[vc][ac]")
    parts.append(f"[vc]fade=t=in:st=0:d={fade_in},fade=t=out:st={out_start:.3f}:d={fade_out}[v]")
    parts.append(f"[ac]afade=t=in:st=0:d={fade_in},afade=t=out:st={out_start:.3f}:d={fade_out}[a]")
    venc = ["-c:v", "h264_nvenc", "-preset", "p6", "-cq", "18"] if has_nvenc() else ["-c:v", "libx264", "-crf", "17"]
    subprocess.run(["ffmpeg", "-y", "-hide_banner", "-v", "error", *inputs, "-filter_complex", ";".join(parts),
                    "-map", "[v]", "-map", "[a]", *venc, "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k",
                    "-movflags", "+faststart", str(dest)], check=True, timeout=1800)
    return ffprobe(dest)


def finish_assembly(sess: Session, film: Film, joined: Path, clip_ids: list[str]) -> Media:
    from studio.media import ingest_output

    model = VIDEO_MODELS.get(film.settings.get("quality", "fast"), "ltx-2.5")
    m = ingest_output(sess, joined, "video", job_id=None, model_id=model, prompt=film.title or film.idea,
                      source_media_ids=clip_ids,
                      meta={"task": "film", "film_id": film.id, "title": film.title, "scenes": len(film.scenes)})
    m.title = (film.title or "")[:200] or None
    film.final_media_id, film.status, film.error = m.id, "completed", None
    changed(sess, film)
    return m


# ---- reading -----------------------------------------------------------------------------------------------------
def _qc(qc: dict[str, Any] | None) -> dict[str, Any] | None:
    if not qc:
        return None
    raw = qc.get("scores") or {}
    flat = {k: v for k, v in raw.items() if isinstance(v, int) and not isinstance(v, bool)}
    for who, v in (raw.get("identity") if isinstance(raw.get("identity"), dict) else {}).items():
        flat[f"identity: {who}"] = v
    return {"ok": bool(qc.get("ok")), "checked": bool(qc.get("checked")), "tries": int(qc.get("tries") or 0),
            "scores": flat, "note": str(raw.get("problems") or "")[:300] or None,
            "same_as_previous": bool(qc.get("same_as_previous")), "motion": qc.get("motion"),
            "still": qc.get("motion") is not None and qc["motion"] < director.still_floor(qc.get("shot_type"))}


def _shot_fields(sc: dict[str, Any]) -> dict[str, Any]:
    shot = sc.get("shot")
    if not shot:
        return {"shot": None, "purpose": None, "transition": None, "frame_from": None,
                "frame_check": None, "clip_check": None}
    return {"shot": director.label(shot), "purpose": shot.get("purpose") or None, "transition": shot["transition"],
            "frame_from": sc.get("frame_from"), "frame_check": _qc(sc.get("frame_qc")),
            "clip_check": _qc(sc.get("clip_qc"))}


def _state(j: Job | None, done: bool) -> str:
    if done:
        return "done"
    if j is None:
        return "waiting"
    if j.status in JOB_BAD:
        return "failed"
    return "queued" if j.status == "queued" else "working"


def film_dict(sess: Session, film: Film) -> dict[str, Any]:
    jobs = {j.id: j for j in sess.scalars(select(Job).where(Job.id.in_(job_ids(film))))} if job_ids(film) else {}
    t = 0.0
    scenes = []
    for sc in film.scenes:
        fj, cj = jobs.get(sc.get("frame_job_id") or ""), jobs.get(sc.get("clip_job_id") or "")
        scenes.append({
            "id": sc["id"], "seconds": sc["seconds"], "start_s": round(t, 2), "end_s": round(t + sc["seconds"], 2),
            "summary": sc["summary"], "characters": sc["characters"], "first_frame": sc["first_frame"],
            "motion": sc["motion"], "frame_media_id": sc.get("frame_media_id"),
            "clip_media_id": sc.get("clip_media_id"),
            "frame_state": _state(fj, bool(sc.get("frame_media_id"))),
            "clip_state": _state(cj, bool(sc.get("clip_media_id"))),
            "job_id": (cj or fj).id if (cj or fj) and not (sc.get("clip_media_id")) else None,
            **_shot_fields(sc),
        })
        t += sc["seconds"]
    cast = []
    for c in film.cast:
        j = jobs.get(c.get("portrait_job_id") or "") or jobs.get(c.get("describe_job_id") or "")
        cast.append({"id": c["id"], "role": c["role"], "name": c["name"], "description": c["description"],
                     "media_ids": c["media_ids"], "ref_media_id": c.get("ref_media_id"), "notes": c.get("notes"),
                     "state": "done" if c.get("notes") is not None and c.get("ref_media_id") else _state(j, False)})
    steps = len(film.cast) + 1 + 2 * len(film.scenes)
    done = sum(c["state"] == "done" for c in cast) + (1 if film.scenes else 0)
    done += sum(s["frame_state"] == "done" for s in scenes) + sum(s["clip_state"] == "done" for s in scenes)
    return {
        "id": film.id, "title": film.title, "idea": film.idea, "status": film.status,
        "seconds": film.settings.get("seconds"), "scene_count": film.settings.get("scene_count"),
        "quality": film.settings.get("quality"), "size": film.settings.get("size"),
        "style": film.settings.get("style"), "cast": cast, "scenes": scenes,
        "total_s": round(t, 2), "progress": {"done": done, "total": steps},
        "final_media_id": film.final_media_id, "earlier_cuts": film.settings.get("earlier_cuts", []),
        "error": film.error, "storyboard_job_id": film.storyboard_job_id,
        "director": film.settings.get("director", 1), "plan_notes": film.settings.get("plan_notes", []),
        "created_at": film.created_at.isoformat(), "updated_at": film.updated_at.isoformat(),
    }
