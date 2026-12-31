"""GPU worker process: ``python -m studio.worker``.

Runs separately from the FastAPI gateway so inference can never block the API. It:

* claims one job at a time from the persistent queue,
* runs it through the inference provider (ComfyUI) and records real progress events,
* stores outputs (faststart MP4 / PNG) with thumbnails and full reproducibility metadata,
* unloads models after an idle period and when switching between model families,
* recovers from CUDA out-of-memory: frees VRAM, unloads models and retries the job once,
* restarts ComfyUI if it crashes and marks the affected job interrupted,
* publishes a heartbeat so the API can report worker health,
* keeps Windows from sleeping while jobs are pending (never changes the power plan).
"""

from __future__ import annotations

import asyncio
import logging
import os
import signal
import subprocess
import time
from contextlib import nullcontext
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm.exc import StaleDataError

from studio import accounts, extend, film, persona, prompts
from studio.config import get_settings
from studio.db import Film, Job, Media, get_setting, init_db, now, session_scope, set_setting
from studio.inference.base import Cancelled, OutOfMemory, ProgressEvent, ProviderError, ProviderUnavailable, RunRequest
from studio.inference.comfyui import ComfyRuntime, ComfyUIProvider
from studio.inference.pixel_runtime import NATIVE_TEMPLATES, run_pixel_job
from studio.inference.templates import build_graph, load_template
from studio.jobqueue import DREAMER_TASKS, claim_next, emit, finish, recover_interrupted, requeue_front, set_progress
from studio.media import ingest_output, safe_path
from studio.model_manager.downloader import file_status
from studio.model_manager.registry import get_registry
from studio.monitoring.gpu import gpu_snapshot
from studio.monitoring.power import hold_awake, release_awake


def same_weights(a: str, b: str) -> bool:
    """True when two registry models load exactly the same files (so no unload is needed between them)."""
    if a == b:
        return True
    reg = get_registry()
    try:
        return set(reg.model(a).files) == set(reg.model(b).files)
    except KeyError:
        return False

log = logging.getLogger("studio.worker")
PROGRESS_MIN_INTERVAL = 0.3
PREVIEW_MIN_INTERVAL = 1.0
MAX_OOM_RETRIES = 1  # shared by CUDA OOM and stall recoveries (Job.oom_retries)

# Stall watchdog. On Windows the NVIDIA driver's default "sysmem fallback" pages VRAM into shared
# system memory instead of raising CUDA OOM when another process takes GPU memory mid-job. Measured
# on the RTX 5080: Z-Image steps went from about 1.6 s to 105 s, and the job took 11 minutes instead of 20 s.
# A sampler step that takes STALL_FACTOR times the median of the previous steps (and at least
# STALL_MIN_S) is treated like an OOM: interrupt, free VRAM, requeue once. ComfyUI then plans the
# retry around the memory that is actually free, which measured 27.7 s with only 300 MB free.
STALL_FACTOR = 8.0
STALL_MIN_S = 60.0
STALL_FIRST_STEP_S = 900.0  # the first step of each sampler includes model loading/initialization
LOW_VRAM_WARN_MB = 4096


