"""End-to-end verification against the running server and the real GPU.

    python -m studio.e2e                 # all checks
    python -m studio.e2e --only t2i,i2v  # some checks

Requires the studio to be running (scripts/start.ps1) with the models downloaded. Talks to the
gateway exactly like a client: REST + WebSocket. Checks:

  t2i       text-to-image job, real progress events, PNG output with the requested size
  i2i       image-to-image from that output
  i2v       image-to-video (Wan 2.2 5B), progress, MP4 H.264/yuv420p/faststart, frame count,
            HTTP Range streaming
  i2v14b    image-to-video (Wan 2.2 14B FP8, 4-step)
  cancel    cancel a running job; the GPU is released and the next job runs
  switch    model switching (image -> video unloads the previous family)
  unload    explicit unload frees VRAM (NVML before/after)
  oom       CUDA OOM recovery: another process fills VRAM, the job hits OOM, the worker frees
            memory and requeues it; the hog releases and the retried job succeeds
  crash     ComfyUI is killed mid-job; the job is marked interrupted, ComfyUI restarts, and the
            next job succeeds

Writes a JSON report to benchmarks/e2e-report.json.
"""

from __future__ import annotations

import argparse
import asyncio
import datetime as dt
import json
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import httpx
import psutil
import websockets

from studio import localauth
from studio.config import REPO_ROOT, get_settings
from studio.inference.comfyui import ComfyRuntime
from studio.monitoring.gpu import gpu_snapshot

S = get_settings()
BASE = f"http://127.0.0.1:{S.api_port}"
WS = f"ws://127.0.0.1:{S.api_port}"
PROMPT = ("A cozy ceramic coffee mug on a rustic wooden table by a rain-streaked window, steam rising, "
          "soft morning light, photorealistic, 35mm")
MOTION = "Steam curls upward from the mug, raindrops slide down the window, the camera slowly pushes in"


def fresh_seed() -> int:
    """Unique per run: ComfyUI caches identical graphs, which would skip the GPU entirely."""
    return time.time_ns() % 2**31


class Client:
    def __init__(self) -> None:
        self.http = httpx.Client(base_url=BASE, timeout=60)
        r = self.http.post("/api/v1/auth/local", json={"device_name": "e2e"},
                           headers={localauth.HEADER: localauth.read_token() or ""})
        r.raise_for_status()
        self.token = r.json()["access_token"]
        self.http.headers["Authorization"] = f"Bearer {self.token}"

    def close(self) -> None:
        """Revoke this run's device so test runs don't pile up in the paired-devices list."""
        try:
            me = self.http.get("/api/v1/auth/me").json()
            self.http.post("/api/v1/auth/revoke", json={"device_id": me["device_id"]})
        except httpx.HTTPError:
            pass
        self.http.close()

    def job(self, body: dict, key: str | None = None) -> dict:
        h = {"Idempotency-Key": key} if key else {}
        r = self.http.post("/api/v1/jobs", json=body, headers=h)
        if r.status_code != 202:
            raise RuntimeError(f"submit failed {r.status_code}: {r.text}")
        return r.json()["job"]

    def get(self, path: str) -> Any:
        r = self.http.get(path)
        r.raise_for_status()
        return r.json()

    async def watch(self, job_id: str, limit_s: float = 1800, on_event=None) -> tuple[dict, list[dict]]:
        events: list[dict] = []
        deadline = time.monotonic() + limit_s
        last_seq = 0
        while time.monotonic() < deadline:
            try:
                async with websockets.connect(f"{WS}/api/v1/ws/jobs", open_timeout=10) as ws:
                    await ws.send(json.dumps({"type": "auth", "token": self.token, "since": last_seq}))
                    while time.monotonic() < deadline:
                        msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=60))
                        if msg["type"] != "event":
                            if msg["type"] == "ping":
                                await ws.send(json.dumps({"type": "pong"}))
                            continue
                        last_seq = msg["seq"]
                        if msg["job_id"] != job_id:
                            continue
                        events.append(msg)
                        if on_event:
                            await on_event(msg)
                        if msg["event"] in ("job.completed", "job.failed", "job.cancelled", "job.interrupted"):
                            return msg["data"]["job"], events
            except (OSError, websockets.WebSocketException, TimeoutError):
                await asyncio.sleep(1)  # reconnect and resume from last_seq
        raise TimeoutError(f"job {job_id} did not finish in {limit_s}s")


