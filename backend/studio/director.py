"""The film director's plan: camera shots instead of free-text scenes, and a world state carried from shot to shot.

Measured on the first film pipeline: free-text scenes, each written and drawn on its own, repeated the same framing,
lost who was holding what and moved the room around. The director model now only *decides* (what each shot is for,
its camera and the action); this module keeps continuity, in code:

* a plan is ``world`` (the room's layout and light, which character keeps which side of the frame, where everyone
  starts) plus ``shots``;
* every shot names its type, angle, lens, camera move, ``view`` (the room's main side, as in the place picture, or
  the opposite side), ``transition`` from the shot before, the characters, one action and each character's start
  and end state (where, facing, holding, emotion);
* ``carry`` runs the shots in order: a shot starts where the previous one ended (unless it is a time jump), and an
  object stays in someone's hand until a shot's end state hands it on;
* ``first_frame`` and ``motion`` are written from those fields, with fixed screen sides and eyelines (the
  180-degree rule: the ``axis.left`` character is always on the left of the frame and looks right);
* ``review`` lists what a plan gets wrong (no establishing shot, a repeated set-up, one framing everywhere), so the
  director is asked once more with those problems spelled out.
"""

from __future__ import annotations

import json
import re
from typing import Any

SHOT_TYPES: dict[str, tuple[str, int]] = {   # type: (how it is written, default lens in mm)
    "establishing": ("Establishing wide shot", 24),
    "wide": ("Wide shot", 28),
    "two_shot": ("Medium two-shot", 35),
    "medium": ("Medium shot", 40),
    "over_shoulder": ("Over-the-shoulder shot", 50),
    "close_up": ("Close-up", 85),
    "extreme_close_up": ("Extreme close-up", 100),
    "insert": ("Insert shot", 100),
}
# What each shot size must put in the frame, in words the frame model follows (it tends toward medium framing when
# only the shot's name is given: measured on the first director 2 film, framing scored 3/5 on 5 of 6 frames).
FRAMING = {
    "establishing": "the whole room is visible from wall to wall, the people small within it",
    "wide": "the people are seen head to toe with plenty of the room around them",
    "two_shot": "both people are seen from the waist up, side by side in the frame",
    "medium": "the person is seen from the waist up",
    "over_shoulder": "one person's shoulder and the back of their head fill one edge, the other person faces the "
                     "camera from the chest up",
    "close_up": "the face fills most of the frame: head and the top of the shoulders only",
    "extreme_close_up": "only the detail fills the whole frame (the eyes, the hands or the object), nothing else",
    "insert": "only the object fills the whole frame, seen up close",
}
ANGLES = {"eye_level": "at eye level", "low": "from a low angle, looking up", "high": "from a high angle, looking down"}
MOVES = {
    "static": "The camera holds perfectly still.",
    "push_in": "The camera pushes in slowly.",
    "pull_out": "The camera pulls back slowly.",
    "pan_left": "The camera pans left to follow the action.",
    "pan_right": "The camera pans right to follow the action.",
    "tilt_up": "The camera tilts up.",
    "tilt_down": "The camera tilts down.",
    "track": "The camera tracks sideways alongside the action.",
    "follow": "The camera follows the moving character.",
    "handheld": "Slight handheld camera, steady.",
}
VIEWS = ("main", "opposite")
TRANSITIONS = ("cut", "continuous", "match_cut", "time_jump")
STATE_KEYS = ("where", "facing", "holding", "emotion")
CLOSE = {"close_up", "extreme_close_up", "insert", "over_shoulder"}
NOTHING = {"", "nothing", "none", "empty", "empty hands", "nothing in hand", "no", "-"}
CALM_MOTION = ("No other movement: no idle swaying, no repeated head turns, no random hand gestures, no lip "
               "movement unless someone speaks, no zoom or camera move beyond the one described.")
