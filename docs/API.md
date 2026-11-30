# API

The gateway serves a versioned REST API under `/api/v1` and three authenticated WebSockets.
The machine-readable contract is [`packages/types/openapi.json`](../packages/types/openapi.json),
which is regenerated from the running code with `pnpm gen:types`. CI fails if it drifts. Interactive
docs are at `http://<pc>:8420/docs` while the server runs.

## Authentication

1. On the PC, `POST /api/v1/auth/pairing-code` (loopback only; `scripts/pair.ps1` calls it) returns
   a single-use code valid for 5 minutes and a `localaistudio://pair?d=…` QR payload with the PC's
   addresses.
2. The phone sends `POST /api/v1/auth/pair {code, device_name, platform}` and receives
   `{access_token, refresh_token, expires_in, device_id}`.
3. Every other call sends `Authorization: Bearer <access_token>`. Access tokens last 1 hour.
   `POST /api/v1/auth/refresh` rotates the refresh token on each use.
4. `POST /api/v1/auth/revoke {device_id}` signs a device out. Its tokens stop working immediately,
   and the API answers `401 device_revoked`.

`POST /api/v1/auth/local` issues tokens without a code, for the desktop app on the studio PC. It
needs a request from `127.0.0.1` *and* the header `X-Local-Bootstrap` with the secret the gateway
writes on every start to `data/secrets/local-bootstrap.token` (readable only by the Windows account
running the studio). Loopback alone is not enough: any program or user on the PC can reach it.
`POST /api/v1/auth/pairing-code` accepts the same header or a paired device's token, also from
loopback only.

## Errors

Every error has the same shape and a stable `code`:

```json
{ "error": { "code": "invalid_parameters", "message": "…", "details": { "steps": "max:12" } }, "request_id": "…" }
```

| HTTP | Codes |
|---|---|
| 401 | `unauthorized`, `token_expired`, `invalid_code`, `invalid_refresh_token`, `device_revoked` |
| 403 | `local_only` |
| 404 | `not_found`, `unknown_model` |
| 409 | `confirmation_required` (model downloads show size and license first), `model_in_use`, `not_supported` |
| 413 | `file_too_large` |
| 415 | `unsupported_media_type` |
| 422 | `invalid_parameters` (`details` maps each field to its reason), `invalid_request` (malformed body) |
| 429 | `rate_limited` |
| 501 | `capability_unavailable` (no installed model can do that task) |
| 507 | `insufficient_disk_space` |

A failed **job** carries its own `error.code`: `out_of_memory`, `gpu_stalled`, `internal_error`,
`interrupted`, `model_not_installed`, `post_processing_failed`, `provider_unavailable`.

## Creating work

```http
POST /api/v1/jobs
Idempotency-Key: 3f0c…   (repeat the same key after a network error and you get the same job back)

{ "task": "image_to_video", "model_id": "wan2.2-i2v-14b", "preset": "balanced",
  "params": { "prompt": "the fox turns its head", "seed": 1234 }, "input_media_ids": ["<uploaded id>"] }
```

Clients never send ComfyUI graphs, file paths or URLs. The server validates `params` against the
model's capability schema (`GET /api/v1/models/{id}/capabilities`, also embedded in
`GET /api/v1/models`) and fills the server-owned template in `workflows/`. When `width` and
`height` are omitted for image-to-video, the output follows the input image's aspect ratio.
`seed` of `-1` or absent means random; the seed actually used is stored in the result's
`meta.params`.

## WebSockets

`/api/v1/ws/jobs`, `/api/v1/ws/downloads`, `/api/v1/ws/system`. JSON text frames:

```
client → {"type":"auth","token":"<access token>","since":<last seq or 0>}   within 10 s, else close 4401
server → {"type":"ready","seq":<latest>}
server → {"type":"event","seq":n,"event":"job.progress","job_id":"…","data":{…}}
server → {"type":"telemetry",…}          /ws/system only, every second
server → {"type":"ping","t":…}           every 15 s; answer {"type":"pong"}
```

Tokens travel in the first frame, never in the URL, so they don't appear in logs. Events are
stored, so after a reconnect the client sends its last `seq` and receives everything it missed.

| Channel | Events |
|---|---|
| jobs | `job.queued`, `job.started`, `job.progress`, `job.preview`, `job.warning`, `job.requeued`, `job.cancel_requested`, `job.completed`, `job.failed`, `job.cancelled`, `job.interrupted`, `queue.paused`, `queue.resumed` |
| downloads | `download.queued`, `download.progress`, `download.paused`, `download.completed`, `download.cancelled`, `download.failed` |
| system | `models.unloaded`, plus telemetry frames (GPU, VRAM, RAM, temperature, power, queue) |

