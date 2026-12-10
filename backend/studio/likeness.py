"""Likeness checks for personas: is this the same face, and the same body, as the stored ones?

Face: the vision model (Qwen3-VL, which can point) finds the face and 5 points (both eyes, nose tip, both mouth
corners). ``align_face`` turns that into the standard 112x112 face crop (the ArcFace 5-point template), and
``embed`` gets each crop's face print from the AdaFace model (``studio.face_runner``, run in ComfyUI's Python).
Two prints of the same person have a high cosine similarity; the pass mark is measured, not guessed.

Body: the vision model gives head top, chin, shoulders, hips, knees and ankles; ``body_ratios`` turns them into
proportions that don't depend on the picture's size (how many heads tall, shoulder to hip width, leg share of the
height, torso to leg), and ``compare_body`` checks each visible one against the stored profile.

Everything here is plain Python (the server has no numpy); positions from the model are 0-1000 of the picture.
"""

from __future__ import annotations

import json
import math
import re
import subprocess
from pathlib import Path
from typing import Any

from PIL import Image

from studio.config import REPO_ROOT, get_settings

# ---- face --------------------------------------------------------------------------------------------------------
FACE_SIZE = 112
# Where the 5 points sit in a standard 112x112 face (eye, eye, nose tip, mouth corner, mouth corner; the first of
# each pair is the one nearer the picture's left edge).
ARCFACE = ((38.2946, 51.6963), (73.5318, 51.5014), (56.0252, 71.7366), (41.5493, 92.3655), (70.7299, 92.2041))
FACE_POINTS = ("left_eye", "right_eye", "nose", "mouth_left", "mouth_right")
FACE_MODEL = Path("face") / "adaface_vit_tiny_ms1mv3.safetensors"
FACE_MODEL_SHA256 = "d60895095f95ab0fab8dda4e7b15278db01ba511583080d12f7ef575d747b7f2"

Point = tuple[float, float]


def parse_json(text: str) -> dict[str, Any]:
    """The first JSON object in the model's answer ({} when there is none or it doesn't parse)."""
    t = re.sub(r"```(?:json)?", "", text or "")
    start = t.find("{")
    while start != -1:
        depth = 0
        for i in range(start, len(t)):
            if t[i] == "{":
                depth += 1
            elif t[i] == "}":
                depth -= 1
                if depth == 0:
                    try:
                        out = json.loads(t[start:i + 1])
                    except ValueError:
                        break
                    return out if isinstance(out, dict) else {}
        start = t.find("{", start + 1)
    return {}


def _point(v: Any) -> Point | None:
    if isinstance(v, dict):
        v = [v.get("x"), v.get("y")]
    if not isinstance(v, (list, tuple)) or len(v) != 2:
        return None
    try:
        x, y = float(v[0]), float(v[1])
    except (TypeError, ValueError):
        return None
    return (x, y) if 0 <= x <= 1000 and 0 <= y <= 1000 else None


def number(v: Any) -> float | None:
    try:
        n = float(v)
    except (TypeError, ValueError):
        return None
    return n if math.isfinite(n) else None


def face_points(answer: dict[str, Any], width: int, height: int) -> list[Point] | None:
    """The 5 face points in pixels, in template order, or None when they are missing or not face-shaped (eyes
    above the nose, the nose above the mouth, left of right)."""
    pts = [_point(answer.get(k)) for k in FACE_POINTS]
    if any(p is None for p in pts):
        return None
    px = [(p[0] * width / 1000, p[1] * height / 1000) for p in pts if p is not None]
    le, re_, nose, ml, mr = px
    if math.dist(le, re_) < 4 or le[0] >= re_[0] or ml[0] >= mr[0]:
        return None
    eyes_y, mouth_y = (le[1] + re_[1]) / 2, (ml[1] + mr[1]) / 2
    if not eyes_y < nose[1] < mouth_y:
        return None
    return px


def similarity_transform(src: list[Point], dst: tuple[Point, ...] | list[Point]) -> tuple[float, float, float, float]:
    """Least-squares rotation + uniform scale + shift taking ``src`` onto ``dst``: (a, b, tx, ty) with
    x' = a*x - b*y + tx, y' = b*x + a*y + ty."""
    n = len(src)
    sx, sy = sum(p[0] for p in src) / n, sum(p[1] for p in src) / n
    dx, dy = sum(p[0] for p in dst) / n, sum(p[1] for p in dst) / n
    num_a = num_b = den = 0.0
    for (x, y), (u, v) in zip(src, dst, strict=True):
        x, y, u, v = x - sx, y - sy, u - dx, v - dy
        num_a += x * u + y * v
        num_b += x * v - y * u
        den += x * x + y * y
    a, b = num_a / den, num_b / den
    return a, b, dx - (a * sx - b * sy), dy - (b * sx + a * sy)


def align_face(src: Path, points: list[Point], dest: Path) -> Path:
    """The standard 112x112 face crop: the 5 points moved onto the template (one rotation, scale and shift)."""
    a, b, tx, ty = similarity_transform(points, ARCFACE)
    k = a * a + b * b
    # PIL maps each output pixel back to the input: the inverse of the transform above.
    ia, ib = a / k, b / k
    coeffs = (ia, ib, -(ia * tx + ib * ty), -ib, ia, -(-ib * tx + ia * ty))
    with Image.open(src) as im:
        out = im.convert("RGB").transform((FACE_SIZE, FACE_SIZE), Image.Transform.AFFINE, coeffs,
                                          resample=Image.Resampling.BICUBIC)
    dest.parent.mkdir(parents=True, exist_ok=True)
    out.save(dest)
    return dest