# Mean luma change between frames (0-255, ffmpeg signalstats YDIF at 320 px) below which a clip is a still picture
# with a little shimmer, not a shot. Measured on 18 LTX-2.5 clips of one story (three films): 0.46 to 1.82; a retaken
# medium entrance went from 0.50 to 0.90. Wide shots move less on screen (the people are small), so their floor is
# lower. Few clips: revisit as more films are measured.
STILL_CLIP = 0.6
STILL_CLIP_WIDE = 0.4
WIDE = {"establishing", "wide"}


def _word(value: Any, allowed: dict[str, Any] | tuple[str, ...], default: str) -> str:
    v = re.sub(r"[\s-]+", "_", str(value or "").strip().lower())
    aliases = {"ots": "over_shoulder", "over_the_shoulder": "over_shoulder", "closeup": "close_up",
               "ecu": "extreme_close_up", "cu": "close_up", "ws": "wide", "ms": "medium", "two": "two_shot",
               "eye": "eye_level", "dolly_in": "push_in", "dolly_out": "pull_out", "zoom_in": "push_in",
               "zoom_out": "pull_out", "still": "static", "hold": "static", "tracking": "track",
               "cut_on_action": "match_cut", "match_on_action": "match_cut", "time_cut": "time_jump",
               "main_side": "main", "reverse": "opposite", "reverse_angle": "opposite", "opposite_side": "opposite"}
    v = aliases.get(v, v)
    return v if v in allowed else default


def _text(value: Any, limit: int = 400) -> str:
    return " ".join(str(value or "").split())[:limit]


def _state(raw: Any) -> dict[str, str]:
    raw = raw if isinstance(raw, dict) else {}
    return {k: _text(raw.get(k), 160) for k in STATE_KEYS if _text(raw.get(k), 160)}


def _states(raw: Any, names: dict[str, str]) -> dict[str, dict[str, str]]:
    out: dict[str, dict[str, str]] = {}
    for who, st in (raw.items() if isinstance(raw, dict) else []):
        name = names.get(str(who).strip().lower())
        if name:
            out[name] = _state(st)
    return out


# ---- the director's brief and reply ------------------------------------------------------------------------------
MAX_CHARS = 4000  # a job prompt's limit (studio.inference.templates.MAX_PROMPT_CHARS; a test keeps them equal)


