# Decision log

Each entry records what was decided, why, and what would make us revisit it. Newest last.

## D1. Inference runs in ComfyUI, headless, behind a worker process

- **Decision**: The GPU work runs in a pinned ComfyUI release (v0.46.0) in its own virtual
  environment, bound to `127.0.0.1:8188`. The FastAPI gateway never talks to ComfyUI directly. A
  separate worker process owns ComfyUI, claims jobs from SQLite, and translates ComfyUI WebSocket
  events into job progress.
- **Why**: ComfyUI ships official, maintained graphs for Z-Image and Wan 2.2. It handles model
  offloading between VRAM and system RAM, which is what makes two 14B experts work on 16 GB. Its
  memory manager is far more mature than anything we would write on top of Diffusers. Keeping it in
  a separate process means a CUDA crash or hang kills only the worker's child, not the API that the
  phone is connected to.
- **Revisit if**: a model we need has no ComfyUI support, or ComfyUI's API changes incompatibly.
  `InferenceProvider` is a protocol, so a Diffusers provider can be added beside it.

## D2. Clients never send graphs, code, URLs or file paths

- **Decision**: Workflows are server-side templates (`workflows/*.json`) with typed bindings.
  Clients send a model id, a task, a preset and validated parameters. Input images are referenced by
  media id after upload.
- **Why**: ComfyUI graphs can load arbitrary files and (with custom nodes) run code. Accepting them
  from a phone would turn the API into remote code execution.

## D3. PyTorch 2.14.1 + CUDA 13.0 wheels

- **Decision**: `torch==2.14.1+cu130`, `torchvision==0.29.1+cu130`, Python 3.13.
- **Why**: verified to include `sm_120` and run on this RTX 5080 (see `MODEL_RESEARCH.md`). cu128
  wheels stop at 2.11. cu132 (2.15.0) works too but is newer than what ComfyUI's ecosystem tests
  against. No torchaudio, because no matching Windows wheel exists and ComfyUI doesn't need it.
- **Revisit if**: a later torch gives measurably faster attention on Blackwell.

## D4. Models: Z-Image Turbo, Wan 2.2 TI2V 5B, Wan 2.2 I2V 14B FP8 + 4-step LoRAs

See `MODEL_RESEARCH.md`. All three are Apache-2.0 and ungated, pinned by revision, and checked by
SHA-256. The 14B model is the default video model because of quality. The 5B model is the fast
option and the only one that does text-to-video.

## D5. Only `.safetensors`

- **Decision**: The registry refuses any other format. This rules out RIFE `.pth` weights for
  now, so frame interpolation is reported as unavailable instead of shipped with pickle files.
- **Why**: pickle files execute code when loaded.

## D6. SQLite with WAL as both database and queue

- **Decision**: One SQLite file, WAL mode, holds jobs, events, media, devices and tokens. The
  worker claims jobs with an atomic `UPDATE`. Events go to `job_events` and the gateway tails them
  to feed WebSockets, with replay from a sequence number.
- **Why**: one user, one GPU, one active job. A broker (Redis, RabbitMQ) would add a service to
  install and keep running on Windows for no gain. Event replay means a phone that reconnects after
  sleep catches up without missing progress.

## D7. One job on the GPU at a time; unload on family switch; idle unload

- **Decision**: The worker runs one job at a time. When the next job uses a different model family
  (image to video), it asks ComfyUI to free all models first. After 10 idle minutes it unloads
  everything (configurable, 0 disables).
- **Why**: 16 GB cannot hold Z-Image (12.3 GB) and Wan 14B (14.3 GB per expert) at once.
  Letting ComfyUI juggle them causes heavy RAM swapping and stutter. Idle unload gives the VRAM back
  to games and other apps.

## D8. CUDA out-of-memory: free, then retry once

- **Decision**: When ComfyUI reports CUDA OOM, the worker frees all models and VRAM, then puts the
  job back at the front of the queue once. A second OOM fails the job with `out_of_memory` and
  advice (lower preset, resolution or frames; close other GPU apps).
- **Why**: the common cause is another application holding VRAM, or fragmentation after a model
  switch. Both usually clear after a full free. Retrying forever would loop.
- **Measured on this PC (2026-11-29)**: with the Windows driver's default **CUDA sysmem fallback**,
  a real CUDA OOM almost never happens. When a separate process took all free VRAM while Z-Image
  was sampling, the driver paged into shared system memory instead. Steps went from about 1.6 s
  to 105 s and the job took 10 min 57 s instead of about 20 s, with no error. When the same
  process held 14.3 GB *before* the job started, ComfyUI planned around the 300 MB that was left
  and finished in 27.7 s.

## D8a. Stall watchdog for memory-pressure slowdowns

- **Decision**: The worker times every sampler step. A step that takes more than 8× the median
  of the previous steps (at least 60 s; 900 s for the first step of each sampler, which includes
  model initialization) is treated like an OOM. The worker interrupts the job, frees VRAM, emits a
  `job.warning` (`gpu_stalled`) and requeues the job once. The retry is planned around the memory
  that is actually free. A second stall fails with advice. Before a job starts, a `low_vram`
  warning is sent if less than 4 GB is free.
- **Why**: the D8 measurement shows that on Windows the failure is a stall, not an exception. The
  ratio-based limit adapts to every model without per-model tuning. A 14B video step of about 30 s
  is allowed up to 240 s; a 1.6 s image step is allowed 60 s.
- **Not done**: changing the NVIDIA Control Panel setting "CUDA - Sysmem Fallback Policy" to
  "Prefer No Sysmem Fallback". That turns stalls into real OOM errors, but it's a system-wide driver
  setting that affects other applications, so it's documented as an option for the user and never
  changed by setup.

