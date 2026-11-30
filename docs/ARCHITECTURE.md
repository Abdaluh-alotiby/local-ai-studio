# Architecture

```
 iPhone / Android app          Desktop app (Electron, P1)
        │  home LAN, or Tailscale (WireGuard) away  │
        └──────────────┬─────────────────────────────┘
                       ▼
        ┌───────────────────────────────┐   REST /api/v1/*  + WebSocket /api/v1/ws/*
        │ Gateway (FastAPI, uvicorn)    │   auth, validation, queue, media, events
        │ 0.0.0.0:8420                  │
        └──────────┬────────────────────┘
                   │ SQLite (WAL): jobs, job_events, media, devices, tokens, settings
        ┌──────────▼────────────────────┐
        │ Worker (python -m studio.worker)│ claims 1 job at a time, owns the GPU
        └──────────┬────────────────────┘
                   │ HTTP + WebSocket, localhost only
        ┌──────────▼────────────────────┐
        │ ComfyUI v0.46.0 (headless)    │ 127.0.0.1:8188, PyTorch 2.14.1 + CUDA 13.0
        └──────────┬────────────────────┘
                   ▼
             RTX 5080 (16 GB)
```

All three processes are started and supervised by `python -m studio.supervisor`
(`scripts/start.ps1`). The supervisor restarts the gateway or worker if either exits. The worker
restarts ComfyUI if it stops answering.

## Why three processes

- The **gateway** must stay responsive while the GPU is busy for minutes at a time. It never imports
  torch and never waits on inference.
- The **worker** is the only thing that talks to ComfyUI, so there's exactly one place that decides
  what runs on the GPU. That makes model switching, idle unload, OOM and stall recovery possible.
- **ComfyUI** runs in its own venv with its own (heavy) dependencies, so it can crash or be
  upgraded without affecting the API.

## A job, end to end

1. The client uploads an input image: `POST /media/upload`. The gateway checks the type, size and
   pixel count, re-encodes it to PNG (dropping EXIF and anything embedded), makes a thumbnail, and
   returns a media id.
2. The client submits `POST /jobs` with `task`, `model_id`, `preset`, `params`, `input_media_ids`
   and an `Idempotency-Key`. The gateway validates every parameter against the model registry
   (ranges, multiples of 16/32, 4n+1 frames) and writes a `queued` job plus a `job.queued` event.
3. The worker claims the oldest highest-priority job with an atomic `UPDATE`, and only when no other
   job is running.
4. The worker builds the ComfyUI graph from a server-side template (`workflows/*.json`). Values are
   placed into typed bindings; the client never sends graph JSON.
5. The worker posts the graph to ComfyUI and listens on ComfyUI's WebSocket. Node execution maps to
   stages (`loading_model`, `encoding`, `generating`, `decoding`, `saving`). Sampler steps become
   `job.progress` events with `step/total_steps` and an overall fraction. Latent previews become
   `job.preview` events, at most one per second.
6. The gateway's EventHub tails `job_events` every 200 ms and pushes events to subscribed
   WebSockets. A client that reconnects sends `since=<last seq>` and gets everything it missed.
7. When the job finishes, the worker moves the output into the media library. Videos are made
   faststart, or re-encoded with NVENC if needed. The worker generates a thumbnail and stores the
   reproducibility metadata: model version, quantization, template id/version, all parameters
   including the seed, and the SHA-256 of every model file.
8. The client streams the result with HTTP Range requests (`GET /media/{id}/stream`), so iOS
   `AVPlayer` can seek.

## Memory management

See `DECISIONS.md` D7, D8 and D8a. In short: one job at a time; unload when switching between model
families; unload after 10 idle minutes; on CUDA OOM or a memory-pressure stall, free everything and
retry once.

## Security boundaries

- ComfyUI listens on 127.0.0.1 only. `doctor.ps1` checks this.
- Clients authenticate with bearer tokens obtained by pairing (single-use 8-character code or QR,
  shown only on the PC). Tokens are stored as SHA-256 hashes and can be revoked per device.
- Clients never send graphs, file paths, URLs or code. Models come only from the pinned registry
  and are verified by SHA-256. Only `.safetensors` files are accepted.
- Paths served to clients go through `safe_path()`, which refuses anything outside the media root.
- Logs returned by the API pass through secret redaction.

## Data layout

```
data/
  studio.db            SQLite (WAL)
  models/              diffusion_models, text_encoders, vae, loras  (+ .verified.json)
  media/
    outputs/YYYY/MM/   generated images and videos
    inputs/YYYY/MM/    uploaded inputs (re-encoded PNG)
    thumbnails/YYYY/MM/  JPEG thumbnails for both
    trash/             soft-deleted media
    tmp/previews/      live latent preview of the running job
    comfy_in, comfy_out   ComfyUI's own input and output folders (transient)
  runtime/comfyui/     pinned ComfyUI checkout + its .venv
  logs/
benchmarks/            results.json, results.md, samples/ (real outputs from real runs)
```
