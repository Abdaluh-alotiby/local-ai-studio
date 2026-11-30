"""Pairing and token endpoints."""

from __future__ import annotations

import base64
import io
import json
import platform
import socket

import psutil
import qrcode
from fastapi import APIRouter, Depends, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from studio.api.deps import client_ip, current_device, get_db, require_local_bootstrap, require_local_caller
from studio.api.errors import ApiError
from studio.api.schemas import ERROR_RESPONSES, DeviceList, Me, PairingCode, Revoked, TokenPairOut
from studio.auth import TokenPair, create_pairing_code, pair_device, pair_local, refresh, revoke_device
from studio.config import get_settings
from studio.db import Device

router = APIRouter(prefix="/api/v1/auth", tags=["auth"], responses=ERROR_RESPONSES)


class PairBody(BaseModel):
    code: str = Field(min_length=6, max_length=20)
    device_name: str = Field(min_length=1, max_length=100)
    platform: str = Field(pattern="^(ios|android|desktop|other)$")


class RefreshBody(BaseModel):
    refresh_token: str = Field(min_length=20, max_length=200)


class RevokeBody(BaseModel):
    device_id: str


class LocalBody(BaseModel):
    device_name: str = Field(default="This PC", max_length=100)


def _tokens(p: TokenPair) -> dict:
    return {
        "access_token": p.access_token, "access_expires_at": p.access_expires_at.isoformat(),
        "refresh_token": p.refresh_token, "refresh_expires_at": p.refresh_expires_at.isoformat(),
        "device_id": p.device_id, "token_type": "Bearer",
    }


def server_urls() -> list[str]:
    """Candidate URLs a phone can use: Tailscale (100.64.0.0/10) first, then private LAN IPv4."""
    port = get_settings().api_port
    tailscale, lan = [], []
    for _name, addrs in psutil.net_if_addrs().items():
        for a in addrs:
            if a.family != socket.AF_INET or a.address.startswith(("127.", "169.254.")):
                continue
            first, second = (int(x) for x in a.address.split(".")[:2])
            if first == 100 and 64 <= second <= 127:
                tailscale.append(f"http://{a.address}:{port}")
            elif first == 10 or (first == 172 and 16 <= second <= 31) or (first == 192 and second == 168):
                lan.append(f"http://{a.address}:{port}")
    return tailscale + lan


@router.post("/pairing-code", dependencies=[Depends(require_local_caller)], response_model=PairingCode)
def new_pairing_code(db: Session = Depends(get_db)) -> dict:
    code, expires = create_pairing_code(db)
    payload = {"v": 1, "name": platform.node(), "urls": server_urls(), "code": code}
    uri = "localaistudio://pair?d=" + base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
    return {"code": f"{code[:4]}-{code[4:]}", "expires_at": expires.isoformat(), "urls": payload["urls"],
            "qr_uri": uri}


@router.get("/pairing-qr.png", dependencies=[Depends(require_local_caller)])
def pairing_qr(db: Session = Depends(get_db)) -> Response:
    data = new_pairing_code(db)
    img = qrcode.make(data["qr_uri"], box_size=8, border=2)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return Response(buf.getvalue(), media_type="image/png",
                    headers={"Cache-Control": "no-store", "X-Pairing-Code": data["code"]})


@router.post("/pair", response_model=TokenPairOut)
def pair(body: PairBody, request: Request, db: Session = Depends(get_db)) -> dict:
    return _tokens(pair_device(db, body.code, body.device_name, body.platform, client_ip(request)))


@router.post("/local", dependencies=[Depends(require_local_bootstrap)], response_model=TokenPairOut)
def local(body: LocalBody, db: Session = Depends(get_db)) -> dict:
    """Token for the desktop app running on the server machine. Still a normal, revocable device."""
    return _tokens(pair_local(db, body.device_name, "desktop"))


@router.post("/refresh", response_model=TokenPairOut)
def do_refresh(body: RefreshBody, db: Session = Depends(get_db)) -> dict:
    return _tokens(refresh(db, body.refresh_token))


@router.post("/revoke", response_model=Revoked)
def revoke(body: RevokeBody, request: Request, db: Session = Depends(get_db),
           dev: Device = Depends(current_device)) -> dict:
    revoke_device(db, body.device_id, dev.id, client_ip(request))
    return {"revoked": body.device_id}


@router.get("/devices", response_model=DeviceList)
def devices(db: Session = Depends(get_db), dev: Device = Depends(current_device)) -> dict:
    rows = db.scalars(select(Device).order_by(Device.created_at.desc())).all()
    return {"items": [{
        "id": d.id, "name": d.name, "platform": d.platform, "created_at": d.created_at.isoformat(),
        "last_seen_at": d.last_seen_at.isoformat() if d.last_seen_at else None,
        "revoked": d.revoked_at is not None, "current": d.id == dev.id,
    } for d in rows]}


@router.get("/me", response_model=Me)
def me(dev: Device = Depends(current_device)) -> dict:
    if dev.revoked_at:
        raise ApiError("device_revoked", "revoked", 401)
    return {"device_id": dev.id, "name": dev.name, "platform": dev.platform}