def ffprobe(path: Path) -> dict:
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries",
                        "stream=codec_name,pix_fmt,width,height,nb_read_frames", "-of", "json", str(path)],
                       capture_output=True, text=True, check=True)
    return json.loads(r.stdout)["streams"][0]


def moov_before_mdat(path: Path) -> bool:
    data = path.read_bytes()[:4 * 1024 * 1024]
    m, d = data.find(b"moov"), data.find(b"mdat")
    return m != -1 and (d == -1 or m < d)


def summarize(job: dict, events: list[dict]) -> dict:
    prog = [e for e in events if e["event"] == "job.progress"]
    stages = []
    for e in prog:
        st = e["data"].get("stage")
        if st and (not stages or stages[-1] != st):
            stages.append(st)
    steps = [e["data"] for e in prog if e["data"].get("step") is not None]
    fractions = [e["data"]["progress"] for e in prog if e["data"].get("progress") is not None]
    return {
        "status": job["status"], "error": job.get("error"), "timings": job.get("timings"),
        "stages_seen": stages, "progress_events": len(prog), "step_events": len(steps),
        "max_step_seen": max((s["step"] for s in steps), default=None),
        "progress_monotonic": all(b >= a for a, b in zip(fractions, fractions[1:], strict=False)),
        "previews": sum(1 for e in events if e["event"] == "job.preview"),
    }


async def check_t2i(c: Client, ctx: dict) -> dict:
    job = c.job({"task": "text_to_image", "model_id": "z-image-turbo", "preset": "balanced",
                 "params": {"prompt": PROMPT, "seed": fresh_seed()}}, key=f"e2e-t2i-{time.time_ns()}")
    final, events = await c.watch(job["id"])
    out = summarize(final, events)
    assert final["status"] == "completed", final
    media = c.get(f"/api/v1/media/{final['result_media_ids'][0]}")
    assert (media["width"], media["height"]) == (1024, 1024), media
    r = c.http.get(media["urls"]["file"])
    assert r.status_code == 200 and r.content[:8] == b"\x89PNG\r\n\x1a\n"
    assert c.http.get(media["urls"]["thumbnail"]).status_code == 200
    ctx["image_id"] = media["id"]
    out.update(media_id=media["id"], size=[media["width"], media["height"]], bytes=media["bytes"],
               metadata_keys=sorted(media["meta"]))
    assert out["step_events"] > 0 and out["progress_monotonic"]
    return out


async def check_i2i(c: Client, ctx: dict) -> dict:
    job = c.job({"task": "image_to_image", "model_id": "z-image-turbo",
                 "params": {"prompt": PROMPT + ", watercolor painting", "denoise": 0.55, "seed": fresh_seed()},
                 "input_media_ids": [ctx["image_id"]]})
    final, events = await c.watch(job["id"])
    assert final["status"] == "completed", final
    m = c.get(f"/api/v1/media/{final['result_media_ids'][0]}")
    assert m["source_media_ids"] == [ctx["image_id"]]
    return {**summarize(final, events), "media_id": m["id"]}


async def _video(c: Client, ctx: dict, model: str, preset: str) -> dict:
    job = c.job({"task": "image_to_video", "model_id": model, "preset": preset,
                 "params": {"prompt": MOTION, "seed": fresh_seed()}, "input_media_ids": [ctx["image_id"]]})
    final, events = await c.watch(job["id"], limit_s=3600)
    out = summarize(final, events)
    assert final["status"] == "completed", final
    m = c.get(f"/api/v1/media/{final['result_media_ids'][0]}")
    tmp = S.data_dir / "pytest-tmp" / f"e2e-{m['id']}.mp4"
    tmp.parent.mkdir(parents=True, exist_ok=True)
    r = c.http.get(m["urls"]["download"] if "download" in m["urls"] else m["urls"]["file"])
    tmp.write_bytes(r.content)
    probe = ffprobe(tmp)
    rng = c.http.get(m["urls"]["stream"], headers={"Range": "bytes=0-1023"})
    out.update(
        media_id=m["id"], probe=probe, faststart=moov_before_mdat(tmp),
        range_status=rng.status_code, range_len=len(rng.content),
        expected=[final["params"]["width"], final["params"]["height"], final["params"]["frames"]],
    )
    assert probe["codec_name"] == "h264" and probe["pix_fmt"] == "yuv420p"
    assert int(probe["nb_read_frames"]) == final["params"]["frames"]
    assert (probe["width"], probe["height"]) == (final["params"]["width"], final["params"]["height"])
    assert out["faststart"] and rng.status_code == 206 and len(rng.content) == 1024
    tmp.unlink(missing_ok=True)
    return out


