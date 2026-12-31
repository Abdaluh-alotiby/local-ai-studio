"""Typed loader for ``models/registry.yaml``.

The registry is the single allow-list of downloadable/loadable models. Clients refer to models
only by registry ID; they can never supply repository URLs or file paths.
"""

from __future__ import annotations

import re
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

import yaml
from pydantic import BaseModel, Field, model_validator

from studio.config import get_settings

# image_fix: a separate correction pipeline (inspect an image, then repair it), not a generation task.
# video_extend: continue a finished video with a new clip that starts from its last frames (studio.extend).
Task = Literal[
    "text_to_image", "image_to_image", "image_to_video", "text_to_video", "image_fix", "video_extend",
    "video_to_video", "try_on",
    "extract_clothes",
    # image_expand: outpainting, the picture extended on the sides the client picks (the original kept as it is).
    "image_expand",
    # Persona steps, queued only by studio.persona: look at a picture (find the face or body points, compare,
    # read age and nudity), write a persona picture's prompt, draw the persona from its stored references.
    "persona_look", "persona_write", "persona_write_safe", "persona_shot",
    # Film steps, queued only by studio.film: notes on a reference picture, the storyboard, a scene's first frame.
    "describe_image", "storyboard", "scene_keyframe",
    # The prompt writer: a short idea (and optionally the picture to animate) in, a full prompt out (text).
    "prompt_expand", "dreamer_load", "dreamer_chat",
    # Director 2: the shot plan (its rules live in the template), and the checks: the vision model scores a
    # shot's frame (or 4 frames of its clip) against what was planned.
    "shot_plan", "shot_check",
]
ALLOWED_DESTS = {
    "diffusion_models", "text_encoders", "vae", "loras", "upscale_models", "latent_upscale_models", "checkpoints",
}
_SHA = re.compile(r"^[0-9a-f]{64}$")
_REV = re.compile(r"^[0-9a-f]{40}$")


class Source(BaseModel):
    repo: str
    revision: str

    @model_validator(mode="after")
    def _check(self) -> Source:
        if not _REV.match(self.revision):
            raise ValueError(f"revision for {self.repo} must be a pinned 40-char commit sha")
        if not re.match(r"^[\w.-]+/[\w.-]+$", self.repo):
            raise ValueError(f"invalid repo id {self.repo!r}")
        return self


class ModelFile(BaseModel):
    id: str = ""
    source: str
    path: str
    dest: str
    size: int
    sha256: str

    @property
    def filename(self) -> str:
        return Path(self.path).name

    @model_validator(mode="after")
    def _check(self) -> ModelFile:
        if not self.path.endswith(".safetensors"):
            raise ValueError(f"{self.path}: only .safetensors files are allowed")
        if self.dest not in ALLOWED_DESTS:
            raise ValueError(f"{self.path}: dest {self.dest!r} not allowed")
        if not _SHA.match(self.sha256):
            raise ValueError(f"{self.path}: sha256 must be 64 lowercase hex chars")
        if ".." in self.path or self.path.startswith("/"):
            raise ValueError(f"{self.path}: path traversal")
        return self


class ParamSpec(BaseModel):
    type: Literal["int", "float", "seed"]
    min: float | None = None
    max: float | None = None
    default: float | None = None
    step: float | None = None
    multiple_of: int | None = None
    # Video length rule "Kn+R": Wan needs 4n+1 frames, LTX-2.x 8n+1, MiniMax H3 17n+5.
    frames_rule: Literal["4n+1", "8n+1", "17n+5"] | None = None
    tasks: list[Task] | None = None

    @property
    def frames_step(self) -> int | None:
        return int(self.frames_rule.split("n")[0]) if self.frames_rule else None

    @property
    def frames_offset(self) -> int:
        return int(self.frames_rule.split("+")[1]) if self.frames_rule else 0


class ModelSpec(BaseModel):
    id: str = ""
    name: str
    kind: Literal["image", "video"]
    version: str
    provider: Literal["comfyui", "pixelsprite"]
    license: str
    license_url: str
    description: str
    quantization: str
    files: list[str]
    tasks: list[Task]
    templates: dict[str, str]
    supports_negative_prompt: bool = False
    params: dict[str, ParamSpec] = Field(default_factory=dict)
    presets: dict[str, dict[str, Any]] = Field(default_factory=dict)

    def params_for(self, task: str) -> dict[str, ParamSpec]:
        return {k: v for k, v in self.params.items() if v.tasks is None or task in v.tasks}


class Registry(BaseModel):
    version: int
    sources: dict[str, Source]
    files: dict[str, ModelFile]
    models: dict[str, ModelSpec]
    defaults: dict[str, str]

    @model_validator(mode="after")
    def _link(self) -> Registry:
        for fid, f in self.files.items():
            f.id = fid
            if f.source not in self.sources:
                raise ValueError(f"file {fid}: unknown source {f.source}")
        for mid, m in self.models.items():
            m.id = mid
            for fid in m.files:
                if fid not in self.files:
                    raise ValueError(f"model {mid}: unknown file {fid}")
            for task in m.tasks:
                if task not in m.templates:
                    raise ValueError(f"model {mid}: task {task} has no workflow template")
        for key, mid in self.defaults.items():
            if mid not in self.models:
                raise ValueError(f"default {key}: unknown model {mid}")
        return self

    def model(self, model_id: str) -> ModelSpec:
        try:
            return self.models[model_id]
        except KeyError:
            raise KeyError(f"unknown model {model_id!r}") from None

    def files_for(self, model_id: str) -> list[ModelFile]:
        return [self.files[f] for f in self.model(model_id).files]

    def url_for(self, f: ModelFile) -> str:
        s = self.sources[f.source]
        return f"https://huggingface.co/{s.repo}/resolve/{s.revision}/{f.path}"

    def local_path(self, f: ModelFile, models_root: Path | None = None) -> Path:
        root = models_root or get_settings().models_path
        return root / f.dest / f.filename


def load_registry(path: Path) -> Registry:
    with path.open("r", encoding="utf-8") as fh:
        data = yaml.safe_load(fh)
    return Registry.model_validate(data)


@lru_cache
def get_registry() -> Registry:
    return load_registry(get_settings().registry_path)