class Worker:
    def __init__(self) -> None:
        self.s = get_settings()
        self.runtime = ComfyRuntime(self.s)
        self.provider = ComfyUIProvider(self.s)
        self.reg = get_registry()
        self.last_model: str | None = None
        self.models_resident = False
        self.last_activity = time.monotonic()
        self.current_job: str | None = None
        self.comfy_restarts = 0
        self.stopping = False

    # ---- lifecycle -------------------------------------------------------------------------
    async def start(self) -> None:
        self.s.ensure_dirs()
        targets = accounts.users() if self.s.account_mode else [None]
        for user_id in targets:
            with accounts.scope(user_id) if user_id else nullcontext():
                (self.s.media_path / "tmp" / "previews").mkdir(parents=True, exist_ok=True)
                with session_scope() as sess:
                    n = recover_interrupted(sess)
                    if n:
                        log.warning("marked %d job(s) interrupted after restart", n)
        await self.runtime.ensure_running()
        tasks = [asyncio.create_task(self._heartbeat()), asyncio.create_task(self._watch_runtime())]
        try:
            await self._loop()
        finally:
            release_awake()
            for t in tasks:
                t.cancel()

    async def _heartbeat(self) -> None:
        while True:
            up = await self.runtime.is_up()
            for user_id in accounts.users() if self.s.account_mode else [None]:
                with accounts.scope(user_id) if user_id else nullcontext():
                    with session_scope() as sess:
                        set_setting(sess, "worker_heartbeat", {
                            "at": now().isoformat(), "pid": os.getpid(), "comfyui_up": up,
                            "comfyui_pid": self.runtime.pid(), "current_job": self.current_job,
                            "last_model": self.last_model, "models_resident": self.models_resident,
                            "comfyui_restarts": self.comfy_restarts,
                        })
            await asyncio.sleep(5)

    async def _watch_runtime(self) -> None:
        """Automatic recovery: restart ComfyUI if it dies."""
        while not self.stopping:
            await asyncio.sleep(5)
            if not await self.runtime.is_up():
                log.error("ComfyUI is not responding; restarting")
                self.comfy_restarts += 1
                self.models_resident = False
                try:
                    await self.runtime.ensure_running()
                except ProviderUnavailable as e:
                    log.error("ComfyUI restart failed: %s", e)

    async def _films(self) -> None:
        """Move films along (studio.film queues their next steps) and join the clips of any that are ready."""
        ready: list[tuple[str, list[tuple[str, str]]]] = []
        with session_scope() as sess:
            for f in sess.scalars(select(Film).where(Film.status.in_(film.ACTIVE))).all():
                if film.advance(sess, f):
                    try:
                        ready.append((f.id, film.clip_paths(sess, f)))
                    except film.FilmError as e:
                        film._fail(sess, f, "assembling", str(e))
        for fid, clips in ready:
            joined = self.s.media_path / "tmp" / f"film_{fid}.mp4"
            try:
                await asyncio.to_thread(film.assemble, [safe_path(rel) for _, rel in clips], joined)
                with session_scope() as sess:
                    f = sess.get(Film, fid)
                    if f and f.status == "assembling":
                        film.finish_assembly(sess, f, joined, [mid for mid, _ in clips])
                        log.info("film %s finished (%d scenes)", fid, len(clips))
            except Exception as e:  # noqa: BLE001 - one film must not stop the worker
                log.exception("joining film %s failed", fid)
                with session_scope() as sess:
                    f = sess.get(Film, fid)
                    if f:
                        film._fail(sess, f, "assembling", f"Could not join the scenes: {e}")
            finally:
                joined.unlink(missing_ok=True)

    @staticmethod
    def _advance_personas() -> None:
        """Move personas along (studio.persona queues their next steps and checks finished ones). Each in its own
        transaction, so one broken persona can't hold the others back."""
        with session_scope() as sess:
            ids = persona.active_ids(sess)
        for pid in ids:
            try:
                with session_scope() as sess:
                    p = sess.get(persona.Persona, pid)
                    if p is not None:
                        persona.advance(sess, p)
            except (StaleDataError, OperationalError):
                # The API changed this persona meanwhile (Persona.rev): nothing was saved; the next pass redoes it.
                log.debug("persona %s changed meanwhile; retrying", pid)
            except Exception:  # noqa: BLE001 - one persona must not stop the worker
                log.exception("advancing persona %s failed", pid)

    async def _personas(self) -> None:
        # The face print runs in a subprocess (a few seconds on the CPU): off the event loop.
        await asyncio.to_thread(self._advance_personas)

    async def _loop(self) -> None:
        while not self.stopping:
            handled = False
            for user_id in accounts.users() if self.s.account_mode else [None]:
                with accounts.scope(user_id) if user_id else nullcontext():
                    if await self._cycle_user():
                        handled = True
                        break
            if not handled:
                release_awake()
                if not self.s.account_mode:
                    await self._idle()
                await asyncio.sleep(0.5)

    async def _cycle_user(self) -> bool:
        try:
            await self._films()
        except Exception:  # noqa: BLE001
            log.exception("advancing films failed")
        try:
            await self._personas()
        except Exception:  # noqa: BLE001
            log.exception("advancing personas failed")
        with session_scope() as sess:
            job = claim_next(sess)
            job_id = job.id if job else None
        if not job_id:
            return False
        self.current_job = None if job.task in DREAMER_TASKS else job_id
        hold_awake()
        log.info("job %s started", job_id)
        try:
            await self._process(job_id)
            with session_scope() as sess:
                j = sess.get(Job, job_id)
                log.info("job %s -> %s %s", job_id, j.status if j else "?",
                         (j.error_code or "") if j else "")
        except Exception as e:  # noqa: BLE001 - never let one job kill the worker
            log.exception("unexpected worker error for job %s", job_id)
            with session_scope() as sess:
                finish(sess, job_id, "failed", error_code="internal_error", error_message=str(e)[:500])
        finally:
            if job.task == "dreamer_chat":
                try:
                    runtime_media = self.s.media_dir or self.s.data_dir / "media"
                    for leftover in (runtime_media / "comfy_in" / "las").glob(f"{job_id}_dreamer.*"):
                        leftover.unlink(missing_ok=True)
                except OSError:
                    log.exception("could not remove Dreamer staging image for job %s", job_id)
            if job.task == "video_to_video":
                try:
                    (self.s.media_path / "tmp" / f"{job_id}_v2v.mp4").unlink(missing_ok=True)
                    runtime_media = self.s.media_dir or self.s.data_dir / "media"
                    (runtime_media / "comfy_in" / "las" / f"{job_id}_v2v.mp4").unlink(missing_ok=True)
                    for leftover in (runtime_media / "comfy_out" / "las").glob(f"{job_id}*.mp4"):
                        leftover.unlink(missing_ok=True)
                except OSError:
                    log.exception("could not remove video edit staging files for job %s", job_id)
            self.current_job = None
            self.last_activity = time.monotonic()
        return True

    async def _idle(self) -> None:
        with session_scope() as sess:
            idle_min = get_setting(sess, "idle_unload_minutes", 10)
            unload_req = get_setting(sess, "unload_requested", None)
            if unload_req:
                set_setting(sess, "unload_requested", None)
        if unload_req or (self.models_resident and idle_min and
                          time.monotonic() - self.last_activity > idle_min * 60):
            await self._unload("requested" if unload_req else f"idle for {idle_min} min")

    async def _unload(self, reason: str) -> None:
        try:
            await self.provider.free_memory(unload_models=True)
            self.models_resident = False
            log.info("unloaded models (%s)", reason)
            with session_scope() as sess:
                emit(sess, "system", "models.unloaded", reason=reason)
        except Exception as e:  # noqa: BLE001
            log.warning("unload failed: %s", e)

    # ---- job processing --------------------------------------------------------------------
    async def _process(self, job_id: str) -> None:
        with session_scope() as sess:
            job = sess.get(Job, job_id)
        if job.template in NATIVE_TEMPLATES:
            if self.models_resident:
                await self._unload(f"switching to {job.model_id}")
            await run_pixel_job(self.s, job)
            return
        with session_scope() as sess:
            job = sess.get(Job, job_id)
            model = self.reg.model(job.model_id)
            params: dict[str, Any] = dict(job.params)
            task, inputs, oom_retries = job.task, list(job.input_media_ids), job.oom_retries
            is_warmup = job.kind == "warmup"
            # Persona pictures and clips stay out of the gallery until studio.persona's checks pass them.
            hidden = job.kind == "persona"
            input_paths = []
            for mid in inputs:
                m = sess.get(Media, mid)
                input_paths.append(safe_path(m.rel_path))

        missing = [f.filename for f in self.reg.files_for(model.id)
                   if file_status(self.reg, f, self.s.models_path) not in ("verified", "present")]
        if missing:
            with session_scope() as sess:
                finish(sess, job_id, "failed", error_code="model_not_installed",
                       error_message=f"Model files not downloaded: {', '.join(missing)}")
            return

        # Model switching: free the previous family before loading a different one, so two large
        # models never compete for VRAM/RAM. Entries built from the same files (LTX-2.5 fast and
        # best quality) are one family: reloading 48 GB of identical weights would only cost time.
        if self.last_model and self.models_resident and not same_weights(self.last_model, model.id):
            await self._unload(f"switching {self.last_model} -> {model.id}")

        tpl = load_template(model.templates[task])
        try:
            await self.runtime.ensure_running()
            if input_paths and task == "video_extend" and "input_image" in tpl.bindings:
                # Image-to-video models (MiniMax H3): the new clip starts from the source's last frame.
                tail = self.s.media_path / "tmp" / f"{job_id}_last.png"
                tail.parent.mkdir(parents=True, exist_ok=True)
                await asyncio.to_thread(extend.last_frame, input_paths[0], tail, params["width"], params["height"])
                try:
                    params["input_image"] = await self.provider.upload_input(tail)
                finally:
                    tail.unlink(missing_ok=True)
            elif input_paths and task == "video_extend":
                # The last 0.7 s of the source, at the size and rate the model generates (studio.extend).
                tail = self.s.media_path / "tmp" / f"{job_id}_tail.mp4"
                tail.parent.mkdir(parents=True, exist_ok=True)
                await asyncio.to_thread(extend.tail_clip, input_paths[0], tail, params["width"], params["height"])
                try:
                    params["input_video"] = await self.provider.upload_input(tail)
                finally:
                    tail.unlink(missing_ok=True)
            elif input_paths and task == "video_to_video":
                from studio.video_edit import prepare

                clip = self.s.media_path / "tmp" / f"{job_id}_v2v.mp4"
                clip.parent.mkdir(parents=True, exist_ok=True)
                await asyncio.to_thread(prepare, input_paths[0], clip, params["width"], params["height"],
                                        params["frames"])
                params["input_video"] = await self.provider.upload_input(clip)
            elif input_paths and task == "dreamer_chat":
                source = input_paths[0]
                name = f"{job_id}_dreamer{source.suffix}"
                params["input_image"] = await self.provider.upload_input(source, name=name)
            else:  # input_image, input_image_2 (try_on: the clothes), input_image_3 (film scene: the place)
                for i, path in enumerate(input_paths):
                    params["input_image" if i == 0 else f"input_image_{i + 1}"] = await self.provider.upload_input(path)
        except ProviderError as e:
            with session_scope() as sess:
                finish(sess, job_id, "failed", error_code=e.code, error_message=str(e))
            return
        except subprocess.SubprocessError as e:  # ffmpeg could not read the video being extended
            with session_scope() as sess:
                finish(sess, job_id, "failed", error_code="invalid_input",
                       error_message=f"Could not read the end of the video to extend: {e}"[:500])
            return
        params["filename_prefix"] = f"las/{job_id}"
        if task == "dreamer_load":
            params["reply_tokens"] = 12
        graph = build_graph(tpl, params)
        req = RunRequest(job_id=job_id, template_id=tpl.id, graph=graph,
                         sampler_nodes=tpl.progress["sampler_nodes"], output_node=tpl.output["node"],
                         output_kind=tpl.output["kind"])

        stage_t: dict[str, float] = {}
        state: dict[str, Any] = {"stage": None, "t": time.monotonic(), "last_write": 0.0, "last_preview": 0.0,
                                 "step_at": None, "sampler": None, "step_durations": [], "stalled": None}
        t0 = time.monotonic()
        preview_path = self.s.media_path / "tmp" / "previews" / f"{job_id}.jpg"
        self._warn_if_low_vram(job_id)

        async def on_progress(ev: ProgressEvent) -> None:
            nowm = time.monotonic()
            if ev.preview_jpeg:
                if nowm - state["last_preview"] >= PREVIEW_MIN_INTERVAL:
                    state["last_preview"] = nowm
                    tmp = preview_path.with_suffix(".tmp")
                    tmp.write_bytes(ev.preview_jpeg)
                    os.replace(tmp, preview_path)
                    with session_scope() as sess:
                        emit(sess, "jobs", "job.preview", job_id, url=f"/api/v1/jobs/{job_id}/preview",
                             at=nowm - t0)
                return
            if ev.step is not None:
                if ev.sampler_index != state["sampler"]:
                    state["sampler"], state["step_durations"] = ev.sampler_index, []
                elif state["step_at"] is not None:
                    state["step_durations"].append(nowm - state["step_at"])
                state["step_at"] = nowm
            stage_changed = ev.stage != state["stage"]
            if stage_changed:
                if state["stage"]:
                    stage_t[state["stage"]] = stage_t.get(state["stage"], 0) + nowm - state["t"]
                state["stage"], state["t"] = ev.stage, nowm
            if not stage_changed and nowm - state["last_write"] < PROGRESS_MIN_INTERVAL and \
                    not (ev.step and ev.total_steps and ev.step == ev.total_steps):
                return
            state["last_write"] = nowm
            fields: dict[str, Any] = {"stage": ev.stage}
            if ev.fraction is not None:
                fields["progress"] = ev.fraction
            if ev.step is not None:
                fields.update(step=ev.step, total_steps=ev.total_steps)
            if ev.sampler_index is not None:
                fields.update(sampler_index=ev.sampler_index, sampler_count=ev.sampler_count)
            with session_scope() as sess:
                set_progress(sess, job_id, **fields)

        cancel_task = asyncio.create_task(self._watch_cancel(job_id))
        stall_task = asyncio.create_task(self._watch_stall(job_id, state))
        try:
            outputs = await self.provider.run(req, on_progress)
            self.models_resident = True
            self.last_model = model.id
        except Cancelled:
            if state["stalled"]:
                await self._recover_memory(job_id, oom_retries, "gpu_stalled", state["stalled"])
                return
            with session_scope() as sess:
                finish(sess, job_id, "cancelled")
            return
        except OutOfMemory as e:
            log.warning("CUDA OOM on job %s: %s", job_id, e.detail)
            await self._recover_memory(job_id, oom_retries, "out_of_memory", {"detail": e.detail})
            return
        except ProviderUnavailable as e:
            self.models_resident = False
            with session_scope() as sess:
                finish(sess, job_id, "interrupted", error_code="provider_unavailable", error_message=str(e))
            return
        except ProviderError as e:
            with session_scope() as sess:
                finish(sess, job_id, "failed", error_code=e.code, error_message=str(e)[:1000])
            return
        finally:
            cancel_task.cancel()
            stall_task.cancel()

        if state["stage"]:
            stage_t[state["stage"]] = stage_t.get(state["stage"], 0) + time.monotonic() - state["t"]
        if tpl.output["kind"] == "text":  # describe_image, storyboard: the text is the result
            with session_scope() as sess:
                timings = {k: round(v, 2) for k, v in stage_t.items()}
                timings["total"] = round(time.monotonic() - t0, 2)
                j = sess.get(Job, job_id)
                text = outputs[0].text
                if task == "prompt_expand":  # the safeguard, always on: the answer is checked like the idea
                    text = prompts.clean(text)
                    if prompts.blocked(text):
                        finish(sess, job_id, "failed", error_code="blocked", timings=timings,
                               error_message="This can't be written: no sexual content involving minors or "
                                             "real, named people.")
                        preview_path.unlink(missing_ok=True)
                        return
                if task != "dreamer_load":
                    j.output_text = text
                finish(sess, job_id, "completed", result_media_ids=[], timings=timings)
            preview_path.unlink(missing_ok=True)
            return
        if is_warmup:
            for o in outputs:
                o.path.unlink(missing_ok=True)
            with session_scope() as sess:
                timings = {k: round(v, 2) for k, v in stage_t.items()}
                timings["total"] = round(time.monotonic() - t0, 2)
                finish(sess, job_id, "completed", result_media_ids=[], timings=timings)
            return
        with session_scope() as sess:
            set_progress(sess, job_id, stage="saving")
        meta = {
            "task": task, "model_id": model.id, "model_version": model.version, "quantization": model.quantization,
            "provider": model.provider, "template": tpl.id, "template_version": tpl.version,
            "params": {k: v for k, v in params.items()
                       if k not in ("input_image", "input_image_2", "input_image_3", "input_video",
                                     "filename_prefix")},
            "model_files": {f.filename: f.sha256 for f in self.reg.files_for(model.id)},
        }
        if task == "video_extend":
            # Keep the source untouched and append the new clip minus the frames it repeats.
            try:
                for o in outputs:
                    if o.kind == "video":
                        joined = o.path.with_name(f"{job_id}_joined.mp4")
                        info = await asyncio.to_thread(extend.join, input_paths[0], o.path, joined,
                                                       extend.overlap_for(tpl.bindings))
                        o.path.unlink(missing_ok=True)
                        o.path = joined
                        meta.update(extended_from=inputs[0], added_s=info["added_s"])
            except Exception as e:  # noqa: BLE001
                log.exception("joining the extension failed")
                with session_scope() as sess:
                    finish(sess, job_id, "failed", error_code="post_processing_failed",
                           error_message=f"Could not join the new clip to the video: {e}"[:500])
                preview_path.unlink(missing_ok=True)
                return
        if task == "video_to_video":
            from studio.video_edit import retain_audio

            try:
                for o in outputs:
                    if o.kind == "video":
                        muxed = o.path.with_name(f"{job_id}_v2v_audio.mp4")
                        await asyncio.to_thread(retain_audio, o.path, input_paths[0], muxed)
                        o.path.unlink(missing_ok=True)
                        o.path = muxed
            except (subprocess.SubprocessError, OSError) as e:
                log.exception("video edit audio processing failed")
                with session_scope() as sess:
                    finish(sess, job_id, "failed", error_code="post_processing_failed", error_message=str(e)[:500])
                preview_path.unlink(missing_ok=True)
                return
        try:
            with session_scope() as sess:
                media_ids = []
                for o in outputs:
                    m = ingest_output(sess, o.path, o.kind, job_id=job_id, model_id=model.id,
                                      prompt=params.get("prompt", ""), source_media_ids=inputs, meta=meta)
                    if hidden:
                        m.role = "work"
                    media_ids.append(m.id)
                    o.path.unlink(missing_ok=True)
                timings = {k: round(v, 2) for k, v in stage_t.items()}
                timings["total"] = round(time.monotonic() - t0, 2)
                finish(sess, job_id, "completed", result_media_ids=media_ids, timings=timings)
        except Exception as e:  # noqa: BLE001
            log.exception("post-processing failed")
            with session_scope() as sess:
                finish(sess, job_id, "failed", error_code="post_processing_failed", error_message=str(e)[:500])
        finally:
            preview_path.unlink(missing_ok=True)

    async def _recover_memory(self, job_id: str, retries: int, code: str, details: dict[str, Any]) -> None:
        """CUDA OOM or a memory-pressure stall: free everything, then retry once or fail with advice."""
        await self._unload("CUDA out of memory" if code == "out_of_memory" else "GPU stalled under memory pressure")
        self.last_model = None
        with session_scope() as sess:
            if retries < MAX_OOM_RETRIES:
                job = sess.get(Job, job_id)
                job.oom_retries += 1
                why = ("Recovered from CUDA out-of-memory" if code == "out_of_memory" else
                       "Generation stalled because GPU memory ran out (another application may be using it)")
                emit(sess, "jobs", "job.warning", job_id, code=code, message=why, **details)
                requeue_front(sess, job_id, f"{why}; retrying with models unloaded")
            elif code == "out_of_memory":
                finish(sess, job_id, "failed", error_code="out_of_memory",
                       error_message="The GPU ran out of memory even after unloading other models. "
                                     "Try the Draft preset, a lower resolution, or fewer frames.")
            else:
                finish(sess, job_id, "failed", error_code="gpu_stalled",
                       error_message="Generation stalled twice because GPU memory was exhausted. Close other "
                                     "applications that use the GPU (games, browsers with video, other AI "
                                     "tools), or use a lower preset.")

    def _warn_if_low_vram(self, job_id: str) -> None:
        """Tell the client up front when other processes leave little VRAM; the job still runs."""
        if self.models_resident:
            return
        try:
            g = gpu_snapshot()
        except Exception:  # noqa: BLE001 - NVML missing must not block jobs
            return
        if not g.available or g.mem_total_mb is None or g.mem_used_mb is None:
            return
        free_mb = g.mem_total_mb - g.mem_used_mb
        if free_mb < LOW_VRAM_WARN_MB:
            with session_scope() as sess:
                emit(sess, "jobs", "job.warning", job_id, code="low_vram", free_vram_mb=free_mb,
                     message=f"Only {free_mb} MB of GPU memory is free; other applications are using the GPU. "
                             "This job will run, but more slowly.")

    async def _watch_stall(self, job_id: str, state: dict[str, Any]) -> None:
        while True:
            await asyncio.sleep(2)
            if state["step_at"] is None:
                continue
            durations = sorted(state["step_durations"])
            if durations:
                median = durations[len(durations) // 2]
                limit = max(STALL_MIN_S, STALL_FACTOR * median)
            else:
                median, limit = None, STALL_FIRST_STEP_S
            waited = time.monotonic() - state["step_at"]
            if waited > limit:
                info: dict[str, Any] = {"waited_s": round(waited, 1), "limit_s": round(limit, 1),
                                        "median_step_s": round(median, 2) if median else None}
                try:
                    g = gpu_snapshot()
                    info.update(vram_used_mb=g.mem_used_mb, gpu_util=g.util_percent, power_w=g.power_w)
                except Exception as e:  # noqa: BLE001 - telemetry is optional here
                    log.debug("no GPU telemetry for stall report: %s", e)
                log.warning("job %s stalled: %s", job_id, info)
                state["stalled"] = info
                await self.provider.cancel(job_id)
                return

    async def _watch_cancel(self, job_id: str) -> None:
        while True:
            await asyncio.sleep(0.5)
            with session_scope() as sess:
                job = sess.get(Job, job_id)
                requested = bool(job and job.cancel_requested)
            if requested:
                await self.provider.cancel(job_id)
                return


def main() -> None:
    s = get_settings()
    if s.account_mode:
        accounts.initialize()
    s.ensure_dirs()
    handlers: list[logging.Handler] = [logging.StreamHandler()]
    if os.environ.get("LAS_SUPERVISED") != "1":
        handlers.append(logging.FileHandler(s.logs_path / "worker.log", encoding="utf-8"))
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s",
                        handlers=handlers)
    for noisy in ("httpx", "alembic"):  # one line per ComfyUI health poll / migration plugin
        logging.getLogger(noisy).setLevel(logging.WARNING)
    if not s.account_mode:
        init_db()
    w = Worker()

    def _stop(*_):
        w.stopping = True

    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)
    if hasattr(signal, "SIGBREAK"):  # Windows: supervisor sends CTRL_BREAK_EVENT
        signal.signal(signal.SIGBREAK, _stop)
    try:
        asyncio.run(w.start())
    finally:
        if os.environ.get("LAS_STOP_COMFY_ON_EXIT", "1") == "1":
            w.runtime.stop()


if __name__ == "__main__":
    main()


__all__ = ["Worker", "main", "Path"]
