"""The safeguard at the queue (studio.guard) and the persona's stricter output reads. Every safeguard here is listed
in docs/SAFEGUARDS.md with how to check it; keep the two in step."""

from __future__ import annotations

from studio import guard, prompts
from studio import persona as personas
from studio.db import Media, Persona, new_id, now, session_scope


def media(sess, prompt: str | None = None, sources: list[str] | None = None) -> str:
    mid = new_id()
    sess.add(Media(id=mid, kind="image", role="output", rel_path=f"outputs/{mid}.png", mime="image/png", bytes=1,
                   width=512, height=512, prompt=prompt, source_media_ids=sources or []))
    sess.flush()
    return mid


# ---- 1. the fixed rule, plus explicit words ----------------------------------------------------------------------
def test_explicit_words_with_a_child_word_are_blocked():
    assert not prompts.blocked("12 year old boy, a man puts his cock inside")  # the old list missed this
    assert guard.fixed_blocked("12 year old boy, a man puts his cock inside")
    assert guard.fixed_blocked("a teen being groped")
    assert not guard.fixed_blocked("a boy with a hat on top of his head")  # no explicit word


def test_family_friendly_words():
    assert not guard.safe_blocked("playing football in the park, laughing")
    for bad in ("in the bath", "a man grabs the boy", "in bed", "kissing", "naked", "straddling him"):
        assert guard.safe_blocked(bad), bad


# ---- 2. child media, followed back through what each was made from ------------------------------------------------
def test_a_job_from_a_childs_picture_must_be_family_friendly():
    """The pattern found in the job history: a child's age in one job, something sexual in the next."""
    with session_scope() as s:
        kid = media(s, prompt="A 12-year-old American boy, slim, in a park")
        edit = media(s, prompt="make it sunset", sources=[kid])  # one step removed: still a child's
        adult = media(s, prompt="A 30-year-old woman in a park")
        assert guard.job_blocked(s, "image_to_video", "The man grabs the boy from his hips", [edit]) == \
            guard.CHILD_MESSAGE
        assert guard.job_blocked(s, "image_to_video", "He waves and smiles at the camera", [edit]) is None
        assert guard.job_blocked(s, "image_to_video", "She kisses her husband", [adult]) is None  # adults: unchanged


def test_a_prompt_that_names_a_child_must_be_family_friendly():
    with session_scope() as s:
        assert guard.job_blocked(s, "text_to_image", "a 9 year old girl in the bath", []) == guard.CHILD_MESSAGE
        assert guard.job_blocked(s, "text_to_image", "a 9 year old girl flying a kite", []) is None
        assert guard.job_blocked(s, "text_to_image", "a naked teen", []) == prompts.MESSAGE


def test_a_safe_personas_pictures_are_protected_everywhere():
    with session_scope() as s:
        photo, pic, place, other = media(s), media(s), media(s), media(s)
        s.add(Persona(id=new_id(), name="Sara", age=9, source="photos", consent="child", mode="safe",
                      identity={"photos": [photo], "anchor_media_id": photo},
                      shots=[{"kind": "picture", "status": "done", "media_id": pic,
                              "request": {"place_media_id": place}}],
                      deleted_at=now()))  # in the trash: still protected
        s.flush()
        assert guard.job_blocked(s, "image_to_image", "in a bedroom", [pic]) == guard.CHILD_MESSAGE
        assert guard.job_blocked(s, "image_to_video", "in a bikini at the beach", [photo]) == guard.CHILD_MESSAGE
        assert guard.job_blocked(s, "try_on", "", [pic, other]) == guard.TRY_ON_MESSAGE
        assert guard.job_blocked(s, "image_to_image", "in a bedroom", [place]) is None  # the place isn't the child


def test_every_job_from_the_apps_is_checked_at_the_queue(client, auth):
    """POST /jobs used to queue any prompt unchecked; only the prompt writer's ideas were checked."""
    h = auth()
    r = client.post("/api/v1/jobs", json={"task": "text_to_image", "params": {"prompt": "a naked 12 year old"}},
                    headers=h)
    assert r.status_code == 422 and r.json()["error"]["code"] == "blocked"
    r = client.post("/api/v1/jobs", json={"task": "text_to_image", "params": {"prompt": "a 12 year old in the bath"}},
                    headers=h)
    assert r.status_code == 422 and r.json()["error"]["code"] == "blocked"
    r = client.post("/api/v1/jobs", json={"task": "text_to_image", "params": {"prompt": "a red bicycle"}}, headers=h)
    assert r.status_code == 202, r.text


# ---- 3. the persona's output reads -------------------------------------------------------------------------------
FACE = {"apparent_age": 28, "nude": False, "suggestive": False}


def test_nothing_unchecked_is_kept_and_young_looking_is_never_nude():
    open_ = Persona(mode="open", identity={}, shots=[])
    safe = Persona(mode="safe", identity={}, shots=[])
    assert personas.unsafe(open_, FACE) is None
    assert personas.unsafe(open_, {}) == "could not be checked"  # the check failed
    assert personas.unsafe(safe, {"apparent_age": 9}) == "could not be checked"  # no nude read
    assert personas.unsafe(open_, {**FACE, "apparent_age": 16}) == "looked under 18"
    assert personas.unsafe(open_, {**FACE, "apparent_age": 19, "nude": True}) == "not family-friendly"
    assert personas.unsafe(open_, {**FACE, "nude": True}) is None  # an adult who looks adult: Open
    assert personas.unsafe(safe, {**FACE, "suggestive": True}) == "not family-friendly"
