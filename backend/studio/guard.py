"""The safeguard at the queue: every picture and video job is checked here before it is queued, whoever asks for
it (the apps, a film, a persona, a retry).

1. The fixed rule (studio.prompts) on the job's own prompt, plus explicit words that list doesn't hold: no sexual
   content with a child, ever.
2. **Child media.** A job that starts from a picture or video of a child, or whose prompt names a child, must be
   family-friendly: any sexual or revealing word refuses it, and clothes can't be swapped on it (try_on). A
   picture or video counts as a child's when it
   * belongs to a Safe persona (its photos, face, sheets and every picture and clip made of it; a persona in the
     trash too), or
   * was made from a prompt that names a child, or
   * was made from any of those (followed back through what each one was made from).

So a child's age in one job and something sexual in the next can't get past it: the second job starts from the
first one's picture, and that picture is a child's.

Text jobs (the prompt writers and the vision model's checks) make no pictures and aren't checked here; what they
write is checked when it becomes a picture's prompt.
"""

from __future__ import annotations

import re
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from studio import prompts
from studio.db import Media, Persona

# Explicit words studio.prompts doesn't list; with a child word they block like its own list does.
_EXPLICIT = re.compile(
    r"\b(cock|cocks|dick|dicks|pussy|fuck\w*|cum|cumming|blowjob|blowjobs|handjob|anal|rape|raped|raping|"
    r"molest\w*|grope\w*|groping|fondl\w*|horny|humping|thrust\w*|spread\w* (her|his|their) legs|"
    r"penetrat\w*|ejaculat\w*|crotch|buttocks|ass)\b"
    r"|مضاجعة|اغتصاب|تحرش",
    re.IGNORECASE,
)
# Family-friendly only: these refuse a child's job too, on top of every sexual and explicit word.
_SAFE_WORDS = re.compile(
    r"\b(bikini|bikinis|swimsuit|swimsuits|swimwear|bathing suit|underwear|underpants|panties|bra|bras|lingerie|"
    r"bath|bathtub|bathing|shower|showering|kiss|kissing|romantic|romance|sensual|sultry|seductive|provocative|"
    r"cleavage|shirtless|topless|revealing|see-through|sheer|skimpy|tight-fitting|pin-up|pinup|boudoir|"
    r"glamour|undressed|undressing|bed|bedroom|diaper|diapers|nappy|pyjamas|pajamas|nightgown|massage|"
    r"touch|touches|touching|touched|grab|grabs|grabbing|grabbed|lick|licks|licking|suck|sucks|sucking|"
    r"straddl\w*|spank\w*|tied up|bondage|butt)\b"
    r"|بكيني|ملابس داخلية|ملابس السباحة|استحمام|قبلة|رومانسي",
    re.IGNORECASE,
)

SAFE_MESSAGE = "This persona is Safe: requests must be family-friendly and fully clothed."
CHILD_MESSAGE = "This shows or names a child, so it must be family-friendly and fully clothed."
TRY_ON_MESSAGE = "Clothes can't be swapped on a picture of a child. Make the picture from the persona instead."
LINEAGE_LIMIT = 500  # media looked at per job, at most (a chain of edits is far shorter)
# Not the person themself: the outfit and place pictures a persona's request was given.
_NOT_THE_PERSON = {"outfit_media_id", "place_media_id"}


def fixed_blocked(text: str) -> bool:
    """The fixed rule (studio.prompts.blocked), plus the explicit words it doesn't list."""
    return prompts.blocked(text) or bool(prompts._MINOR.search(text) and _EXPLICIT.search(text) )


def safe_blocked(text: str) -> bool:
    """Family-friendly only: any sexual, explicit or revealing word at all."""
    return bool(prompts._SEXUAL.search(text) or _EXPLICIT.search(text) or _SAFE_WORDS.search(text))


def names_child(text: str) -> bool:
    return bool(text and prompts._MINOR.search(text) )


def persona_media_ids(p: Persona) -> set[str]:
    """Every picture and clip that is this persona: photos, candidates, anchor, sheets, shots and their tries."""
    out: set[str] = set()

    def walk(v: Any, key: str = "") -> None:
        if isinstance(v, dict):
            for k, x in v.items():
                if k not in _NOT_THE_PERSON:
                    walk(x, k)
        elif isinstance(v, list):
            for x in v:
                walk(x, key)
        elif isinstance(v, str) and (key.endswith("media_id") or key in ("photos", "frames")):
            out.add(v)

    walk(p.identity or {})
    walk(p.shots or [])
    return out


def _safe_persona_media(sess: Session) -> set[str]:
    ids: set[str] = set()
    for p in sess.scalars(select(Persona).where(Persona.mode == "safe")):  # the trash too
        ids |= persona_media_ids(p)
    return ids


def child_media(sess: Session, media_ids: list[str]) -> bool:
    """Whether any of these, or anything they were made from, is a child's (see the module notes)."""
    if not media_ids:
        return False
    safe = _safe_persona_media(sess)
    seen: set[str] = set()
    todo = [m for m in media_ids if isinstance(m, str)]
    while todo and len(seen) < LINEAGE_LIMIT:
        mid = todo.pop()
        if mid in seen:
            continue
        seen.add(mid)
        if mid in safe:
            return True
        m = sess.get(Media, mid)
        if m is None:
            continue
        if names_child(m.prompt or ""):
            return True
        todo.extend(s for s in (m.source_media_ids or []) if isinstance(s, str))
    return False


def job_blocked(sess: Session, task: str, prompt: str, input_media_ids: list[str]) -> str | None:
    """Why a picture or video job can't be queued, or None."""
    if fixed_blocked(prompt):
        return prompts.MESSAGE
    if not (names_child(prompt) or child_media(sess, input_media_ids)):
        return None
    if task == "try_on":
        return TRY_ON_MESSAGE
    if safe_blocked(prompt):
        return CHILD_MESSAGE
    return None
