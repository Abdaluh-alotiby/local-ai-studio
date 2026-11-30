"""User presets (saved parameter sets) plus the registry's model-aware quality presets."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from studio.api.deps import current_device, get_db
from studio.api.errors import ApiError
from studio.api.schemas import ERROR_RESPONSES, Deleted, PresetList, PresetOut
from studio.db import Device, Preset
from studio.inference.templates import ParamError, resolve_params
from studio.model_manager.registry import get_registry

router = APIRouter(prefix="/api/v1/presets", tags=["presets"], responses=ERROR_RESPONSES)


class PresetBody(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    model_id: str
    task: str
    params: dict[str, Any]


class PresetPatch(BaseModel):
    name: str | None = Field(default=None, max_length=100)
    params: dict[str, Any] | None = None


def _validate(model_id: str, task: str, params: dict[str, Any]) -> dict[str, Any]:
    try:
        model = get_registry().model(model_id)
    except KeyError:
        raise ApiError("unknown_model", "unknown model", 404) from None
    try:
        resolve_params(model, task, {"prompt": "x", **params})
    except ParamError as e:
        raise ApiError("invalid_parameters", "invalid preset parameters", 422, e.errors) from e
    return {k: v for k, v in params.items() if k not in ("prompt",)}


def preset_dict(p: Preset) -> dict:
    return {"id": p.id, "name": p.name, "model_id": p.model_id, "task": p.task, "params": p.params,
            "builtin": False, "created_at": p.created_at.isoformat()}


@router.get("", response_model=PresetList)
def list_presets(db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    reg = get_registry()
    builtin = [{"id": f"{mid}:{name}", "name": name.title(), "model_id": mid, "task": None,
                "params": params, "builtin": True}
               for mid, m in reg.models.items() for name, params in m.presets.items()]
    user = [preset_dict(p) for p in db.scalars(select(Preset).order_by(Preset.created_at.desc()))]
    return {"items": builtin + user}


@router.post("", status_code=201, response_model=PresetOut)
def create_preset(body: PresetBody, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    params = _validate(body.model_id, body.task, body.params)
    p = Preset(name=body.name, model_id=body.model_id, task=body.task, params=params)
    db.add(p)
    db.flush()
    return preset_dict(p)


@router.patch("/{pid}", response_model=PresetOut)
def patch_preset(pid: str, body: PresetPatch, db: Session = Depends(get_db),
                 _: Device = Depends(current_device)) -> dict:
    p = db.get(Preset, pid)
    if not p:
        raise ApiError("not_found", "preset not found", 404)
    if body.name is not None:
        p.name = body.name
    if body.params is not None:
        p.params = _validate(p.model_id, p.task, body.params)
    return preset_dict(p)


@router.delete("/{pid}", response_model=Deleted)
def delete_preset(pid: str, db: Session = Depends(get_db), _: Device = Depends(current_device)) -> dict:
    p = db.get(Preset, pid)
    if not p:
        raise ApiError("not_found", "preset not found", 404)
    db.delete(p)
    return {"deleted": pid}
