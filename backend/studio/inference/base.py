"""Provider interface. Every inference backend (ComfyUI today; Diffusers or custom later)
implements this so the worker and API never depend on a specific engine."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol

# Job stages reported to clients. Never invented: each comes from a real provider event.
STAGES = (
    "queued", "preparing", "loading_model", "encoding", "generating", "decoding",
    "post_processing", "saving", "completed", "failed", "cancelled", "interrupted",
)


@dataclass
class ProgressEvent:
    stage: str
    node: str | None = None
    node_class: str | None = None
    step: int | None = None            # current step within the active sampler
    total_steps: int | None = None     # steps of the active sampler
    sampler_index: int | None = None   # 0-based index of the active sampler
    sampler_count: int | None = None
    fraction: float | None = None      # overall fraction from real step events, else None
    preview_jpeg: bytes | None = None
    message: str | None = None


@dataclass
class OutputFile:
    path: Path | None  # None for text
    kind: str  # image|video|text
    meta: dict[str, Any] = field(default_factory=dict)
    text: str | None = None


@dataclass
class RunRequest:
    job_id: str
    template_id: str
    graph: dict[str, Any]
    sampler_nodes: list[str]
    output_node: str
    output_kind: str


class ProviderError(Exception):
    code = "provider_error"

    def __init__(self, message: str, *, detail: Any = None) -> None:
        super().__init__(message)
        self.detail = detail


class OutOfMemory(ProviderError):
    code = "out_of_memory"


class ProviderUnavailable(ProviderError):
    code = "provider_unavailable"


class Cancelled(ProviderError):
    code = "cancelled"


ProgressCallback = Callable[[ProgressEvent], Awaitable[None]]


class InferenceProvider(Protocol):
    name: str

    async def health(self) -> dict[str, Any]: ...

    async def upload_input(self, path: Path) -> str:
        """Make a local input file available to the provider; returns the provider's reference."""
        ...

    async def run(self, req: RunRequest, on_progress: ProgressCallback) -> list[OutputFile]: ...

    async def cancel(self, job_id: str) -> None: ...

    async def free_memory(self, unload_models: bool = True) -> None: ...

    async def loaded_models(self) -> list[str]: ...
