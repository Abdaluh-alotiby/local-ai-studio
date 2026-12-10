"""Video extension: continue a finished video with a new clip.

1. ``tail_clip`` writes the last ``OVERLAP_FRAMES`` frames of the source (resampled to the model's 24 fps
   and cropped to the generation size) as a short lossless clip.
2. The extend workflow conditions the first latent frames on that clip, so the new clip *starts with* the
   old clip's last 0.7 s and carries its motion forward.
3. ``join`` appends the new clip minus that overlap to the untouched source, with sound.

Each extension renders only the new part, so GPU memory use is the same as one normal clip however long
the video grows; only rendering time adds up.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

from studio.media import ffprobe, has_nvenc

OVERLAP_FRAMES = 17  # 1 + 2*8: three LTX latent frames, about 0.7 s at 24 fps
EXTEND_FPS = 24


def _run(cmd: list[str], timeout: int = 900) -> None:
    subprocess.run(["ffmpeg", "-y", "-hide_banner", "-v", "error", *cmd], check=True, timeout=timeout)


def _count_frames(path: Path) -> int:
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries",
         "stream=nb_read_frames", "-of", "csv=p=0", str(path)],
        capture_output=True, text=True, check=True, timeout=120,
    )
    return int(r.stdout.strip().split(",")[0])


def tail_clip(src: Path, dest: Path, width: int, height: int,
              frames: int = OVERLAP_FRAMES, fps: int = EXTEND_FPS) -> Path:
    """The last ``frames`` frames of ``src`` at ``fps``, scaled and centre-cropped to ``width`` x ``height``."""
    span = dest.with_name(dest.stem + "_span.mp4")
    seconds = frames / fps + 1.0  # a little more than needed, then keep exactly the last `frames`
    src_fps = ffprobe(src)["fps"] or fps
    # A plain fps change repeats frames (16 -> 24 fps duplicates every other one) and the model copies
    # that stutter into the new clip (measured on a Wan 16 fps source); interpolate the motion instead.
    rate = f"fps={fps}" if abs(src_fps - fps) < 0.01 else f"minterpolate=fps={fps}:mi_mode=mci:mc_mode=aobmc:vsbmc=1"
    vf = f"{rate},scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},setsar=1"
    lossless = ["-c:v", "libx264", "-preset", "veryfast", "-qp", "0", "-pix_fmt", "yuv420p", "-an"]
    try:
        _run(["-sseof", f"-{seconds:.3f}", "-i", str(src), "-vf", vf, *lossless, str(span)])
        start = max(0, _count_frames(span) - frames)
        _run(["-i", str(span), "-vf", f"select=gte(n\\,{start}),setpts=N/({fps}*TB)", "-frames:v", str(frames),
              *lossless, str(dest)])
    finally:
        span.unlink(missing_ok=True)
    return dest


def overlap_for(bindings: dict) -> int:
    """Frames the new clip repeats from the source, by how the model's extend workflow takes the source.

    A clip-conditioned workflow (``input_video``, LTX) repeats the last ``OVERLAP_FRAMES``. An image-to-video
    workflow (``input_image``, MiniMax H3) starts from the source's last frame, so only that one repeats.
    """
    return OVERLAP_FRAMES if "input_video" in bindings else 1


def last_frame(src: Path, dest: Path, width: int, height: int) -> Path:
    """The very last frame of ``src`` as a PNG, scaled and centre-cropped to ``width`` x ``height``."""
    vf = f"scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},setsar=1"
    # Seek near the end and keep overwriting one image, so what is left is the final decoded frame.
    _run(["-sseof", "-1.0", "-i", str(src), "-vf", vf, "-update", "1", "-an", str(dest)])
    if not dest.exists():  # a clip shorter than the seek: read it all
        _run(["-i", str(src), "-vf", vf, "-update", "1", "-an", str(dest)])
    return dest


def _plane_means(path: Path, before: tuple[str, ...] = (),
                 after: tuple[str, ...] = ()) -> tuple[float, float, float] | None:
    """Mean Y, U and V of the last frame ffmpeg reads from ``path`` (input options ``before``, output ``after``)."""
    r = subprocess.run(
        ["ffmpeg", "-hide_banner", "-v", "error", *before, "-i", str(path), "-vf",
         "signalstats,metadata=print:file=-", "-an", *after, "-f", "null", "-"],
        capture_output=True, text=True, timeout=300,
    )
    vals: dict[str, float] = {}
    for line in r.stdout.splitlines():
        for key in ("YAVG", "UAVG", "VAVG"):
            if f"signalstats.{key}=" in line:
                vals[key] = float(line.rsplit("=", 1)[1])
    return (vals["YAVG"], vals["UAVG"], vals["VAVG"]) if len(vals) == 3 else None


def color_offset(source: Path, extension: Path, overlap_frames: int) -> tuple[float, float, float]:
    """How far the new clip's look drifted: the source's last frame minus the new clip's copy of it.

    Both show the same moment, so a difference is the model shifting brightness or colour (measured: MiniMax H3
    started 2.3 luma levels darker), not motion. Large differences are not corrected: then the picture changed.
    """
    a = _plane_means(source, before=("-sseof", "-0.5"))
    b = _plane_means(extension, after=("-frames:v", str(overlap_frames)))  # its last repeated frame
    if not a or not b:
        return (0.0, 0.0, 0.0)
    d = tuple(x - y for x, y in zip(a, b, strict=True))
    return d if all(abs(x) <= 12 for x in d) else (0.0, 0.0, 0.0)


def join(source: Path, extension: Path, dest: Path, overlap_frames: int = OVERLAP_FRAMES,
         ext_fps: int = EXTEND_FPS) -> dict:
    """``source`` followed by ``extension`` without its first ``overlap_frames`` frames, at the source's
    size and frame rate. A side without sound gets silence, so the joined video keeps its audio."""
    src, ext = ffprobe(source), ffprobe(extension)
    w, h, fps = src["width"], src["height"], src["fps"] or ext_fps
    cut = overlap_frames / ext_fps
    dy, du, dv = color_offset(source, extension, overlap_frames)
    # Match the new clip's brightness and colour to the source, so the join shows no step.
    match = (f",lutyuv=y='clip(val+{dy:.2f},minval,maxval)':u='clip(val+{du:.2f},minval,maxval)'"
             f":v='clip(val+{dv:.2f},minval,maxval)'") if max(abs(dy), abs(du), abs(dv)) >= 0.5 else ""
    inputs = ["-i", str(source), "-i", str(extension)]
    parts = [
        "[0:v]setsar=1,format=yuv420p[v0]",
        f"[1:v]trim=start={cut:.6f},setpts=PTS-STARTPTS,scale={w}:{h}:force_original_aspect_ratio=increase,"
        f"crop={w}:{h},fps={fps},setsar=1,format=yuv420p{match}[v1]",
    ]
    if src["audio_codec"] or ext["audio_codec"]:
        n = 2
        if src["audio_codec"]:
            parts.append("[0:a]aresample=48000,aformat=channel_layouts=stereo[a0]")
        else:
            inputs += ["-f", "lavfi", "-t", f"{src['duration_s']:.3f}", "-i", "anullsrc=r=48000:cl=stereo"]
            parts.append(f"[{n}:a]anull[a0]")
            n += 1
        if ext["audio_codec"]:
            parts.append(f"[1:a]atrim=start={cut:.6f},asetpts=PTS-STARTPTS,aresample=48000,"
                         "aformat=channel_layouts=stereo[a1]")
        else:
            inputs += ["-f", "lavfi", "-t", f"{max(0.0, ext['duration_s'] - cut):.3f}", "-i",
                       "anullsrc=r=48000:cl=stereo"]
            parts.append(f"[{n}:a]anull[a1]")
        parts.append("[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]")
        maps = ["-map", "[v]", "-map", "[a]", "-c:a", "aac", "-b:a", "192k"]
    else:
        parts.append("[v0][v1]concat=n=2:v=1:a=0[v]")
        maps = ["-map", "[v]"]
    venc = ["-c:v", "h264_nvenc", "-preset", "p6", "-cq", "18"] if has_nvenc() else ["-c:v", "libx264", "-crf", "17"]
    _run([*inputs, "-filter_complex", ";".join(parts), *maps, *venc, "-pix_fmt", "yuv420p",
          "-movflags", "+faststart", str(dest)])
    out = ffprobe(dest)
    out["added_s"] = round(out["duration_s"] - src["duration_s"], 3)
    return out