## Media

`GET /api/v1/media/{id}/stream` supports HTTP `Range` (videos seek without downloading
everything) and is the URL both apps play from. `/thumbnail` serves a small JPEG. All media URLs
need the bearer token in the `Authorization` header.

## Endpoints

| Method | Path | Summary |
|---|---|---|
| GET | `/api/v1/auth/devices` | Devices |
| POST | `/api/v1/auth/local` | Local |
| GET | `/api/v1/auth/me` | Me |
| POST | `/api/v1/auth/pair` | Pair |
| POST | `/api/v1/auth/pairing-code` | New Pairing Code |
| GET | `/api/v1/auth/pairing-qr.png` | Pairing Qr |
| POST | `/api/v1/auth/refresh` | Do Refresh |
| POST | `/api/v1/auth/revoke` | Revoke |
| GET | `/api/v1/collections` | List Collections |
| POST | `/api/v1/collections` | Create Collection |
| DELETE | `/api/v1/collections/{cid}` | Delete Collection |
| POST | `/api/v1/collections/{cid}/items` | Add Items |
| DELETE | `/api/v1/collections/{cid}/items/{mid}` | Remove Item |
| GET | `/api/v1/downloads` | Downloads |
| GET | `/api/v1/downloads/{did}` | Get Download |
| POST | `/api/v1/downloads/{did}/cancel` | Cancel Download |
| POST | `/api/v1/downloads/{did}/pause` | Pause Download |
| POST | `/api/v1/downloads/{did}/resume` | Resume Download |
| POST | `/api/v1/generate/image` | Generate Image |
| POST | `/api/v1/generate/video` | Generate Video |
| POST | `/api/v1/generate/{task}` | Generate Unavailable |
| GET | `/api/v1/health` | Health |
| GET | `/api/v1/jobs` | List Jobs |
| POST | `/api/v1/jobs` | Create Job |
| GET | `/api/v1/jobs/{job_id}` | Get Job |
| POST | `/api/v1/jobs/{job_id}/cancel` | Cancel Job |
| GET | `/api/v1/jobs/{job_id}/preview` | Job Preview |
| POST | `/api/v1/jobs/{job_id}/retry` | Retry Job |
| GET | `/api/v1/media` | List Media |
| POST | `/api/v1/media/batch-delete` | Batch Delete |
| POST | `/api/v1/media/upload` | Upload |
| DELETE | `/api/v1/media/{mid}` | Delete Media |
| GET | `/api/v1/media/{mid}` | Get Media |
| PATCH | `/api/v1/media/{mid}` | Patch Media |
| GET | `/api/v1/media/{mid}/download` | Download |
| GET | `/api/v1/media/{mid}/stream` | Stream |
| HEAD | `/api/v1/media/{mid}/stream` | Stream Head |
| GET | `/api/v1/media/{mid}/thumbnail` | Thumbnail |
| GET | `/api/v1/models` | List Models |
| DELETE | `/api/v1/models/{model_id}` | Remove |
| GET | `/api/v1/models/{model_id}` | Get Model |
| GET | `/api/v1/models/{model_id}/benchmarks` | Get Benchmarks |
| GET | `/api/v1/models/{model_id}/capabilities` | Get Capabilities |
| POST | `/api/v1/models/{model_id}/default` | Set Default |
| POST | `/api/v1/models/{model_id}/download` | Start Download |
| POST | `/api/v1/models/{model_id}/load` | Load |
| POST | `/api/v1/models/{model_id}/unload` | Unload |
| GET | `/api/v1/presets` | List Presets |
| POST | `/api/v1/presets` | Create Preset |
| DELETE | `/api/v1/presets/{pid}` | Delete Preset |
| PATCH | `/api/v1/presets/{pid}` | Patch Preset |
| GET | `/api/v1/system/gpu` | Gpu |
| GET | `/api/v1/system/info` | Info |
| GET | `/api/v1/system/logs` | Logs |
| GET | `/api/v1/system/memory` | Memory |
| POST | `/api/v1/system/queue/pause` | Pause Queue |
| POST | `/api/v1/system/queue/resume` | Resume Queue |
| GET | `/api/v1/system/settings` | Get Server Settings |
| PATCH | `/api/v1/system/settings` | Patch Server Settings |
| GET | `/api/v1/system/storage` | Storage |
| POST | `/api/v1/system/unload` | Unload |
| GET | `/api/v1/system/version` | Version |

| WS | `/api/v1/ws/{jobs,downloads,system}` | Live events (see above) |