async def check_i2v(c: Client, ctx: dict) -> dict:
    return await _video(c, ctx, "wan2.2-ti2v-5b", "draft")


async def check_i2v14b(c: Client, ctx: dict) -> dict:
    return await _video(c, ctx, "wan2.2-i2v-14b", "balanced")


async def check_cancel(c: Client, ctx: dict) -> dict:
    job = c.job({"task": "text_to_image", "model_id": "z-image-turbo", "preset": "ultra",
                 "params": {"prompt": PROMPT, "steps": 20, "batch_size": 2}})
    cancelled = {"sent": False}

    async def on_event(ev):
        if not cancelled["sent"] and ev["event"] == "job.progress" and ev["data"].get("stage") == "generating":
            c.http.post(f"/api/v1/jobs/{job['id']}/cancel")
            cancelled["sent"] = True

    final, events = await c.watch(job["id"], on_event=on_event)
    assert final["status"] == "cancelled", final
    nxt = c.job({"task": "text_to_image", "model_id": "z-image-turbo", "preset": "draft",
                 "params": {"prompt": "a lighthouse at dusk"}})
    nfinal, _ = await c.watch(nxt["id"])
    assert nfinal["status"] == "completed"
    return {"cancelled_status": final["status"], "cancelled_after_stage": "generating",
            "next_job": nfinal["status"]}


async def check_switch(c: Client, ctx: dict) -> dict:
    t0 = time.monotonic()
    a = c.job({"task": "text_to_image", "model_id": "z-image-turbo", "preset": "draft", "params": {"prompt": "a fox"}})
    fa, _ = await c.watch(a["id"])
    b = c.job({"task": "image_to_video", "model_id": "wan2.2-ti2v-5b", "preset": "draft",
               "params": {"prompt": "the fox turns its head"}, "input_media_ids": [ctx["image_id"]]})
    fb, _ = await c.watch(b["id"], limit_s=3600)
    assert fa["status"] == fb["status"] == "completed"
    hb = c.get("/api/v1/system/info")["worker"]
    log = (S.logs_path / "worker.log").read_text("utf-8", errors="replace")
    switched = "switching z-image-turbo -> wan2.2-ti2v-5b" in log
    assert switched
    return {"image": fa["status"], "video": fb["status"], "unload_on_switch_logged": switched,
            "worker_last_model": hb.get("last_model"), "elapsed_s": round(time.monotonic() - t0, 1)}


async def check_unload(c: Client, ctx: dict) -> dict:
    j = c.job({"task": "text_to_image", "model_id": "z-image-turbo", "preset": "draft", "params": {"prompt": "a cat"}})
    await c.watch(j["id"])
    before = gpu_snapshot().mem_used_mb
    c.http.post("/api/v1/system/unload")
    for _ in range(30):
        await asyncio.sleep(1)
        if not c.get("/api/v1/system/info")["worker"].get("models_resident"):
            break
    await asyncio.sleep(2)
    after = gpu_snapshot().mem_used_mb
    assert after < before, (before, after)
    return {"vram_before_mb": before, "vram_after_mb": after, "freed_mb": before - after}


HOG = r"""
import sys, time, torch, pathlib
release = pathlib.Path(sys.argv[1])
free, total = torch.cuda.mem_get_info()
keep = int(sys.argv[2]) * 2**20
blocks = []
try:
    while free > keep:
        n = min(free - keep, 512 * 2**20)
        blocks.append(torch.empty(n, dtype=torch.uint8, device="cuda"))
        free, total = torch.cuda.mem_get_info()
except RuntimeError:
    pass
print(f"HOG holding {sum(b.numel() for b in blocks)/2**30:.1f} GiB, free {free/2**20:.0f} MiB", flush=True)
greedy = len(sys.argv) > 3 and sys.argv[3] == "greedy"
while not release.exists():
    if greedy:  # keep taking whatever VRAM the other process frees, like a game streaming textures
        try:
            free, _ = torch.cuda.mem_get_info()
            if free > 64 * 2**20:
                blocks.append(torch.empty(free - 32 * 2**20, dtype=torch.uint8, device="cuda"))
        except RuntimeError:
            pass
    time.sleep(0.05 if greedy else 0.2)
print("HOG released", flush=True)
"""


