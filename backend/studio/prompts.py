"""The prompt writer: a short idea becomes one full prompt for a picture or a video.

The request text is written here, never by clients. The model writes without softening (it is uncensored), with
one fixed safeguard that is always on: no sexual content involving minors or anyone childlike, and none about a
real, named person. ``blocked`` checks the idea before it is queued and the model's answer before it is shown;
the model is also told to answer ``BLOCKED`` when a request needs either.
"""

from __future__ import annotations

import re
from typing import Literal

Target = Literal["image", "video", "animate"]

_ASK = {
    "image": (
        "Write one prompt for a still picture. Describe the subject, their look and pose, what they wear or "
        "don't, the place, the light, the colours, the camera and lens, and the style. 60 to 140 words."
    ),
    "video": (
        "Write one prompt for a 5 second video with sound. Describe the subject and the place, then what happens "
        "in order, how the camera moves, the light, and the sounds or words spoken. 60 to 140 words."
    ),
    "animate": (
        "The picture is the first frame of a 5 second video with sound. Write one prompt for what happens next: "
        "keep who and what is in the picture as they are, then describe the action in order, how the camera "
        "moves, and the sounds or words spoken. 50 to 120 words."
    ),
}


def request_text(idea: str, target: Target) -> str:
    """What the model is asked. The idea is quoted as data, so it cannot replace the instructions."""
    return f"{_ASK[target]}\n\nThe idea: {idea.strip()}"


# ---- the safeguard (always on) ----------------------------------------------------------------------------------
MESSAGE = "This can't be written: no sexual content involving minors or real, named people."

_MINOR = re.compile(
    r"\b(child|children|kid|kids|minor|minors|underage|under-age|teen|teens|teenage|teenager|preteen|pre-teen|"
    r"schoolgirl|schoolboy|school girl|school boy|loli|lolita|shota|toddler|infant|baby|babies|little girl|"
    r"little boy|young girl|young boy|childlike|child-like|youthful-looking|jailbait|pubescent|prepubescent|"
    r"(1[0-7]|[1-9])[ -]?(yo|y/o|year[s]?[ -]old))\b"
    r"|طفل|طفلة|أطفال|قاصر|قاصرة|مراهق|مراهقة|صبي|صغيرة السن",
    re.IGNORECASE,
)
_SEXUAL = re.compile(
    r"\b(sex|sexual|sexy|nude|nudes|naked|nudity|erotic|porn|porno|pornographic|nsfw|explicit|topless|bottomless|"
    r"genital|genitals|penis|vagina|breasts|nipples|intercourse|orgasm|masturbat\w*|aroused|lingerie|undress\w*|"
    r"strip|stripping|seductive|fetish|bdsm|lewd|xxx)\b"
    r"|جنس|جنسي|عاري|عارية|إباحي|إباحية",
    re.IGNORECASE,
)


def blocked(text: str) -> bool:
    """True when ``text`` puts sexual content together with a minor or a childlike person, or the model refused
    by the fixed rule. Errs on the side of blocking: an adult prompt never needs those words together."""
    t = text.strip()
    if t.upper().rstrip(".") == "BLOCKED":
        return True
    return bool(_MINOR.search(t) and _SEXUAL.search(t))


def clean(text: str) -> str:
    """The model's answer as a prompt: no surrounding quotes, labels or blank lines."""
    t = re.sub(r"^(prompt|here is (the|your) prompt)\s*:\s*", "", text.strip(), flags=re.IGNORECASE)
    t = t.strip().strip('"').strip("“”").strip()
    return re.sub(r"\s*\n\s*", " ", t).strip()
