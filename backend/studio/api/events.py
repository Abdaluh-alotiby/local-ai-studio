"""Event hub: tails the ``job_events`` table and fans events out to WebSocket subscribers.

The worker and download threads write events to the database; the gateway polls for new rows
every 200 ms. Because events are durable and numbered, a client that reconnects sends the
last ``seq`` it saw and receives everything after it, with no duplicates and no gaps.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from sqlalchemy import func, select

from studio.db import JobEvent, session_scope

log = logging.getLogger("studio.events")
POLL_INTERVAL = 0.2
REPLAY_LIMIT = 1000


def event_dict(ev: JobEvent) -> dict[str, Any]:
    return {"type": "event", "seq": ev.seq, "channel": ev.channel, "event": ev.type, "job_id": ev.job_id,
            "data": ev.data, "at": ev.created_at.isoformat()}


class EventHub:
    def __init__(self) -> None:
        self.subscribers: dict[str, set[asyncio.Queue]] = {"jobs": set(), "downloads": set(), "system": set()}
        self.last_seq = 0
        self._task: asyncio.Task | None = None

    def latest_seq(self) -> int:
        with session_scope() as sess:
            return int(sess.scalar(select(func.max(JobEvent.seq))) or 0)

    async def start(self) -> None:
        self.last_seq = await asyncio.to_thread(self.latest_seq)
        self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()

    def _fetch(self, after: int, channel: str | None = None, limit: int = 500) -> list[dict[str, Any]]:
        with session_scope() as sess:
            q = select(JobEvent).where(JobEvent.seq > after).order_by(JobEvent.seq).limit(limit)
            if channel:
                q = q.where(JobEvent.channel == channel)
            return [event_dict(e) for e in sess.scalars(q).all()]

    async def replay(self, channel: str, after: int) -> list[dict[str, Any]]:
        return await asyncio.to_thread(self._fetch, after, channel, REPLAY_LIMIT)

    async def _run(self) -> None:
        while True:
            try:
                events = await asyncio.to_thread(self._fetch, self.last_seq)
                for ev in events:
                    self.last_seq = ev["seq"]
                    for q in list(self.subscribers.get(ev["channel"], ())):
                        if q.qsize() < 2000:
                            q.put_nowait(ev)
            except Exception:  # noqa: BLE001
                log.exception("event hub poll failed")
            await asyncio.sleep(POLL_INTERVAL)

    def subscribe(self, channel: str) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue()
        self.subscribers[channel].add(q)
        return q

    def unsubscribe(self, channel: str, q: asyncio.Queue) -> None:
        self.subscribers[channel].discard(q)


hub = EventHub()
