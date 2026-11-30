"""Worker recovery logic without a GPU: stall watchdog and OOM/stall requeue bookkeeping."""

from __future__ import annotations

import asyncio
import time

from studio import worker as worker_mod
from studio.db import Job, JobEvent, session_scope
from studio.jobqueue import claim_next, enqueue


class FakeProvider:
    def __init__(self) -> None:
        self.cancelled: list[str] = []
        self.freed = 0

    async def cancel(self, job_id: str) -> None:
        self.cancelled.append(job_id)

    async def free_memory(self, unload_models: bool = True) -> None:
        self.freed += 1


def _worker() -> worker_mod.Worker:
    w = worker_mod.Worker()
    w.provider = FakeProvider()  # type: ignore[assignment]
    return w


def _state(step_ago: float, durations: list[float]) -> dict:
    return {"step_at": time.monotonic() - step_ago, "step_durations": durations, "stalled": None}


def test_stall_detected_when_step_far_slower_than_median():
    w = _worker()
    st = _state(step_ago=70, durations=[1.5, 1.6, 1.7])  # limit = max(60, 8 * 1.6) = 60
    asyncio.run(asyncio.wait_for(w._watch_stall("j1", st), timeout=10))
    assert w.provider.cancelled == ["j1"]
    assert st["stalled"]["limit_s"] == 60.0 and st["stalled"]["waited_s"] >= 70


def test_no_stall_for_normal_slow_steps():
    w = _worker()
    st = _state(step_ago=100, durations=[30.0, 31.0, 29.0])  # 14B video: limit = 8 * 30 = 240 s

    async def run():
        task = asyncio.create_task(w._watch_stall("j2", st))
        await asyncio.sleep(2.5)
        task.cancel()

    asyncio.run(run())
    assert w.provider.cancelled == [] and st["stalled"] is None


def test_first_step_uses_generous_limit():
    w = _worker()
    st = _state(step_ago=300, durations=[])  # model init can be slow; limit is STALL_FIRST_STEP_S

    async def run():
        task = asyncio.create_task(w._watch_stall("j3", st))
        await asyncio.sleep(2.5)
        task.cancel()

    asyncio.run(run())
    assert st["stalled"] is None


def test_stall_recovery_requeues_once_then_fails_with_advice():
    with session_scope() as s:
        job, _ = enqueue(s, device_id=None, task="text_to_image", model_id="z-image-turbo", params={"prompt": "a"})
        jid = job.id
    with session_scope() as s:
        claim_next(s)
    w = _worker()
    asyncio.run(w._recover_memory(jid, 0, "gpu_stalled", {"waited_s": 90}))
    with session_scope() as s:
        j = s.get(Job, jid)
        assert j.status == "queued" and j.oom_retries == 1
        kinds = [e.type for e in s.query(JobEvent).filter(JobEvent.job_id == jid)]
        assert "job.warning" in kinds and "job.requeued" in kinds
    with session_scope() as s:
        claim_next(s)
    asyncio.run(w._recover_memory(jid, 1, "gpu_stalled", {"waited_s": 90}))
    with session_scope() as s:
        j = s.get(Job, jid)
        assert j.status == "failed" and j.error_code == "gpu_stalled"
    assert w.provider.freed == 2
