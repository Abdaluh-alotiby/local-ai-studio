"""Workflow template loading, parameter validation and graph building.

Parameters are validated against the model's capability schema from the registry. Graphs are
built by setting typed values on a deep copy of a server-side template (never by string
substitution), so client input cannot alter graph structure.
"""

from __future__ import annotations

import copy
import json
import math
import secrets
from functools import lru_cache
from typing import Any

from pydantic import BaseModel

from studio.config import get_settings
from studio.model_manager.registry import ModelSpec, get_registry

MAX_PROMPT_CHARS = 4000
SEED_MAX = 2**53 - 1
TEXT_PARAMS = {"prompt", "negative_prompt"}
# Set by the server, never accepted from clients: computed from validated params, or by the worker.
DERIVED = {"steps_split", "width_half", "height_half", "filename_prefix", "input_image", "input_image_2",
           "input_image_3", "input_video", "scale_width", "scale_height", "pad_left", "pad_top", "pad_right",
           "pad_bottom", "expand_prompt", "input_image_4"}

# Image expand (outpainting): the canvas the edit model fills. Its edit path keeps a picture's own size when the
# short edge is 1024-2048 and both sides are multiples of 32, so the padded canvas is built to exactly that and the
# original can be pasted back pixel for pixel. Shapes past 4:1 are refused (the long side would pass 4096).
EXPAND_SIDES = ("left", "top", "right", "bottom")
EXPAND_GRID, EXPAND_MIN_SHORT, EXPAND_MAX_SHORT, EXPAND_MAX_AREA, EXPAND_MAX_RATIO = 32, 1024, 2016, 2048 * 2048, 4.0
EXPAND_WHERE = {"left": "on the left", "top": "above it", "right": "on the right", "bottom": "below it"}
EXPAND_HOW = {"left": "to the left", "top": "upward (more sky, ceiling or background)", "right": "to the right",
              "bottom": "downward (more ground, floor and objects)"}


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
        elif spec.frames_step and (v - spec.frames_offset) % spec.frames_step:
            k, r = spec.frames_step, spec.frames_offset
            examples = ", ".join(str(k * round((x - r) / k) + r) for x in (49, 97, 121))
            errors[name] = f"must be {spec.frames_rule} (e.g. {examples})"
        out[name] = v

    prompt = merged.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        if task in ("text_to_image", "text_to_video", "video_to_video"):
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
    return with_derived(out)