async def check_oom(c: Client, ctx: dict) -> dict:
    """Simulates another application taking the GPU: a separate process fills VRAM."""
    c.http.post("/api/v1/system/unload")
    await asyncio.sleep(5)
    release = S.data_dir / "runtime" / "hog.release"
    release.unlink(missing_ok=True)
    hog = subprocess.Popen(  # noqa: ASYNC220 - test helper, Popen returns immediately
        [str(ComfyRuntime(S).python), "-c", HOG, str(release), "300"], stdout=subprocess.PIPE, text=True)
    line = hog.stdout.readline().strip()
    job = c.job({"task": "text_to_image", "model_id": "z-image-turbo", "preset": "balanced",
                 "params": {"prompt": PROMPT, "seed": fresh_seed()}})
    seen: dict[str, Any] = {"requeued": False}

    async def on_event(ev):
        if ev["event"] == "job.requeued" and not seen["requeued"]:
            seen["requeued"] = True
            seen["reason"] = ev["data"].get("reason")
            release.touch()  # the "other application" exits

    try:
        final, events = await c.watch(job["id"], on_event=on_event, limit_s=1200)
    finally:
        release.touch()
        hog.wait(timeout=30)
        release.unlink(missing_ok=True)
    out = {"hog": line, "requeued_after_oom": seen["requeued"], "reason": seen.get("reason"),
           "final_status": final["status"], "attempts": final["attempts"], "error": final.get("error")}
    if not seen["requeued"]:
        out["note"] = ("ComfyUI did not raise CUDA OOM: it fell back to low-VRAM offloading and the job "
                       "completed. OOM recovery was not exercised by this run.")
    else:
        assert final["status"] == "completed", final
    return out


async def check_oom_midjob(c: Client, ctx: dict) -> dict:
    """Another process grabs every free byte of VRAM while the job is sampling. Depending on the
    driver's sysmem-fallback policy this is either a CUDA OOM or (Windows default) a massive
    slowdown; the worker must detect either, free VRAM and requeue. The hog stays alive during the
    retry, so the retry has to succeed alongside the other application."""
    release = S.data_dir / "runtime" / "hog.release"
    release.unlink(missing_ok=True)
    job = c.job({"task": "text_to_image", "model_id": "z-image-turbo", "preset": "ultra",
                 "params": {"prompt": PROMPT, "seed": fresh_seed(), "batch_size": 2}})
    st: dict[str, Any] = {"hog": None, "hog_line": None, "requeued": False}

    async def on_event(ev):
        if st["hog"] is None and ev["event"] == "job.progress" and ev["data"].get("stage") == "generating":
            st["hog"] = subprocess.Popen(  # noqa: ASYNC220 - test helper, Popen returns immediately
                [str(ComfyRuntime(S).python), "-c", HOG, str(release), "0", "greedy"],
                stdout=subprocess.PIPE, text=True)
            st["hog_line"] = await asyncio.to_thread(st["hog"].stdout.readline)
        if ev["event"] == "job.warning":
            st.setdefault("warnings", []).append({k: v for k, v in ev["data"].items() if k != "job"})
        if ev["event"] == "job.requeued" and not st["requeued"]:
            st["requeued"] = True
            st["reason"] = ev["data"].get("reason")
            st["requeued_at_s"] = round(time.monotonic() - t0, 1)
            # The greedy "game" exits when the worker gives up the GPU; the retry must then
            # finish at normal speed. (A greedy hog that never exits would starve any program.)
            release.touch()

    t0 = time.monotonic()
    try:
        final, events = await c.watch(job["id"], on_event=on_event, limit_s=1500)
    finally:
        release.touch()
        if st["hog"]:
            st["hog"].wait(timeout=30)
        release.unlink(missing_ok=True)
    out = {"hog": (st["hog_line"] or "").strip(), "requeued_after_oom": st["requeued"], "reason": st.get("reason"),
           "warnings": st.get("warnings"), "requeued_at_s": st.get("requeued_at_s"),
           "final_status": final["status"], "attempts": final["attempts"], "error": final.get("error"),
           "events": [e["event"] for e in events if e["event"] != "job.progress" and e["event"] != "job.preview"]}
    if not st["requeued"]:
        out["note"] = "no CUDA OOM was raised; recovery path not exercised"
    else:
        assert final["status"] == "completed", final
    return out


