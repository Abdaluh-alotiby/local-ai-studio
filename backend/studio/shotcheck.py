"""Measurable checks on film shots, next to what the vision-language model says about them (studio.director).

* ``sheet`` puts reference pictures and a new frame side by side: the checker model sees one picture at a time.
* ``grid`` takes 4 frames spread over a clip into one 2x2 picture, so a clip is judged on more than its first frame.
* ``dhash`` / ``similar``: a 64-bit difference hash; two neighbouring shots whose frames hash within a few bits are
  the same composition again (the "every shot looks alike" failure).
* ``motion_energy``: the mean luma change between consecutive frames (ffmpeg signalstats YDIF, 0-255). A clip that
  barely changes is an animated photograph, not a shot.
"""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

from PIL import Image

SHEET_HEIGHT = 512


def sheet(paths: list[Path], dest: Path, height: int = SHEET_HEIGHT, gap: int = 12) -> Path:
    """The pictures in order, scaled to one height, side by side on black."""
    ims = []
    for p in paths:
        with Image.open(p) as im:
            im = im.convert("RGB")
            ims.append(im.resize((max(1, round(im.width * height / im.height)), height), Image.LANCZOS))
    out = Image.new("RGB", (sum(i.width for i in ims) + gap * (len(ims) - 1), height))
    x = 0
    for im in ims:
        out.paste(im, (x, 0))
        x += im.width + gap
    out.save(dest)
    return dest


def frame_count(video: Path) -> int:
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-count_packets", "-show_entries",
                        "stream=nb_read_packets", "-of", "csv=p=0", str(video)],
                       capture_output=True, text=True, timeout=120, check=True)
    return int(r.stdout.strip().split(",")[0] or 0)


def grid(video: Path, dest: Path, width: int = 640) -> Path:
    """Four frames spread evenly over the clip (from the first to the last), tiled 2x2."""
    n = max(4, frame_count(video))
    picks = [0, n // 3, (2 * n) // 3, n - 1]
    expr = "+".join(f"eq(n\\,{i})" for i in picks)
    subprocess.run(["ffmpeg", "-y", "-hide_banner", "-v", "error", "-i", str(video), "-vf",
                    f"select='{expr}',scale={width}:-2,tile=2x2", "-frames:v", "1", "-fps_mode", "vfr", str(dest)],
                   check=True, timeout=300)
    return dest


def dhash(path: Path) -> int:
    with Image.open(path) as im:
        g = im.convert("L").resize((9, 8), Image.LANCZOS)
    px = list(g.tobytes())  # mode L: one byte per pixel
    bits = 0
    for row in range(8):
        for col in range(8):
            bits = (bits << 1) | (px[row * 9 + col] > px[row * 9 + col + 1])
    return bits


def distance(a: int, b: int) -> int:
    return bin(a ^ b).count("1")


SAME_COMPOSITION = 8  # of 64 bits: frames this close are the same framing of the same thing


def similar(a: Path, b: Path) -> bool:
    return distance(dhash(a), dhash(b)) <= SAME_COMPOSITION


_YDIF = re.compile(r"lavfi\.signalstats\.YDIF=([0-9.]+)")


def motion_energy(video: Path) -> float:
    """Mean absolute luma change between consecutive frames (0-255), measured at 320 px wide."""
    r = subprocess.run(["ffmpeg", "-hide_banner", "-v", "info", "-i", str(video), "-an", "-vf",
                        "scale=320:-2,signalstats,metadata=print:key=lavfi.signalstats.YDIF", "-f", "null", "-"],
                       capture_output=True, text=True, timeout=600, check=True)
    vals = [float(v) for v in _YDIF.findall(r.stderr + r.stdout)][1:]  # the first frame has nothing before it
    return round(sum(vals) / len(vals), 3) if vals else 0.0
