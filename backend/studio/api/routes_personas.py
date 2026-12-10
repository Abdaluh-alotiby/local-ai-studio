"""Personas (studio.persona): one character kept the same in every picture and clip. Create one (made up, or from
photos with the consent tick), choose its face, and the studio builds its identity (face and body sheets, face
print, body proportions, identity card); then ask for pictures in any outfit and place, and talking or moving
clips. Every step runs as a normal GPU job in the worker and every result is checked for likeness and safety."""

from __future__ import annotations

import time
from typing import Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session
from sqlalchemy.orm.exc import StaleDataError

from studio import persona as personas
from studio.api.deps import current_device, get_db
from studio.api.errors import ApiError
from studio.api.schemas import ERROR_RESPONSES
from studio.db import Device, Persona

router = APIRouter(prefix="/api/v1", tags=["personas"], responses=ERROR_RESPONSES)

PersonaStatus = Literal["candidates", "choose", "building", "ready", "failed"]
ShotStatus = Literal["writing", "drawing", "filming", "checking", "done", "failed", "blocked"]
Framing = Literal["close", "half", "full"]


class PersonaCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    age: int = Field(ge=1, le=100, description="Made-up personas are 18 or over; under 18 is always Safe")
    description: str = Field(default="", max_length=1500, description="How they look (needed for a made-up one)")
    style: str = Field(default="", max_length=600, description="Their usual style, kept in every prompt")
    voice: str = Field(default="", max_length=300, description="How they sound in talking clips")
    source: Literal["made", "photos"] = "made"
    consent: Literal["self", "child"] | None = Field(
        default=None, description="Photos only: 'self' = I am the adult in these photos and agree; "
                                  "'child' = this is my child and I am the parent")
    photo_media_ids: list[str] = Field(default_factory=list, max_length=3,
                                       description="Uploaded photos of the person; the first is the face used")


