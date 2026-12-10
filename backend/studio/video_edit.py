"""Prepare an entire source clip for the video-conditioned LTX workflow."""

from __future__ import annotations

import math
import subprocess
from pathlib import Path

from studio.media import ffprobe


def frames_for(duration_s: float) -> int:
    """Round up to the nearest valid LTX frame count so the guide includes the end of the clip."""
    return max(49, min(241, 1 + 8 * math.ceil((duration_s * 24 - 1) / 8)))


def prepare(src: Path, dest: Path, width: int, height: int, frames: int) -> None:
    filt = (f"fps=24,scale={width}:{height}:force_original_aspect_ratio=increase,"
            f"crop={width}:{height},setsar=1,tpad=stop_mode=clone:stop_duration=1,"
            f"trim=end_frame={frames},setpts=N/(24*TB)")
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(src), "-vf", filt,
                    "-an", "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p", str(dest)],
                   check=True, timeout=180)


def retain_audio(generated: Path, source: Path, dest: Path) -> None:
    """Use the source soundtrack instead of the model's synthetic audio."""
    info = ffprobe(source)
    audio = info["audio_codec"] is not None
    streams = ["-map", "1:a:0", "-c:a", "aac", "-af", "apad", "-shortest"] if audio else []
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(generated), "-i", str(source),
                    "-map", "0:v:0", *streams, "-map_metadata", "-1", "-map_chapters", "-1",
                    "-c:v", "copy", "-t", str(info["duration_s"]), "-movflags", "+faststart", str(dest)],
                   check=True, timeout=180)