def with_derived(params: dict[str, Any]) -> dict[str, Any]:
    """Values templates need that follow from validated params.

    steps_split: where a two-expert (Wan 14B) graph hands over to the second sampler.
    width_half/height_half: LTX-2.x samples at half size, then a latent upscaler doubles it.
    """
    out = {k: v for k, v in params.items() if k not in ("steps_split", "width_half", "height_half")}
    if "steps" in out:
        out["steps_split"] = max(1, out["steps"] // 2)
    if "width" in out and "height" in out:
        out["width_half"], out["height_half"] = out["width"] // 2, out["height"] // 2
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
    return with_derived({**resolved, "width": w, "height": h})


def fit_same_aspect(model: ModelSpec, task: str, resolved: dict[str, Any], in_w: int, in_h: int) -> dict[str, Any]:
    """Generation size for continuing an existing video: the closest aspect ratio the model's size
    multiples allow (so the repeated overlap frames line up when the clip is joined back without a
    zoom jump), then the pixel count closest to the source's.

    Measured: a 672x880 Wan video continued at 640x896 (7% off in shape) jumped visibly at the join;
    640x832 is 0.7% off.
    """
    specs = model.params_for(task)
    sw, sh = specs.get("width"), specs.get("height")
    if not sw or not sh or in_w <= 0 or in_h <= 0:
        return resolved
    mw, mh = sw.multiple_of or 1, sh.multiple_of or 1
    aspect, area = in_w / in_h, in_w * in_h
    best: tuple[tuple[int, float], int, int] | None = None
    w = math.ceil((sw.min or mw) / mw) * mw
    while w <= (sw.max or in_w * 2):
        for h in {math.floor(w / aspect / mh) * mh, math.ceil(w / aspect / mh) * mh}:
            if h < (sh.min or mh) or h > (sh.max or in_h * 2):
                continue
            scale = w * h / area
            if not 0.6 <= scale <= 1.3:
                continue
            # Shape first (errors under 1% count as equal), then the closest pixel count.
            key = (round(abs(math.log((w / h) / aspect)) * 100), abs(math.log(scale)))
            if best is None or key < best[0]:
                best = (key, w, h)
        w += mw
    if best is None:
        return fit_to_input_aspect(model, task, {}, {**resolved, "width": in_w, "height": in_h}, in_w, in_h)
    return with_derived({**resolved, "width": best[1], "height": best[2]})


def _and(words: list[str]) -> str:
    return words[0] if len(words) == 1 else ", ".join(words[:-1]) + " and " + words[-1]


def expand_plan(resolved: dict[str, Any], in_w: int, in_h: int) -> dict[str, Any]:
    """Image expand: the sides to add (percent of the picture's width for left/right, of its height for top/bottom)
    -> the original's scaled size, the padding in pixels and the fill instruction for those sides.

    Measured on the H3-Image edit (2026-12-04): a generic "fill the gray" instruction filled left/right padding but
    left top/bottom padding gray; naming the directions ("upward ... downward ...") filled both.
    """
    pct = {s: int(resolved.get(s) or 0) for s in EXPAND_SIDES}
    if not any(pct.values()):
        raise ParamError({"left": "expand at least one side"})
    fw, fh = 1 + (pct["left"] + pct["right"]) / 100, 1 + (pct["top"] + pct["bottom"]) / 100
    cw, ch = in_w * fw, in_h * fh
    if max(cw / ch, ch / cw) > EXPAND_MAX_RATIO:
        raise ParamError({"left": "the expanded picture would be more than 4 times as long as it is wide"})
    short = min(cw, ch)
    high = min(EXPAND_MAX_SHORT / short, math.sqrt(EXPAND_MAX_AREA / (cw * ch)))
    scale = max(EXPAND_MIN_SHORT / short, min(1.0, high))
    g = EXPAND_GRID
    sw, sh = round(in_w * scale), round(in_h * scale)
    pads: dict[str, int] = {}
    for a, b, size, total in (("left", "right", sw, cw * scale), ("top", "bottom", sh, ch * scale)):
        if pct[a] + pct[b] == 0:
            canvas = max(g, round(size / g) * g)  # this axis isn't padded: nudge the picture onto the grid
            pads[a] = pads[b] = 0
        else:
            canvas = math.ceil(max(total, size + 8) / g) * g
            pads[a] = round((canvas - size) * pct[a] / (pct[a] + pct[b]))
            pads[b] = canvas - size - pads[a]
        if a == "left":
            sw = canvas - pads["left"] - pads["right"]
        else:
            sh = canvas - pads["top"] - pads["bottom"]
    on = [s for s in EXPAND_SIDES if pct[s]]
    text = (f"Picture 1 is a photo with flat gray empty areas {_and([EXPAND_WHERE[s] for s in on])}. Fill the gray "
            f"areas by extending the scene {_and([EXPAND_HOW[s] for s in on])}: continue the background, ground, "
            "objects and lighting with matching perspective, colors and style, so it looks like one larger photo. "
            "Keep the original photo area exactly as it is. No borders, no frames, no gray or blurred bands.")
    return {**resolved, "scale_width": sw, "scale_height": sh, "pad_left": pads["left"], "pad_top": pads["top"],
            "pad_right": pads["right"], "pad_bottom": pads["bottom"], "expand_prompt": text}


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
    return drop_unused_images(graph)


def drop_unused_images(graph: dict[str, Any]) -> dict[str, Any]:
    """Remove picture slots the job didn't fill: a LoadImage left without a file, and every input wired to it.
    Lets one template take a varying number of reference pictures (the film's scene frames take 1 to 3)."""
    empty = {nid for nid, n in graph.items() if n["class_type"] == "LoadImage" and not n["inputs"].get("image")}
    for nid in empty:
        del graph[nid]
    if empty:
        for n in graph.values():
            for k in [k for k, v in n["inputs"].items() if isinstance(v, list) and v and v[0] in empty]:
                del n["inputs"][k]
    return graph


def template_for(model_id: str, task: str) -> Template:
    model = get_registry().model(model_id)
    return load_template(model.templates[task])