class PersonaEdit(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    style: str | None = Field(default=None, max_length=600)
    voice: str | None = Field(default=None, max_length=300)


class ChooseBody(BaseModel):
    media_id: str = Field(description="One of the candidates, or another picture this studio drew")


class PicturesBody(BaseModel):
    outfit: str = Field(default="", max_length=600)
    outfit_media_id: str | None = Field(default=None, description="A picture of the outfit to wear")
    place: str = Field(default="", max_length=600)
    place_media_id: str | None = Field(default=None, description="A picture of the place")
    action: str = Field(default="", max_length=600, description="What they do, pose, expression")
    framing: Framing = "half"
    count: int = Field(default=1, ge=1, le=4)


class ClipBody(BaseModel):
    media_id: str = Field(description="One of this persona's pictures")
    motion: Literal["talk", "move"]
    action: str = Field(default="", max_length=600)
    line: str = Field(default="", max_length=300, description="What they say (talk)")


class BodyCheck(BaseModel):
    drift: dict[str, float] = Field(description="Each proportion's drift from the stored one (share)")
    ok: bool | None = Field(description="None when the body is not in frame")


class PersonaCheck(BaseModel):
    ok: bool = False
    checked: bool = Field(default=True, description="False when the checker could not run")
    face_match: float | None = Field(default=None, description="Face print similarity to the stored face")
    vl_face: float | None = Field(default=None, description="The vision model's face score, 0-10")
    vl_body: float | None = Field(default=None, description="The vision model's build score, 0-10")
    face_ok: bool | None = None
    body_ok: bool | None = None
    body: BodyCheck | None = None
    note: str | None = None
    discarded: str | None = Field(default=None, description="Why the safeguard threw this try away")


class RequestOut(BaseModel):
    outfit: str | None = None
    outfit_media_id: str | None = None
    place: str | None = None
    place_media_id: str | None = None
    action: str | None = None
    framing: Framing | None = None
    media_id: str | None = None
    motion: Literal["talk", "move"] | None = None
    line: str | None = None


class ShotOut(BaseModel):
    id: str
    kind: Literal["picture", "clip"]
    status: ShotStatus
    request: RequestOut
    prompt: str | None
    media_id: str | None = Field(description="The kept picture or clip (when done)")
    tries: int
    check: PersonaCheck | None
    error: str | None
    job_id: str | None = Field(description="The job running now, if any")
    job_status: str | None
    created_at: str | None


class IdentityCard(BaseModel):
    face: str | None = None
    hair: str | None = None
    body: str | None = None
    age: int | None = None


class SheetMatch(BaseModel):
    face: float | None
    body: float | None


class PersonaOut(BaseModel):
    id: str
    name: str
    age: int
    description: str
    style: str
    voice: str
    source: Literal["made", "photos"]
    consent: Literal["self", "child"] | None
    mode: Literal["open", "safe"] = Field(description="Set by the studio: safe for any child or young-looking face")
    status: PersonaStatus
    error: str | None
    photos: list[str]
    candidates: list[str] = Field(description="Drawn faces to choose from (made-up personas)")
    candidates_pending: int
    anchor_media_id: str | None
    face_media_id: str | None
    body_media_id: str | None
    card: IdentityCard | None
    apparent_age: float | None
    sheet_match: SheetMatch
    body_profile: dict[str, float] | None
    shots: list[ShotOut]
    created_at: str
    updated_at: str


class PersonaList(BaseModel):
    items: list[PersonaOut]


def _persona(db: Session, persona_id: str) -> Persona:
    p = db.get(Persona, persona_id)
    if not p or p.deleted_at:
        raise ApiError("not_found", "persona not found", 404)
    return p


def _do(db: Session, fn: Any, *args: Any, **kw: Any) -> dict:
    try:
        p = fn(db, *args, **kw)
    except personas.PersonaError as e:
        raise ApiError(e.code, str(e), e.status) from e
    return personas.persona_dict(db, p)


RACE_TRIES = 4


def _change(db: Session, persona_id: str, fn: Any, *args: Any, **kw: Any) -> Persona:
    """Make a change to a persona and save it now. The worker saves personas too (moving their steps along): if it
    saved this one in between, the save fails on the version counter (Persona.rev) and the change is made again on
    the fresh copy, so neither side's change is lost."""
    for attempt in range(RACE_TRIES):
        try:
            p = fn(db, _persona(db, persona_id), *args, **kw)
            db.commit()
            return p
        except personas.PersonaError as e:
            raise ApiError(e.code, str(e), e.status) from e
        except (StaleDataError, OperationalError):
            db.rollback()
            time.sleep(0.15 * (attempt + 1))
    raise ApiError("busy", "The persona is being updated; try again.", 409)


def _act(db: Session, persona_id: str, fn: Any, *args: Any, **kw: Any) -> dict:
    return personas.persona_dict(db, _change(db, persona_id, fn, *args, **kw))


@router.post("/personas", status_code=201, response_model=PersonaOut)
def create_persona(body: PersonaCreate, db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> dict:
    return _do(db, personas.create, device_id=dev.id, name=body.name, age=body.age, description=body.description,
               style=body.style, voice=body.voice, source=body.source, consent=body.consent,
               photo_ids=body.photo_media_ids)


@router.get("/personas", response_model=PersonaList)
def list_personas(db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    rows = db.scalars(select(Persona).where(Persona.deleted_at.is_(None))
                      .order_by(Persona.created_at.desc()).limit(100)).all()
    return {"items": [personas.persona_dict(db, p) for p in rows]}


@router.get("/personas/{persona_id}", response_model=PersonaOut)
def get_persona(persona_id: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    return personas.persona_dict(db, _persona(db, persona_id))


@router.patch("/personas/{persona_id}", response_model=PersonaOut)
def edit_persona(persona_id: str, body: PersonaEdit, db: Session = Depends(get_db),
                 _: Device = Depends(current_device)) -> dict:
    return _act(db, persona_id, personas.edit, name=body.name, style=body.style, voice=body.voice)


@router.post("/personas/{persona_id}/choose", response_model=PersonaOut)
def choose_face(persona_id: str, body: ChooseBody, db: Session = Depends(get_db),
                _: Device = Depends(current_device)) -> dict:
    """Pick the face of a made-up persona; the studio then builds its identity."""
    return _act(db, persona_id, personas.choose, body.media_id)


@router.post("/personas/{persona_id}/candidates", response_model=PersonaOut)
def more_candidates(persona_id: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    """Draw 4 new faces to choose from."""
    return _act(db, persona_id, personas.more_candidates)


@router.post("/personas/{persona_id}/rebuild", response_model=PersonaOut)
def rebuild_persona(persona_id: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    """Build the identity again from the same face (new sheets, print and card)."""
    return _act(db, persona_id, personas.rebuild)


@router.post("/personas/{persona_id}/pictures", response_model=PersonaOut)
def make_pictures(persona_id: str, body: PicturesBody, db: Session = Depends(get_db),
                  _: Device = Depends(current_device)) -> dict:
    return _act(db, persona_id, personas.add_pictures, outfit=body.outfit,
               outfit_media_id=body.outfit_media_id, place=body.place, place_media_id=body.place_media_id,
               action=body.action, framing=body.framing, count=body.count)


@router.post("/personas/{persona_id}/clips", response_model=PersonaOut)
def make_clip(persona_id: str, body: ClipBody, db: Session = Depends(get_db),
              _: Device = Depends(current_device)) -> dict:
    return _act(db, persona_id, personas.add_clip, media_id=body.media_id, motion=body.motion,
               action=body.action, line=body.line)


@router.post("/personas/{persona_id}/shots/{shot_id}/redo", response_model=PersonaOut)
def redo_shot(persona_id: str, shot_id: str, db: Session = Depends(get_db),
              _: Device = Depends(current_device)) -> dict:
    return _act(db, persona_id, personas.redo, shot_id)


@router.delete("/personas/{persona_id}/shots/{shot_id}", response_model=PersonaOut)
def remove_shot(persona_id: str, shot_id: str, db: Session = Depends(get_db),
                _: Device = Depends(current_device)) -> dict:
    """Forget a picture or clip. If it reached the gallery, it stays there."""
    return _act(db, persona_id, personas.remove_shot, shot_id)


@router.delete("/personas/{persona_id}", status_code=204)
def delete_persona(persona_id: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> None:
    """To the trash (soft delete). Pictures already in the gallery stay there."""
    def gone(sess: Session, p: Persona) -> Persona:
        personas.delete(sess, p)
        return p

    _change(db, persona_id, gone)
