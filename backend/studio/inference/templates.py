"""Workflow template loading, parameter validation and graph building.

Parameters are validated against the model's capability schema from the registry. Graphs are
built by setting typed values on a deep copy of a server-side template (never by string
substitution), so client input cannot alter graph structure.
"""

from __future__ import annotations

import copy
import json
import secrets
from functools import lru_cache
from typing import Any

from pydantic import BaseModel

from studio.config import get_settings
from studio.model_manager.registry import ModelSpec, get_registry

MAX_PROMPT_CHARS = 4000
SEED_MAX = 2**53 - 1
TEXT_PARAMS = {"prompt", "negative_prompt"}
DERIVED = {"steps_split", "filename_prefix", "input_image"}


class Template(BaseModel):
    id: str
    version: int
    description: str = ""
    graph: dict[str, dict[str, Any]]
    bindings: dict[str, list[tuple[str, str]]]
    progress: dict[str, list[str]]
    output: dict[str, str]

    def check(self) -> Template:
        for param, targets in self.bindings.items():
            for node, inp in targets:
                if node not in self.graph:
                    raise ValueError(f"template {self.id}: binding {param} -> missing node {node}")
                if inp not in self.graph[node]["inputs"]:
                    raise ValueError(f"template {self.id}: binding {param} -> missing input {node}.{inp}")
        if self.output["node"] not in self.graph:
            raise ValueError(f"template {self.id}: output node missing")
        return self


@lru_cache
def load_template(template_id: str) -> Template:
    if not template_id.replace("_", "").isalnum():
        raise ValueError("invalid template id")
    path = get_settings().workflows_dir / f"{template_id}.json"
    return Template.model_validate(json.loads(path.read_text("utf-8"))).check()


class ParamError(ValueError):
    def __init__(self, errors: dict[str, str]) -> None:
        super().__init__("; ".join(f"{k}: {v}" for k, v in errors.items()))
        self.errors = errors


def resolve_params(model: ModelSpec, task: str, raw: dict[str, Any], preset: str | None = None) -> dict[str, Any]:
    """Apply preset + defaults, then validate every value against the model's schema."""
    if task not in model.tasks:
        raise ParamError({"task": f"{model.id} does not support {task}"})
    specs = model.params_for(task)
    errors: dict[str, str] = {}
    out: dict[str, Any] = {}

    allowed = set(specs) | TEXT_PARAMS | {"seed"}
    unknown = set(raw) - allowed
    for k in unknown:
        errors[k] = "not supported by this model/task"

    base: dict[str, Any] = {k: s.default for k, s in specs.items() if s.default is not None}
    if preset:
        if preset not in model.presets:
            errors["preset"] = f"unknown preset; choose from {sorted(model.presets)}"
        else:
            base.update({k: v for k, v in model.presets[preset].items() if k in specs})
    merged = {**base, **{k: v for k, v in raw.items() if k in allowed and v is not None}}

    for name, spec in specs.items():
        if name not in merged:
            continue
        v = merged[name]
        try:
            if spec.type == "int":
                if isinstance(v, bool) or float(v) != int(float(v)):
                    raise ValueError
                v = int(v)
            elif spec.type == "float":
                v = float(v)
        except (TypeError, ValueError):
            errors[name] = f"must be {spec.type}"
            continue
        if spec.min is not None and v < spec.min:
            errors[name] = f"must be >= {spec.min:g}"
        elif spec.max is not None and v > spec.max:
            errors[name] = f"must be <= {spec.max:g}"
        elif spec.multiple_of and v % spec.multiple_of:
            errors[name] = f"must be a multiple of {spec.multiple_of}"
        elif spec.frames_rule == "4n+1" and (v - 1) % 4:
            errors[name] = "must be 4n+1 (e.g. 49, 73, 81, 121)"
        out[name] = v

    prompt = merged.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        if task in ("text_to_image", "text_to_video"):
            errors["prompt"] = "required"
        prompt = prompt if isinstance(prompt, str) else ""
    if len(prompt) > MAX_PROMPT_CHARS:
        errors["prompt"] = f"at most {MAX_PROMPT_CHARS} characters"
    out["prompt"] = prompt.strip()

    neg = merged.get("negative_prompt")
    if neg:
        if not model.supports_negative_prompt:
            errors["negative_prompt"] = "not supported by this model"
        elif not isinstance(neg, str) or len(neg) > MAX_PROMPT_CHARS:
            errors["negative_prompt"] = f"string of at most {MAX_PROMPT_CHARS} characters"
        else:
            out["negative_prompt"] = neg.strip()
    elif model.supports_negative_prompt:
        out["negative_prompt"] = ""

    seed = merged.get("seed")
    if seed is None or seed == -1:
        out["seed"] = secrets.randbelow(SEED_MAX)
    else:
        try:
            seed = int(seed)
            if not 0 <= seed <= SEED_MAX:
                raise ValueError
            out["seed"] = seed
        except (TypeError, ValueError):
            errors["seed"] = f"integer between 0 and {SEED_MAX}"

    if errors:
        raise ParamError(errors)
    if "steps" in out:
        out["steps_split"] = max(1, out["steps"] // 2)
    return out


def fit_to_input_aspect(model: ModelSpec, task: str, raw: dict[str, Any], resolved: dict[str, Any],
                        in_w: int, in_h: int) -> dict[str, Any]:
    """Match the output's aspect ratio to the input image when the client didn't choose a size.

    Wan's latent nodes and our i2i graph center-crop the input to the target size, so a square or
    portrait photo rendered at a landscape preset loses most of the picture (measured: a 1024x1024
    input at 832x480 kept only the middle band). The preset's pixel budget is kept and the shape
    follows the input, rounded to the model's size multiple and clamped to its limits.
    """
    if "width" in raw or "height" in raw or "width" not in resolved or "height" not in resolved:
        return resolved
    specs = model.params_for(task)
    sw, sh = specs.get("width"), specs.get("height")
    if not sw or not sh or in_w <= 0 or in_h <= 0:
        return resolved
    area = resolved["width"] * resolved["height"]
    aspect = in_w / in_h

    def snap(v: float, s: Any) -> int:
        m = s.multiple_of or 1
        v = max(s.min or m, min(s.max or v, v))
        return max(m, int(round(v / m)) * m)

    w = snap((area * aspect) ** 0.5, sw)
    h = snap(area / w, sh)
    return {**resolved, "width": w, "height": h}


def build_graph(template: Template, params: dict[str, Any]) -> dict[str, Any]:
    graph = copy.deepcopy(template.graph)
    for name, targets in template.bindings.items():
        if name not in params:
            continue
        value = params[name]
        if not isinstance(value, (int, float, str)) or isinstance(value, bool):
            raise ParamError({name: "invalid value type"})
        for node, inp in targets:
            graph[node]["inputs"][inp] = value
    return graph


def template_for(model_id: str, task: str) -> Template:
    model = get_registry().model(model_id)
    return load_template(model.templates[task])
