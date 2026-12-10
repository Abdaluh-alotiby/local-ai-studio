"""Films (studio.film): an idea, characters and a place in; a storyboard to review, scene frames to review, then
one video made of a clip per scene. Every step runs as a normal GPU job in the worker."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from studio import film as films
from studio.api.deps import current_device, get_db
from studio.api.errors import ApiError
from studio.api.schemas import ERROR_RESPONSES
from studio.db import Device, Film

router = APIRouter(prefix="/api/v1", tags=["films"], responses=ERROR_RESPONSES)

FilmStatus = Literal["planning", "review", "framing", "frames", "filming", "assembling", "completed", "failed",
                     "cancelled"]
StepState = Literal["waiting", "queued", "working", "done", "failed"]


class CharacterIn(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    description: str = Field(default="", max_length=600, description="Looks and personality; needed without pictures")
    media_ids: list[str] = Field(default_factory=list, max_length=4,
                                 description="Pictures of them (the first is used for every scene)")


class PlaceIn(BaseModel):
    description: str = Field(default="", max_length=600)
    media_ids: list[str] = Field(default_factory=list, max_length=4)


class FilmCreate(BaseModel):
    idea: str = Field(min_length=3, max_length=3000)
    title: str = Field(default="", max_length=200)
    seconds: int = Field(default=30, ge=6, le=120, description="About how long the film should be")
    scenes: int | None = Field(default=None, ge=1, le=12, description="How many scenes; by default one per ~6 s")
    quality: Literal["fast", "best"] = "fast"
    size: Literal["draft", "balanced", "high"] = "balanced"
    characters: list[CharacterIn] = Field(default_factory=list, max_length=4)
    place: PlaceIn | None = None


class SceneIn(BaseModel):
    id: str | None = Field(default=None, description="Keep an existing scene; leave out for a new one")
    seconds: int = Field(ge=films.SCENE_MIN_S, le=films.SCENE_MAX_S)
    summary: str = Field(default="", max_length=500)
    characters: list[str] = Field(default_factory=list, max_length=4)
    first_frame: str = Field(min_length=1, max_length=1500)
    motion: str = Field(min_length=1, max_length=1500)


class FilmEdit(BaseModel):
    title: str | None = Field(default=None, max_length=200)
    scenes: list[SceneIn] | None = Field(default=None, min_length=1, max_length=12)


class RedoBody(BaseModel):
    part: Literal["frame", "video"]


class CastOut(BaseModel):
    id: str
    role: Literal["character", "place"]
    name: str
    description: str
    media_ids: list[str]
    ref_media_id: str | None = Field(description="The picture every scene uses (yours, or one drawn for you)")
    notes: str | None = Field(description="What the director saw in the picture")
    state: StepState


class ShotCheck(BaseModel):
    ok: bool
    checked: bool = Field(description="False when the checker could not run; the shot was kept unchecked")
    tries: int
    scores: dict[str, int] = Field(description="1 (wrong) to 5 (exactly right), as the vision model judged")
    note: str | None
    same_as_previous: bool = Field(description="The frame's composition repeats the shot before (difference hash)")
    motion: float | None = Field(description="Mean luma change between frames (0-255); near 0 is a still picture")
    still: bool = Field(description="The clip barely moves (motion below the director's threshold)")


class SceneOut(BaseModel):
    id: str
    seconds: int
    start_s: float
    end_s: float
    summary: str
    characters: list[str]
    first_frame: str
    motion: str
    frame_media_id: str | None
    clip_media_id: str | None
    frame_state: StepState
    clip_state: StepState
    job_id: str | None = Field(description="The job working on this scene right now")
    shot: str | None = Field(None, description="Director 2: the shot in film words (type, angle, move, cut)")
    purpose: str | None = Field(None, description="Director 2: why the shot is in the film")
    transition: Literal["cut", "continuous", "match_cut", "time_jump"] | None = None
    frame_from: Literal["previous"] | None = Field(
        None, description="'previous': the shot keeps rolling from the last frame of the shot before")
    frame_check: ShotCheck | None = None
    clip_check: ShotCheck | None = None


class FilmProgress(BaseModel):
    done: int
    total: int


class FilmOut(BaseModel):
    id: str
    title: str
    idea: str
    status: FilmStatus
    seconds: int
    scene_count: int
    quality: Literal["fast", "best"]
    size: Literal["draft", "balanced", "high"]
    style: str | None
    cast: list[CastOut]
    scenes: list[SceneOut]
    total_s: float
    progress: FilmProgress
    final_media_id: str | None
    earlier_cuts: list[str]
    error: str | None
    storyboard_job_id: str | None
    director: int = Field(1, description="1: scenes; 2: shots with a carried world state and checks")
    plan_notes: list[str] = Field(default_factory=list, description="What the director's review noticed")
    created_at: str
    updated_at: str


class FilmList(BaseModel):
    items: list[FilmOut]


def _film(db: Session, film_id: str) -> Film:
    f = db.get(Film, film_id)
    if not f:
        raise ApiError("not_found", "film not found", 404)
    return f


def _do(db: Session, fn: Any, *args: Any, **kw: Any) -> dict:
    try:
        f = fn(db, *args, **kw)
    except films.FilmError as e:
        raise ApiError(e.code, str(e), e.status) from e
    return films.film_dict(db, f)


@router.post("/films", status_code=201, response_model=FilmOut)
def create_film(body: FilmCreate, db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> dict:
    return _do(db, films.create, device_id=dev.id, idea=body.idea, title=body.title, seconds=body.seconds,
               scene_count=body.scenes, quality=body.quality, size=body.size,
               characters=[c.model_dump() for c in body.characters],
               place=body.place.model_dump() if body.place else None)


@router.get("/films", response_model=FilmList)
def list_films(db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    rows = db.scalars(select(Film).order_by(Film.created_at.desc()).limit(100)).all()
    return {"items": [films.film_dict(db, f) for f in rows]}


@router.get("/films/{film_id}", response_model=FilmOut)
def get_film(film_id: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    return films.film_dict(db, _film(db, film_id))


@router.patch("/films/{film_id}", response_model=FilmOut)
def edit_film(film_id: str, body: FilmEdit, db: Session = Depends(get_db),
              _: Device = Depends(current_device)) -> dict:
    return _do(db, films.edit, _film(db, film_id), title=body.title,
               scenes=[s.model_dump() for s in body.scenes] if body.scenes is not None else None)


@router.post("/films/{film_id}/storyboard", response_model=FilmOut)
def rewrite_storyboard(film_id: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    """Write a new storyboard from the same idea and cast."""
    return _do(db, films.rewrite, _film(db, film_id))


@router.post("/films/{film_id}/frames", response_model=FilmOut)
def make_frames(film_id: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    """Storyboard approved: draw each scene's first frame."""
    return _do(db, films.approve_storyboard, _film(db, film_id))


@router.post("/films/{film_id}/videos", response_model=FilmOut)
def make_videos(film_id: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    """Frames approved: make each scene's video, then join them into the film."""
    return _do(db, films.approve_frames, _film(db, film_id))


@router.post("/films/{film_id}/scenes/{scene_id}/redo", response_model=FilmOut)
def redo_scene(film_id: str, scene_id: str, body: RedoBody, db: Session = Depends(get_db),
               _: Device = Depends(current_device)) -> dict:
    return _do(db, films.redo, _film(db, film_id), scene_id, body.part)


@router.post("/films/{film_id}/retry", response_model=FilmOut)
def retry_film(film_id: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    return _do(db, films.retry, _film(db, film_id))


@router.post("/films/{film_id}/cancel", response_model=FilmOut)
def cancel_film(film_id: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    return _do(db, films.cancel, _film(db, film_id))


@router.delete("/films/{film_id}", status_code=204)
def delete_film(film_id: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> None:
    """Forget the film. Its pictures and videos stay in the gallery."""
    f = _film(db, film_id)
    if f.status not in films.DONE and f.status not in films.WAITING:
        films.cancel(db, f)
    db.delete(f)