## D9. Pairing instead of passwords

- **Decision**: The phone pairs with an 8-character, single-use code (or QR) that is valid for 5
  minutes and shown only on the PC. Tokens are random, stored hashed (SHA-256), and revocable per
  device. Access tokens last 1 hour; refresh tokens last 90 days and rotate on use.
- **Why**: there's no account system to protect and no password to leak. Physical access to the
  PC's screen is the trust anchor.

## D10. Remote access over Tailscale, not port forwarding

- **Decision**: The API listens on the LAN. For use away from home, the docs recommend Tailscale
  (WireGuard). The pairing QR lists the Tailscale address first when present.
- **Why**: exposing a GPU API to the internet invites abuse. No router changes are needed.

## D11. Unsigned IPA built on GitHub Actions

- **Decision**: CI builds an unsigned `.ipa` (`CODE_SIGNING_ALLOWED=NO`) that the user signs and
  sideloads with their own tool (Sideloadly or 3uTools, see `docs/IOS_SIDELOADING.md`;
  AltStore and SideStore also work). No Apple credentials ever touch
  CI or this repository.
- **Why**: the user wants a standalone app without a paid developer account in the pipeline.

## D12. Plain HTTP on the local network, with narrow ATS exceptions

- **Decision**: The gateway serves HTTP, not HTTPS. On iOS, `NSAllowsLocalNetworking` permits LAN
  addresses, and two `NSExceptionDomains` entries permit Tailscale: `ts.net` (MagicDNS names) and
  `100.64.0.0/10` (Tailscale IPs; iOS 17+ accepts CIDR keys). `NSAllowsArbitraryLoads` stays
  `false`, and the IPA build fails if it is ever `true`. On Android, `usesCleartextTraffic` is on.
- **Why**: a self-signed certificate on a LAN IP can't be trusted by iOS without installing a
  profile. Tailscale already encrypts traffic end to end with WireGuard. Pairing tokens limit who
  can call the API.
- **Not verified on a device yet**: whether iOS treats `100.x` addresses as local networking
  without the CIDR entry. The entry exists so it doesn't have to.

## D13. Keep Windows awake only while work is queued

- **Decision**: The worker calls `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)` when it
  claims a job and clears it when the queue is empty (`studio/monitoring/power.py`).
- **Why**: a PC that sleeps mid-video loses the job. Changing the power plan would be a system
  setting change the user didn't ask for. This request is temporary, per process, and disappears
  if the worker exits.

## D14. Capabilities are embedded in the model list

- **Decision**: `GET /models` includes each model's `capabilities` (the same schema as
  `/models/{id}/capabilities`).
- **Why**: the Create screen needs every installed model's parameter limits at once. One request
  instead of N, and the app can never show a model without its limits.

## D15. One downloader per file, across processes

- **Decision**: Downloads take an OS-level exclusive lock on `<file>.lock` (msvcrt on Windows,
  fcntl elsewhere). A second downloader gets `DownloadBusy` instead of appending to the same
  `.part`.
- **Why**: the gateway and the `setup.ps1` / CLI downloader can run at the same time. Two writers
  on one partial file produced a corrupt file that only the SHA-256 check caught.

## D16. The Hugging Face token is a setting, read only on the PC

- **Decision**: `Settings.hf_token` is a `SecretStr` read from `HF_TOKEN` or `LAS_HF_TOKEN` (the
  environment or `.env`). It is never returned by the API or logged.
- **Why**: reading `os.environ` directly silently ignored a token placed in `.env`, which is
  exactly where `.env.example` told users to put it.

## D17. Tasks without an installed model answer 501, and the app hides them

- **Decision**: Editing, inpainting, upscaling and interpolation are in the API's task list but
  have no model yet. `POST /generate/{task}` returns `501 capability_unavailable`, and the app only
  offers tasks that some installed model's capabilities list.
- **Why**: no placeholder features. A task appears in the app when a benchmarked model for it is
  added to the registry (`docs/ADDING_MODELS.md`).

## D18. Web harness for development only

- **Decision**: The Expo web build is a development tool. It stores tokens in `sessionStorage`,
  needs `LAS_CORS_ORIGINS`, and isn't shipped.
- **Why**: it lets the real app be driven against the real server from the PC, quickly. The
  shipped apps keep tokens in the Keychain or Keystore (SecureStore), and CORS stays off by
  default.

## D19. Electron desktop app; the renderer never holds a token

- **Decision**: The Windows desktop app is Electron. The main process owns the API client, the
  WebSockets and the device tokens (encrypted with `safeStorage`/DPAPI); the sandboxed renderer
  calls an allowlisted, validated set of API methods over IPC and loads media through an
  authenticated `las-media://` proxy.
- **Why**: it reuses the TypeScript packages the phone app uses (`api-client`, `core`, `types`), so
  both apps validate parameters the same way. Keeping tokens out of the renderer means a rendering
  bug or a malicious media file can't exfiltrate them. Measured cost on the GPU is about 45 MB
  idle and 70 MB while playing video, or zero with hardware acceleration off (docs/DESKTOP.md).

## D20. Local sign-in needs a bootstrap secret, not just loopback

- **Decision**: `POST /auth/local` requires `X-Local-Bootstrap`, a random secret rewritten on every
  gateway start into a file only the studio's Windows account can read.
- **Why**: 127.0.0.1 is reachable by every program and every user on the PC. The file ACL makes
  the trust anchor "can read the studio's files as its owner", the same as for the database.