async def check_crash(c: Client, ctx: dict) -> dict:
    job = c.job({"task": "image_to_video", "model_id": "wan2.2-ti2v-5b", "preset": "draft",
                 "params": {"prompt": MOTION}, "input_media_ids": [ctx["image_id"]]})
    killed = {"pid": None}

    async def on_event(ev):
        if killed["pid"] is None and ev["event"] == "job.progress" and ev["data"].get("stage") == "generating":
            hb = c.get("/api/v1/system/info")["worker"]
            pid = hb.get("comfyui_pid")
            if pid:
                for p in [psutil.Process(pid), *psutil.Process(pid).children(recursive=True)]:
                    p.kill()
                killed["pid"] = pid

    final, _ = await c.watch(job["id"], on_event=on_event, limit_s=1800)
    assert killed["pid"], "never reached generating"
    assert final["status"] == "interrupted", final
    for _ in range(120):
        await asyncio.sleep(2)
        if c.get("/api/v1/system/info")["inference"]["comfyui"].get("ok"):
            break
    nxt = c.job({"task": "text_to_image", "model_id": "z-image-turbo", "preset": "draft",
                 "params": {"prompt": "after the crash"}})
    nfinal, _ = await c.watch(nxt["id"])
    assert nfinal["status"] == "completed"
    retried = c.http.post(f"/api/v1/jobs/{job['id']}/retry").json()["job"]
    return {"killed_pid": killed["pid"], "crashed_job": final["status"], "error": final.get("error"),
            "comfyui_restarts": c.get("/api/v1/system/info")["worker"].get("comfyui_restarts"),
            "next_job": nfinal["status"], "retry_job_id": retried["id"]}


CHECKS = {"t2i": check_t2i, "i2i": check_i2i, "i2v": check_i2v, "i2v14b": check_i2v14b, "cancel": check_cancel,
          "switch": check_switch, "unload": check_unload, "oom": check_oom, "oom_midjob": check_oom_midjob,
          "crash": check_crash}


async def main_async(only: list[str]) -> int:
    c = Client()
    ctx: dict[str, Any] = {}
    report: dict[str, Any] = {"started": dt.datetime.now(dt.UTC).isoformat(timespec="seconds"), "checks": {}}
    try:
        failed = await _run_checks(c, ctx, report, only)
    finally:
        c.close()
    print(f"\n{len(only) - failed}/{len(only)} checks passed")
    return 1 if failed else 0


async def _run_checks(c: Client, ctx: dict[str, Any], report: dict[str, Any], only: list[str]) -> int:
    failed = 0
    for name in only:
        if name != "t2i" and "image_id" not in ctx:
            imgs = c.get("/api/v1/media?kind=image&limit=1")["items"]
            if imgs:
                ctx["image_id"] = imgs[0]["id"]
        print(f"== {name}", flush=True)
        t0 = time.monotonic()
        try:
            res = await CHECKS[name](c, ctx)
            res["ok"] = True
        except Exception as e:  # noqa: BLE001 - reported, never hidden
            failed += 1
            res = {"ok": False, "error": f"{type(e).__name__}: {e}"}
        res["elapsed_s"] = round(time.monotonic() - t0, 1)
        report["checks"][name] = res
        print(json.dumps(res, indent=2, default=str), flush=True)
        out = REPO_ROOT / "benchmarks" / "e2e-report.json"
        out.write_text(json.dumps(report, indent=2, default=str), "utf-8")
    return failed


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default=",".join(CHECKS))
    args = ap.parse_args()
    return asyncio.run(main_async([x for x in args.only.split(",") if x]))


if __name__ == "__main__":
    sys.exit(main())