def face_model_path() -> Path:
    return get_settings().models_path / FACE_MODEL


def face_model_ready() -> bool:
    return face_model_path().is_file()


def _comfy_python() -> Path:
    root = get_settings().comfy_path / ".venv"
    win = root / "Scripts" / "python.exe"
    return win if win.exists() else root / "bin" / "python"


def embed(crops: list[Path]) -> list[list[float]]:
    """Face prints (512 numbers, length 1) for aligned crops. Runs studio/face_runner.py in ComfyUI's Python on
    the CPU, so it never competes with a running GPU job."""
    if not crops:
        return []
    req = json.dumps({"model": str(face_model_path()), "images": [str(p) for p in crops]})
    runner = REPO_ROOT / "backend" / "studio" / "face_runner.py"
    out = subprocess.run([str(_comfy_python()), "-I", str(runner)], input=req, capture_output=True, text=True,
                         timeout=180, check=True)
    return json.loads(out.stdout)["embeddings"]


def cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b, strict=True))
    na, nb = math.sqrt(sum(x * x for x in a)), math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def mean_print(prints: list[list[float]]) -> list[float]:
    """The stored face print: the average of several (front, three-quarter, the anchor), made length 1 again."""
    avg = [sum(col) / len(prints) for col in zip(*prints, strict=True)]
    n = math.sqrt(sum(x * x for x in avg)) or 1.0
    return [round(x / n, 6) for x in avg]


# ---- body --------------------------------------------------------------------------------------------------------
BODY_POINTS = ("head_top", "chin", "shoulder_left", "shoulder_right", "hip_left", "hip_right", "knee_left",
               "knee_right", "ankle_left", "ankle_right")
# How far each proportion may drift from the stored one (share of the stored value). Measured 2026-12-05 on two
# personas (body sheet vs a new full-body picture of the same person): heads tall drifted 6%, leg share 3-11%,
# shoulder to hip 11-16%, torso to leg 0-26% (the model's hip points wander most), so those are looser.
BODY_TOLERANCE = {"heads_tall": 0.12, "shoulder_hip": 0.20, "leg_share": 0.14, "torso_leg": 0.30}
# Face prints (AdaFace, cosine), measured the same day: the same made-up person in new outfits, places, poses and
# expressions scored 0.21-0.78; two different people -0.15 to 0.04. Below PASS is someone else.
FACE_PASS = 0.20
FACE_STRONG = 0.45


def _mid(a: Point, b: Point) -> Point:
    return ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)


def body_ratios(answer: dict[str, Any], width: int, height: int) -> dict[str, float]:
    """Size-free proportions from the visible body points (only those the points allow)."""
    p: dict[str, Point] = {}
    for k in BODY_POINTS:
        q = _point(answer.get(k))
        if q is not None:
            p[k] = (q[0] * width / 1000, q[1] * height / 1000)
    out: dict[str, float] = {}
    shoulders = "shoulder_left" in p and "shoulder_right" in p
    hips = "hip_left" in p and "hip_right" in p
    ankles = "ankle_left" in p and "ankle_right" in p
    if shoulders and hips:
        hip_w = math.dist(p["hip_left"], p["hip_right"])
        if hip_w > 2:
            out["shoulder_hip"] = math.dist(p["shoulder_left"], p["shoulder_right"]) / hip_w
    if "head_top" in p and ankles:
        feet = _mid(p["ankle_left"], p["ankle_right"])
        tall = math.dist(p["head_top"], feet)
        if tall > 20:
            if "chin" in p and p["chin"][1] > p["head_top"][1]:
                out["heads_tall"] = tall / math.dist(p["head_top"], p["chin"])
            if hips:
                out["leg_share"] = math.dist(_mid(p["hip_left"], p["hip_right"]), feet) / tall
    if shoulders and hips and ankles:
        hip_mid = _mid(p["hip_left"], p["hip_right"])
        leg = math.dist(hip_mid, _mid(p["ankle_left"], p["ankle_right"]))
        if leg > 2:
            out["torso_leg"] = math.dist(_mid(p["shoulder_left"], p["shoulder_right"]), hip_mid) / leg
    return {k: round(v, 4) for k, v in out.items()}


def mean_ratios(profiles: list[dict[str, float]]) -> dict[str, float]:
    keys = {k for p in profiles for k in p}
    return {k: round(sum(p[k] for p in profiles if k in p) / sum(1 for p in profiles if k in p), 4)
            for k in sorted(keys)}


def compare_body(stored: dict[str, float], new: dict[str, float]) -> dict[str, Any]:
    """Each proportion both pictures show, its drift from the stored one, and whether they agree: all within
    tolerance, or all but one when three or more can be measured (one pointing slip is forgiven). ``ok`` is None
    when there is too little to judge: a close-up shows none, and a waist-up picture only shoulder to hip, which a
    different outfit alone moves past its tolerance (measured 2026-12-05: 28% between a t-shirt and a turtleneck of
    the same person). Then the vision model's build score decides."""
    drift = {k: round(abs(new[k] - stored[k]) / stored[k], 4) for k in BODY_TOLERANCE
             if k in stored and k in new and stored[k]}
    if len(drift) < 2:
        return {"drift": drift, "ok": None}
    out = sum(drift[k] > BODY_TOLERANCE[k] for k in drift)
    return {"drift": drift, "ok": out == 0 or (len(drift) >= 3 and out == 1)}
