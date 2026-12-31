"""Response models for every JSON endpoint and WebSocket message.

These are the contract with the clients. ``packages/types`` is generated from the OpenAPI schema
that FastAPI builds from these models, so the mobile and desktop apps are type-checked against
exactly what the server returns. Fields mirror the existing ``*_dict`` helpers; tests assert that
real responses validate against these models.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

Task = Literal[
    "text_to_image", "image_to_image", "image_to_video", "text_to_video", "image_fix", "video_extend",
    "video_to_video", "try_on",
    "extract_clothes", "describe_image", "storyboard", "scene_keyframe", "prompt_expand",
    "shot_plan", "shot_check", "image_expand", "persona_look", "persona_write", "persona_write_safe",
    "persona_shot", "dreamer_load", "dreamer_chat",
]
JobStatus = Literal[
    "queued", "preparing", "loading_model", "encoding", "generating", "decoding", "post_processing",
    "saving", "completed", "failed", "cancelled", "interrupted",
]
Stage = JobStatus


# ---- errors -------------------------------------------------------------------------------------
class ErrorDetail(BaseModel):
    code: str
    message: str
    details: Any = None


class ErrorResponse(BaseModel):
    """Every 4xx/5xx response has this shape."""

    error: ErrorDetail
    request_id: str | None = None


ERROR_RESPONSES: dict[int | str, dict[str, Any]] = {"4XX": {"model": ErrorResponse},
                                                    "5XX": {"model": ErrorResponse}}


class Ok(BaseModel):
    ok: bool = True


# ---- auth ---------------------------------------------------------------------------------------
class TokenPairOut(BaseModel):
    access_token: str
    access_expires_at: str
    refresh_token: str
    refresh_expires_at: str
    device_id: str
    token_type: Literal["Bearer"] = "Bearer"  # noqa: S105 - the auth scheme name, not a secret


class PairingCode(BaseModel):
    code: str = Field(description="8 characters shown as XXXX-XXXX; single use")
    expires_at: str
    urls: list[str] = Field(description="Server URLs the phone can try, Tailscale first")
    qr_uri: str = Field(description="localaistudio://pair?d=<base64url JSON {v,name,urls,code}>")


class DeviceOut(BaseModel):
    id: str
    name: str
    platform: str
    created_at: str
    last_seen_at: str | None
    revoked: bool
    current: bool


class DeviceList(BaseModel):
    items: list[DeviceOut]


class Me(BaseModel):
    device_id: str
    name: str
    platform: str


class Revoked(BaseModel):
    revoked: str


# ---- system -------------------------------------------------------------------------------------
class Health(BaseModel):
    status: Literal["ok"]
    version: str


class Version(BaseModel):
    api: str
    api_versions: list[str]
    python: str


class Gpu(BaseModel):
    available: bool
    name: str | None = None
    driver: str | None = None
    cuda_driver: str | None = None
    util_percent: int | None = None
    mem_used_mb: int | None = None
    mem_total_mb: int | None = None
    temperature_c: int | None = None
    power_w: float | None = None
    power_limit_w: float | None = None
    sm_clock_mhz: int | None = None


class Memory(BaseModel):
    total_mb: int
    used_mb: int
    available_mb: int
    percent: float


class StorageEntry(BaseModel):
    path: str
    total_gb: float
    free_gb: float


class WorkerStatus(BaseModel):
    online: bool
    heartbeat_age_s: float | None = None
    at: str | None = None
    pid: int | None = None
    comfyui_up: bool | None = None
    comfyui_pid: int | None = None
    current_job: str | None = None
    last_model: str | None = None
    models_resident: bool | None = None
    comfyui_restarts: int | None = None


class QueueSummary(BaseModel):
    queued: int
    running: int
    paused: bool


class ComfyHealth(BaseModel):
    ok: bool
    version: str | None = None
    pytorch: str | None = None
    device: str | None = None
    vram_total: int | None = None
    vram_free: int | None = None
    queue_running: int | None = None
    queue_pending: int | None = None
    error: str | None = None


class InferenceStatus(BaseModel):
    comfyui: ComfyHealth


class ServerIdentity(BaseModel):
    version: str
    hostname: str
    os: str
    cpu: str


class SystemInfo(BaseModel):
    server: ServerIdentity
    gpu: Gpu
    memory: Memory
    worker: WorkerStatus
    inference: InferenceStatus
    queue: QueueSummary


class Paused(BaseModel):
    paused: bool


class Requested(BaseModel):
    requested: bool
    note: str | None = None


class ServerSettings(BaseModel):
    idle_unload_minutes: int = Field(description="Unload models after this many idle minutes; 0 = never")
    queue_paused: bool


class ServerSettingsPatch(BaseModel):
    idle_unload_minutes: int | None = Field(default=None, ge=0, le=240)


class Logs(BaseModel):
    source: Literal["worker", "gateway", "comfyui"]
    lines: list[str]


# ---- jobs ---------------------------------------------------------------------------------------
class JobError(BaseModel):
    code: str
    message: str | None = None


class JobOut(BaseModel):
    id: str
    task: Task
    model_id: str
    preset: str | None
    params: dict[str, Any] = Field(description="Fully resolved parameters, including the seed actually used")
    input_media_ids: list[str]
    template: str
    status: JobStatus
    stage: Stage | None
    priority: int
    progress: float | None = Field(description="0..1 from real sampler steps; null when not measurable")
    step: int | None
    total_steps: int | None
    sampler_index: int | None
    sampler_count: int | None
    preview_version: int | None = Field(default=None, description="Version of the current temporary preview frame")
    queue_position: int | None
    attempts: int
    error: JobError | None
    result_media_ids: list[str]
    output_text: str | None = Field(default=None, description="The result of a text task, such as a written prompt")
    timings: dict[str, float] | None = Field(description="Seconds per stage plus 'total'")
    retry_of: str | None
    created_at: str
    started_at: str | None
    finished_at: str | None


class JobCreated(BaseModel):
    job: JobOut
    created: bool = Field(description="False when the Idempotency-Key matched an earlier submission")


class JobRef(BaseModel):
    job: JobOut


class DreamerConversation(BaseModel):
    id: str
    title: str
    created_at: str
    updated_at: str


class DreamerConversationList(BaseModel):
    items: list[DreamerConversation]


class DreamerMessage(BaseModel):
    id: str
    role: Literal["user", "assistant"]
    text: str
    image_id: str | None = None
    job_id: str | None = None


class DreamerConversationDetail(DreamerConversation):
    messages: list[DreamerMessage]
    pending_job_id: str | None = None


class JobList(BaseModel):
    items: list[JobOut]
    next_cursor: str | None


# ---- media --------------------------------------------------------------------------------------
class MediaUrls(BaseModel):
    file: str
    stream: str
    thumbnail: str


class MediaOut(BaseModel):
    id: str
    kind: Literal["image", "video"]
    role: Literal["input", "output", "work"]
    mime: str
    bytes: int
    width: int | None
    height: int | None
    frames: int | None
    fps: float | None
    duration_s: float | None
    job_id: str | None
    model_id: str | None
    prompt: str | None
    title: str | None
    favorite: bool
    source_media_ids: list[str]
    meta: dict[str, Any] | None = Field(description="Reproducibility metadata: model version, quantization, "
                                                    "template, all parameters, model file SHA-256")
    created_at: str
    urls: MediaUrls


class MediaList(BaseModel):
    items: list[MediaOut]
    next_cursor: str | None


class MediaDeleted(BaseModel):
    deleted: str
    recoverable: bool


class JobDeleted(BaseModel):
    deleted: str
    media_trashed: list[str]
    recoverable: bool


class BatchDeleted(BaseModel):
    deleted: list[str]


class MediaRestored(BaseModel):
    restored: list[str]


class MediaPurged(BaseModel):
    purged: list[str] = Field(description="Removed from the studio; their files are in the PC's Recycle Bin")
    skipped: list[str] = Field(description="Not in the trash, used by a queued job, or Windows could not move them")


class CollectionOut(BaseModel):
    id: str
    name: str
    count: int
    cover_media_id: str | None = None
    created_at: str | None = None


class CollectionList(BaseModel):
    items: list[CollectionOut]


# ---- models -------------------------------------------------------------------------------------
class DownloadOut(BaseModel):
    id: str
    model_id: str
    status: str
    total_bytes: int | None
    done_bytes: int | None
    current_file: str | None
    bytes_per_s: float | None
    error: str | None
    created_at: str
    updated_at: str


class DownloadList(BaseModel):
    items: list[DownloadOut]


class DownloadStarted(BaseModel):
    download_id: str


class ModelFileOut(BaseModel):
    name: str
    dest: str
    bytes: int
    sha256: str
    status: Literal["verified", "present", "partial", "missing"]
    source: str
    revision: str


class ParamSpecOut(BaseModel):
    type: Literal["int", "float", "seed"]
    min: float | None = None
    max: float | None = None
    default: float | None = None
    step: float | None = None
    multiple_of: int | None = None
    frames_rule: str | None = None
    tasks: list[Task] | None = None


class TaskCapability(BaseModel):
    params: dict[str, ParamSpecOut]
    needs_input_image: bool
    needs_input_video: bool = False
    # How many input images the task takes, in order (try_on: the person, then the clothes).
    input_images: int = 0
    # video_extend: frames of the source the new clip repeats at its start (they are not added twice).
    overlap_frames: int | None = None


class Features(BaseModel):
    seed: bool
    batch: bool
    lora: bool
    controlnet: bool
    camera_control: Literal["prompt_only"] | None
    audio: bool
    first_last_frame: bool


class Capabilities(BaseModel):
    model_id: str
    kind: Literal["image", "video"]
    tasks: dict[str, TaskCapability]
    supports_negative_prompt: bool
    presets: dict[str, dict[str, Any]]
    features: Features


class ModelOut(BaseModel):
    id: str
    name: str
    kind: Literal["image", "video"]
    version: str
    provider: str
    license: str
    license_url: str
    description: str
    quantization: str
    tasks: list[Task]
    installed: bool
    resident: bool
    is_default: bool
    registry_defaults: list[str]
    download_bytes: int
    missing_bytes: int
    download: DownloadOut | None
    files: list[ModelFileOut] | None = None
    capabilities: Capabilities | None = None


class ModelList(BaseModel):
    items: list[ModelOut]
    defaults: dict[str, str]


class BenchmarkRow(BaseModel):
    case: str
    preset: str | None = None
    params: dict[str, Any] | None = None
    cold_start: bool | None = None
    start_state: Literal["unloaded", "warm"] | None = None
    ok: bool
    total_s: float | None = None
    stage_s: dict[str, float] | None = None
    telemetry: dict[str, Any] | None = None
    timestamp: str | None = None
    error: dict[str, Any] | None = None


class BenchmarkList(BaseModel):
    items: list[BenchmarkRow]


class RemovedFiles(BaseModel):
    removed_files: list[str]


# ---- presets ------------------------------------------------------------------------------------
class PresetOut(BaseModel):
    id: str
    name: str
    model_id: str
    task: str | None
    params: dict[str, Any]
    builtin: bool
    created_at: str | None = None


class PresetList(BaseModel):
    items: list[PresetOut]


class Deleted(BaseModel):
    deleted: str


# ---- WebSocket messages (not HTTP responses; added to the OpenAPI components for the clients) ---
class WsAuth(BaseModel):
    """First client message, within 10 s of connecting."""

    type: Literal["auth"]
    token: str
    since: int = Field(default=0, description="Last event seq the client has; events after it are replayed")


class WsReady(BaseModel):
    type: Literal["ready"]
    seq: int


class WsEvent(BaseModel):
    """Event names: job.queued, job.started, job.progress, job.preview, job.warning, job.requeued,
    job.completed, job.failed, job.cancelled, job.interrupted, queue.paused, queue.resumed,
    models.unloaded, download.progress, download.completed, download.failed, download.cancelled,
    download.paused."""

    type: Literal["event"]
    seq: int
    channel: Literal["jobs", "downloads", "system"]
    event: str
    job_id: str | None
    data: dict[str, Any]
    at: str


class WsTelemetry(BaseModel):
    type: Literal["telemetry"]
    gpu: Gpu
    memory: Memory
    queue: QueueSummary
    worker: WorkerStatus


class WsPing(BaseModel):
    type: Literal["ping"]
    t: float


class WsError(BaseModel):
    type: Literal["error"]
    code: str
    message: str


WS_MODELS: list[type[BaseModel]] = [WsAuth, WsReady, WsEvent, WsTelemetry, WsPing, WsError]
