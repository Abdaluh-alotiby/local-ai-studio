"""Authenticated WebSockets: /ws/jobs, /ws/downloads, /ws/system.

Protocol (JSON text frames):

    client -> {"type": "auth", "token": "<access token>", "since": <last seq or 0>}   (within 10 s)
    server -> {"type": "ready", "seq": <latest seq>}
    server -> {"type": "event", "seq": n, "event": "job.progress", "job_id": ..., "data": {...}}
    server -> {"type": "telemetry", ...}          (/ws/system only, every second)
    server -> {"type": "ping", "t": ...}          (every 15 s; client answers {"type": "pong"})

Tokens are sent in the first message rather than the URL so they never appear in logs.
Events are replayed from ``since`` so a reconnecting client misses nothing; ``seq`` lets the
client drop duplicates.
"""

from __future__ import annotations

import asyncio
import json
import time

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from studio.api.events import hub
from studio.api.routes_system import queue_summary, worker_status
from studio.auth import AuthError, authenticate
from studio.db import session_scope
from studio.monitoring.gpu import gpu_snapshot, memory_snapshot

router = APIRouter(prefix="/api/v1/ws")
AUTH_TIMEOUT = 10
PING_EVERY = 15


async def _authenticate(ws: WebSocket) -> int | None:
    await ws.accept()
    try:
        raw = await asyncio.wait_for(ws.receive_text(), timeout=AUTH_TIMEOUT)
        msg = json.loads(raw)
        if msg.get("type") != "auth":
            raise AuthError("unauthorized", "first message must be auth")

        def check() -> None:
            with session_scope() as sess:
                authenticate(sess, str(msg.get("token", "")))

        await asyncio.to_thread(check)
        return int(msg.get("since") or 0)
    except (TimeoutError, json.JSONDecodeError, AuthError, ValueError) as e:
        code = getattr(e, "code", "unauthorized")
        await ws.send_text(json.dumps({"type": "error", "code": code, "message": str(e) or "auth failed"}))
        await ws.close(code=4401)
        return None


async def _serve(ws: WebSocket, channel: str, telemetry: bool = False) -> None:
    since = await _authenticate(ws)
    if since is None:
        return
    q = hub.subscribe(channel)
    try:
        sent = since
        await ws.send_text(json.dumps({"type": "ready", "seq": hub.last_seq}))
        if since:
            for ev in await hub.replay(channel, since):
                await ws.send_text(json.dumps(ev))
                sent = ev["seq"]

        async def reader() -> None:
            while True:
                msg = await ws.receive_text()
                if len(msg) > 4096:
                    await ws.close(code=1009)
                    return

        read_task = asyncio.create_task(reader())
        last_ping = last_tel = time.monotonic()
        while not read_task.done():
            try:
                ev = await asyncio.wait_for(q.get(), timeout=1.0)
                if ev["seq"] > sent:
                    await ws.send_text(json.dumps(ev))
                    sent = ev["seq"]
            except TimeoutError:
                pass
            nowm = time.monotonic()
            if telemetry and nowm - last_tel >= 1.0:
                last_tel = nowm

                def tel() -> dict:
                    with session_scope() as sess:
                        return {"type": "telemetry", "gpu": gpu_snapshot().__dict__, "memory": memory_snapshot(),
                                "queue": queue_summary(sess), "worker": worker_status(sess)}

                await ws.send_text(json.dumps(await asyncio.to_thread(tel), default=str))
            if nowm - last_ping >= PING_EVERY:
                last_ping = nowm
                await ws.send_text(json.dumps({"type": "ping", "t": time.time()}))
        read_task.cancel()
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        hub.unsubscribe(channel, q)


@router.websocket("/jobs")
async def ws_jobs(ws: WebSocket) -> None:
    await _serve(ws, "jobs")


@router.websocket("/downloads")
async def ws_downloads(ws: WebSocket) -> None:
    await _serve(ws, "downloads")


@router.websocket("/system")
async def ws_system(ws: WebSocket) -> None:
    await _serve(ws, "system", telemetry=True)