def brief(*, idea: str, title: str, seconds: int, count: int, chars: list[tuple[str, str]], place: str | None,
          scene_min: int, scene_max: int, problems: list[str] | None = None) -> str:
    """This film's request to the director; its rules are ``RULES``, in the shot_plan template. ``chars`` are
    (name, look); ``place`` the place notes, or None when the director chooses the place. The idea is kept whole;
    when everything together is longer than a prompt may be, the notes are shortened evenly to fit."""
    head = [f"Idea: {idea}"]
    if title:
        head.append(f"Title: {title}")
    head.append(f"Make exactly {count} shots, about {seconds} seconds in all; each shot lasts {scene_min + 1} to "
                f"{scene_max} seconds.")
    tail = ["Your previous plan had these problems; fix them: " + "; ".join(problems[:5])] if problems else []
    notes = [look for _, look in chars] + ([place] if place else [])
    fixed = len("\n".join(head + tail)) + 120 + sum(len(n) + 4 for n, _ in chars) + 60  # labels and line breaks
    room = max(80, (MAX_CHARS - fixed) // max(1, len(notes)))
    notes = [n if len(n) <= room else n[:room - 1].rsplit(" ", 1)[0] + "…" for n in notes]
    body = []
    if chars:
        body.append("Characters (use exactly these names; nobody else has a main role):")
        body += [f"- {n}: {look}" for (n, _), look in zip(chars, notes, strict=False)]
    else:
        body.append("Characters: invent at most two, with names.")
    if place:
        body.append(f"Place (every shot happens here, at the same time of day): {notes[-1]}")
    else:
        body.append('Place: none given. Choose ONE place; every shot happens there; describe it in "setting".')
    return "\n".join(head + body + tail)[:MAX_CHARS]


# The fixed part of the director's instructions: the system prompt of the shot_plan template
# (workflows/vl_shotplan.json, kept in step by a test), so each film's own request is only its idea, cast and place.
RULES = (
        "Direct the film like a film director, cinematographer and continuity supervisor.\n"
        "- Shots, not scenes: each shot is one camera set-up with ONE purpose in the story and ONE clear action "
        "with a start and an end (someone enters, hands something over, reads, reacts, burns a letter...). Motion "
        "must move the story on; never fill a shot with idle swaying, looking around or walking for its own sake.\n"
        "- Start with an establishing or wide shot. Then choose each shot's size for the story: a two-shot or "
        "over-the-shoulder for an exchange, shot/reverse-shot between two people (view main, then view opposite), "
        "a close-up for a reaction, an extreme close-up or insert for an important object or detail, a wide shot "
        "for consequences. Do not repeat the same type, angle and view in two shots in a row.\n"
        "- Camera moves only when motivated by the action (follow someone who walks, push in on a realization); "
        "otherwise static.\n"
        "- view: main = looking toward the side of the room shown in the place picture; opposite = the camera "
        "turned around, looking toward the other side (reverse angle).\n"
        "- transition from the previous shot: cut (new set-up), continuous (the same camera keeps rolling on the "
        "same action; same type, angle and view as the shot before), match_cut (cut to a new angle in the middle "
        "of the same action), time_jump (time has passed).\n"
        "- Continuity: each shot starts exactly as the previous one ended (positions, what each person holds, "
        "their mood) unless it is a time_jump. Whoever holds an object keeps it until an action hands it on.\n"
        "- axis: which character stays on the LEFT of the frame and which on the RIGHT in every shot (the "
        "180-degree rule).\n"
        'Reply with JSON only, no code fences: {"title": "short title", "style": "one line: lens look, light, color '
        'grade", "setting": "only when no place is given: the one place in 2 to 4 sentences", "world": {"layout": '
        '"the fixed geography of the place: where the door, window, furniture and objects are", "light": "main '
        'light source, its direction, time of day", "axis": {"left": "Name", '
        '"right": "Name"}, "start": {"Name": {"where": "", "facing": "", "holding": "", "emotion": ""}}}, '
        '"shots": [{"seconds": 5, "summary": "what happens, one sentence", "purpose": "why this shot exists", '
        '"type": "establishing|wide|two_shot|medium|over_shoulder|close_up|extreme_close_up|insert", '
        '"angle": "eye_level|low|high", "lens_mm": 35, "move": "static|push_in|pull_out|pan_left|pan_right|tilt_up|'
        'tilt_down|track|follow|handheld", "view": "main|opposite", "transition": "cut|continuous|match_cut|'
        'time_jump", "characters": ["Name"], "focus": "who or what the frame is about", "action": "the one '
        'action, present tense, from start to end", "start": {"Name": {"where": "", "facing": "", "holding": "", '
        '"emotion": ""}}, "end": {"Name": {"where": "", "facing": "", "holding": "", "emotion": ""}}, '
        '"foreground": "", "background": "", "sound": "sounds or spoken words"}]}. Write title and each summary in '
        "the idea's language and everything else in English.")


def parse(text: str, cast_names: list[str], count: int) -> dict[str, Any]:
    """The plan from the director's reply, with every field checked and defaulted. Raises ValueError when there is
    no usable plan."""
    t = re.sub(r"^```(?:json)?|```$", "", text.strip(), flags=re.M).strip()
    start, end = t.find("{"), t.rfind("}")
    if start < 0 or end <= start:
        raise ValueError("no JSON object in the reply")
    data = json.loads(t[start:end + 1])
    raw = data.get("shots") or data.get("scenes")
    if not isinstance(raw, list) or not raw:
        raise ValueError("no shots")
    names = {n.lower(): n for n in cast_names}
    if not names:  # the director invented the characters: take its names
        for s in raw:
            for n in (s.get("characters") or []) if isinstance(s, dict) else []:
                if _text(n, 40):
                    names.setdefault(_text(n, 40).lower(), _text(n, 40))
    world_raw = data.get("world") if isinstance(data.get("world"), dict) else {}
    axis_raw = world_raw.get("axis") if isinstance(world_raw.get("axis"), dict) else {}
    ordered = list(names.values())
    left = names.get(str(axis_raw.get("left") or "").strip().lower()) or (ordered[0] if ordered else "")
    right = names.get(str(axis_raw.get("right") or "").strip().lower()) or next(
        (n for n in ordered if n != left), "")
    if right == left:
        right = next((n for n in ordered if n != left), "")
    world = {"layout": _text(world_raw.get("layout"), 600), "light": _text(world_raw.get("light"), 300),
             "axis": {"left": left, "right": right}, "start": _states(world_raw.get("start"), names)}
    shots = []
    for item in raw[:12]:
        if not isinstance(item, dict):
            continue
        action = _text(item.get("action") or item.get("motion"), 600)
        if not action:
            continue
        kind = _word(item.get("type") or item.get("shot"), SHOT_TYPES, "medium")
        try:
            secs = float(item.get("seconds") or 5)
        except (TypeError, ValueError):
            secs = 5.0
        try:
            lens = int(float(item.get("lens_mm") or SHOT_TYPES[kind][1]))
        except (TypeError, ValueError):
            lens = SHOT_TYPES[kind][1]
        who = list(dict.fromkeys(names[str(n).strip().lower()] for n in (item.get("characters") or [])
                                 if str(n).strip().lower() in names))[:3]
        shots.append({
            "seconds": secs, "summary": _text(item.get("summary"), 500), "purpose": _text(item.get("purpose"), 300),
            "type": kind, "angle": _word(item.get("angle"), ANGLES, "eye_level"), "lens_mm": max(14, min(200, lens)),
            "move": _word(item.get("move"), MOVES, "static"), "view": _word(item.get("view"), VIEWS, "main"),
            "transition": _word(item.get("transition"), TRANSITIONS, "cut"), "characters": who,
            "focus": _text(item.get("focus"), 200), "action": action,
            "start": _states(item.get("start"), names), "end": _states(item.get("end"), names),
            "foreground": _text(item.get("foreground"), 200), "background": _text(item.get("background"), 200),
            "sound": _text(item.get("sound"), 300),
        })
    if not shots:
        raise ValueError("no complete shots")
    shots = shots[:count] if count else shots
    shots[0]["transition"] = "cut" if shots[0]["transition"] == "continuous" else shots[0]["transition"]
    for prev, s in zip(shots, shots[1:], strict=False):
        if s["transition"] == "continuous":  # the same camera keeps rolling: the same set-up
            s.update(type=prev["type"], angle=prev["angle"], view=prev["view"], lens_mm=prev["lens_mm"])
    return {"title": _text(data.get("title"), 200), "style": _text(data.get("style"), 300),
            "setting": _text(data.get("setting"), 1200), "world": world, "shots": shots}


# ---- continuity --------------------------------------------------------------------------------------------------
_ARTICLE = re.compile(r"^(the|a|an|his|her|their)\s+")


def _held(value: str) -> bool:
    return value.lower().strip() not in NOTHING


# Words in a "holding" phrase that are not the thing held ("the letter, unfolded, in her left hand").
_NOT_THINGS = {"in", "on", "at", "with", "and", "her", "his", "their", "the", "a", "an", "left", "right", "both",
               "hand", "hands", "now", "still", "open", "opened", "unfolded", "folded", "sealed", "lit", "off", "half",
               "gone", "nothing", "else", "one", "of", "to", "by", "up", "down", "over", "under", "near", "desk", "it"}


def _things(phrase: str) -> set[str]:
    """The nouns of a holding phrase: "a sealed envelope in his right hand" -> {"envelope"} (plural folded)."""
    return {w.removesuffix("s") for w in re.findall(r"[a-z]+", phrase.lower()) if w not in _NOT_THINGS and len(w) > 2}


def _same_thing(a: str, b: str) -> bool:
    """Do two holding phrases name a common object ("a sealed envelope" / "the envelope, torn open")?"""
    if not _held(a) or not _held(b):
        return False
    return bool(_things(a) & _things(b))


def carry(world: dict[str, Any], shots: list[dict[str, Any]]) -> list[str]:
    """Fill every shot's start and end state from the shot before, in order: what a shot does not say is carried
    over (an object stays in hand until an end state hands it on); what it says differently is kept and noted.
    Changes ``shots`` in place; returns the notes."""
    notes: list[str] = []
    state: dict[str, dict[str, str]] = {n: dict(s) for n, s in (world.get("start") or {}).items()}
    for i, s in enumerate(shots, 1):
        jump = s.get("transition") == "time_jump"
        for name in s["characters"]:  # everyone starts as the shot before left them
            given = s["start"].get(name, {})
            known = state.get(name, {})
            start = {**known, **given}
            kept = known.get("holding", "")
            if not jump and _held(kept) and given.get("holding") and not _same_thing(kept, given["holding"]):
                # The plan's own words win (it knows what the action needs); the jump is recorded for review.
                notes.append(f"shot {i}: {name} ended the shot before holding {kept}; this shot starts with "
                             f"{given['holding']}")
            s["start"][name] = {k: v for k, v in start.items() if v}
        said = {n: dict(s["end"].get(n, {})) for n in s["characters"]}
        for name in s["characters"]:
            s["end"][name] = {k: v for k, v in {**s["start"][name], **said[name]}.items() if v}
        for name in s["characters"]:  # handed on: whoever held it before no longer does
            held = said[name].get("holding", "")
            for other in s["characters"]:
                gave = s["end"][other].get("holding", "")
                if other != name and "holding" not in said[other] and _same_thing(gave, held):
                    s["end"][other]["holding"] = "nothing"
            for other, st in state.items():
                if other not in s["characters"] and _same_thing(st.get("holding", ""), held):
                    st["holding"] = "nothing"
        for name in s["characters"]:
            state[name] = dict(s["end"][name])
    return notes


def review(shots: list[dict[str, Any]]) -> list[str]:
    """What a plan gets wrong as film-making, worded for the director."""
    problems = []
    if shots and shots[0]["type"] not in ("establishing", "wide"):
        problems.append("the first shot must be an establishing or wide shot")
    for i, (a, b) in enumerate(zip(shots, shots[1:], strict=False), 2):
        if b["transition"] != "continuous" and (a["type"], a["angle"], a["view"]) == (b["type"], b["angle"], b["view"]):
            problems.append(f"shot {i} repeats the set-up of shot {i - 1} (same type, angle and view)")
    if len(shots) >= 4 and len({s["type"] for s in shots}) < 3:
        problems.append("use at least three different shot sizes")
    if len(shots) >= 4 and sum(s["move"] in ("push_in", "pull_out") for s in shots) > len(shots) // 2:
        problems.append("too many push-ins/pull-outs: move the camera only when the action motivates it")
    if len(shots) >= 4 and any(len(s["characters"]) >= 2 for s in shots) and all(s["view"] == "main" for s in shots):
        problems.append("add a reverse angle (view opposite) for the exchange between the characters")
    return problems


# ---- prompts written from the plan -------------------------------------------------------------------------------
def _side(world: dict[str, Any], name: str) -> str | None:
    axis = world.get("axis") or {}
    return "left" if axis.get("left") == name else "right" if axis.get("right") == name else None


def _who(name: str, st: dict[str, str]) -> str:
    bits = []
    if st.get("where"):
        bits.append(st["where"])
    if st.get("facing"):
        bits.append(f"facing {st['facing']}")
    held = st.get("holding", "")
    bits.append(f"holding {held}" if _held(held) else "empty-handed")
    if st.get("emotion"):
        bits.append(f"expression: {st['emotion']}")
    return f"{name}: " + ", ".join(bits) + "."


def first_frame(shot: dict[str, Any], world: dict[str, Any]) -> str:
    """The opening picture of a shot, written for the frame model: framing, screen sides, positions, objects in
    hand, light."""
    label_text, _ = SHOT_TYPES[shot["type"]]
    parts = [f"{label_text}, {shot['lens_mm']} mm lens, {ANGLES[shot['angle']]}: {FRAMING[shot['type']]}."]
    if shot.get("focus"):
        parts.append(f"The frame is about {shot['focus']}.")
    chars = shot["characters"]
    if shot["type"] == "over_shoulder" and len(chars) >= 2:
        front, back = chars[0], chars[1]
        parts.append(f"Seen over {back}'s shoulder: {back}'s back and shoulder fill the "
                     f"{_side(world, back) or 'near'} edge of the frame, out of focus; {front} faces the camera, "
                     "in focus.")
    elif len(chars) >= 2:
        sides = [f"{n} on the {_side(world, n)} of the frame" for n in chars if _side(world, n)]
        if sides:
            parts.append("; ".join(sides) + ", facing each other.")
    elif len(chars) == 1:
        side = _side(world, chars[0])
        if side:
            other = "right" if side == "left" else "left"
            parts.append(f"{chars[0]} is framed a little to the {side}, looking toward frame {other}.")
    for n in chars:
        parts.append(_who(n, shot["start"].get(n, {})))
    if shot.get("foreground"):
        parts.append(f"Foreground: {shot['foreground']}.")
    if shot.get("background"):
        parts.append(f"Background: {shot['background']}.")
    if world.get("light"):
        parts.append(f"Light: {world['light']}.")
    return " ".join(parts)


def motion(shot: dict[str, Any], world: dict[str, Any]) -> str:
    """What happens during the shot, for the video model: the camera, the one action with its end state, who stays
    still, the sound, and what must not happen."""
    parts = [MOVES[shot["move"]], shot["action"].rstrip(".") + "."]
    ends = []
    for n in shot["characters"]:
        a, b = shot["start"].get(n, {}), shot["end"].get(n, {})
        changed = [(f"holding {b[k]}" if _held(b[k]) else "empty-handed") if k == "holding" else b[k]
                   for k in ("where", "holding", "emotion") if b.get(k) and b.get(k) != a.get(k)]
        if changed:
            ends.append(f"{n} ends {', '.join(changed)}")
    if ends:
        parts.append("By the end of the shot: " + "; ".join(ends) + ".")
    still = [n for n in shot["characters"] if shot["start"].get(n) == shot["end"].get(n)]
    if still and len(still) < len(shot["characters"]):
        parts.append(f"{' and '.join(still)} stay{'s' if len(still) == 1 else ''} still, reacting only with the "
                     "eyes.")
    if shot.get("sound"):
        parts.append(f"Sound: {shot['sound']}.")
    parts.append(CALM_MOTION)
    return " ".join(parts)


def label(shot: dict[str, Any]) -> str:
    """One line for people: "Close-up · low angle · 85 mm · push in · reverse angle · match cut"."""
    bits = [SHOT_TYPES[shot["type"]][0],
            "eye level" if shot["angle"] == "eye_level" else shot["angle"] + " angle", f"{shot['lens_mm']} mm",
            shot["move"].replace("_", " "), "reverse angle" if shot["view"] == "opposite" else "",
            shot["transition"].replace("_", " ")]
    return " · ".join(b for b in bits if b)


# ---- quality checks (asked of the vision-language model) ---------------------------------------------------------
def frame_check_prompt(shot: dict[str, Any], refs: list[str]) -> str:
    """``refs`` names the reference pictures, left to right; the new frame is the rightmost picture."""
    pics = "; ".join(f"picture {i} shows {r}" for i, r in enumerate(refs, 1))
    want = first_frame(shot, {"axis": {}, "light": ""})
    who = ", ".join(f'"{n}": 1-5' for n in shot["characters"])
    return (f"This image is {len(refs) + 1} pictures side by side. {pics}; the last picture (the rightmost) is a "
            f"new film frame. It should show: {want} Compare the new frame with the references and reply with "
            f'JSON only: {{"identity": {{{who}}}, "place": 1-5, "framing": 1-5, "state": 1-5, "problems": "the '
            'worst problem in a few words, or none"}. identity: is it clearly the same person (face, hair, '
            "clothes)? place: the same place? framing: the shot size and angle asked for? state: positions and "
            "objects in hand as described? 5 = exactly, 3 = acceptable, 1 = wrong.")


def clip_check_prompt(shot: dict[str, Any]) -> str:
    return ("This image is 4 frames from one video clip, in time order: top left, top right, bottom left, bottom "
            f"right. The shot should show: {shot['action']} Camera: {MOVES[shot['move']]} Reply with JSON only: "
            '{"action_done": 1-5, "same_people": 1-5, "repetitive": true or false, "camera": 1-5, "plausible": 1-5, '
            '"problems": "the worst problem in a few words, or none"}. action_done: is the action carried out from '
            "start to end? same_people: do the people stay the same people throughout? repetitive: is the motion "
            "idle or repeated (swaying, turning heads back and forth, the same gesture again) instead of the "
            "action? camera: does the camera do what was asked? plausible: physically believable?")


def scores(text: str) -> dict[str, Any]:
    """The JSON the checker wrote, with every score an int 1..5; {} when it cannot be read."""
    t = text.strip()
    start, end = t.find("{"), t.rfind("}")
    if start < 0 or end <= start:
        return {}
    try:
        data = json.loads(t[start:end + 1])
    except json.JSONDecodeError:
        return {}
    if not isinstance(data, dict):
        return {}

    def num(v: Any) -> int | None:
        if isinstance(v, bool):
            return None
        try:
            return max(1, min(5, round(float(v))))
        except (TypeError, ValueError):
            return None

    out: dict[str, Any] = {}
    for k, v in data.items():
        if isinstance(v, dict):
            out[k] = {kk: num(vv) for kk, vv in v.items() if num(vv) is not None}
        elif isinstance(v, bool):
            out[k] = v
        elif k != "problems" and num(v) is not None:
            out[k] = num(v)
        else:
            out[k] = _text(v, 200)
    return out


def frame_ok(s: dict[str, Any]) -> bool:
    """A frame is good enough for its video when every character and the place are recognisably the same and the
    framing is what was asked (3 = acceptable). An unreadable check passes: the user still reviews the frames."""
    if not s:
        return True
    ident = s.get("identity")
    # One score per person as asked, or a single number (the checker often answers so for a one-person shot).
    low = [v for v in ident.values() if isinstance(v, int)] if isinstance(ident, dict) else (
        [ident] if isinstance(ident, int) and not isinstance(ident, bool) else [])
    low += [s[k] for k in ("place", "framing", "state") if isinstance(s.get(k), int)]
    return min(low, default=5) >= 3


def still_floor(shot_type: str | None) -> float:
    return STILL_CLIP_WIDE if shot_type in WIDE else STILL_CLIP


def clip_ok(s: dict[str, Any], motion_energy: float | None, shot_type: str | None = None) -> bool:
    """A clip passes when the action is done by the same people and the picture actually moves (an "animated
    photograph" has almost no change between frames). The checker's "repetitive" flag counts only together with an
    incomplete action: on its own it was seen next to action_done 5 and "problems: none"."""
    if motion_energy is not None and motion_energy < still_floor(shot_type):
        return False
    if not s:
        return True
    done = s.get("action_done") if isinstance(s.get("action_done"), int) else 5
    if s.get("repetitive") is True and done < 4:
        return False
    return min([s[k] for k in ("action_done", "same_people") if isinstance(s.get(k), int)], default=5) >= 3
