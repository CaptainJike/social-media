#!/usr/bin/env python3
"""Shared local container, codec and playback checks, including legacy editing entry points."""

import json
import subprocess
from functools import cache
from pathlib import Path

# Keep H.264 inside the Apple hardware decoder limit and yuv420p dimensions even.
MAX_DIM, MAX_FPS = 3840, 60
MOV = ["-protocol_whitelist", "file", "-f", "mov", "-enable_drefs", "0"]


def _even(n):
    return max(2, round(n) // 2 * 2)


def fit_dims(w: int, h: int, max_dim: int = MAX_DIM) -> tuple[int, int]:
    """Scale (w,h) down so the long edge fits max_dim. Aspect preserved, dims even."""
    factor = min(1.0, max_dim / max(w, h))
    return _even(w * factor), _even(h * factor)


def clamp_fps(fps: float, max_fps: float = MAX_FPS) -> float:
    return min(fps, max_fps)


def effective_multiplier(fps: float, requested: int) -> int:
    """Return 1 to skip interpolation at or above the frame-rate limit."""
    for m in (requested, 2):
        if m <= requested and fps * m <= MAX_FPS:
            return m
    return 1


def container(path, timeout=None):
    fields = ("stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,"
              "duration,nb_frames,pix_fmt:format=duration")
    return json.loads(subprocess.check_output(
        ["ffprobe", "-v", "error", *MOV, "-show_entries", fields, "-of", "json", str(path)],
        stderr=subprocess.PIPE, timeout=timeout,
    ))


def probe(path, data=None) -> dict:
    if data is None:
        data = container(path)
    video = next((s for s in data["streams"] if s["codec_type"] == "video"), None)
    if video is None:
        raise RuntimeError(f"No video stream in {path}")
    audio = next((s for s in data["streams"] if s["codec_type"] == "audio"), None)

    num, den = video["r_frame_rate"].split("/")
    fps = float(num) / float(den) if float(den) else 0.0

    duration = float(data.get("format", {}).get("duration") or 0) or None
    nb = video.get("nb_frames")
    nb_frames = (
        int(nb)
        if nb and nb.isdigit()
        else (int(duration * fps) if duration and fps else 0)
    )

    return {
        "width": int(video["width"]),
        "height": int(video["height"]),
        "fps": fps,
        "nb_frames": nb_frames,
        "duration": duration,
        "audio_codec": audio["codec_name"] if audio else None,
    }


def h264(target, *, crf=15, preset="fast", threads=None, audio="copy"):
    return [
        "-c:v", "libx264", "-preset", preset, "-crf", str(crf),
        *(["-threads", str(threads)] if threads else []),
        "-pix_fmt", "yuv420p", "-c:a", audio, "-movflags", "+faststart", str(target),
    ]


def raw_encoder(source, target, width, height, rate, *, threads=5, plate=False):
    """Encode painted frames, mapping audio from the original local movie."""
    return [
        "ffmpeg", "-nostdin", "-v", "error", "-n",
        "-f", "rawvideo", "-pix_fmt", "yuv420p" if plate else "bgr24",
        "-s", f"{width}x{height}", "-r", str(rate), "-i", "pipe:0",
        *MOV, "-i", str(source),
        "-map", "0:v:0", "-map", "1:a:0?" if plate else "1:a?",
        *(["-map_metadata", "1"] if plate else []),
        *h264(target, threads=threads, crf=12 if plate else 15, preset="medium" if plate else "fast"),
    ]


@cache
def has_videotoolbox() -> bool:
    try:
        encoders = subprocess.check_output(
            ["ffmpeg", "-hide_banner", "-encoders"], stderr=subprocess.PIPE
        )
        return b"h264_videotoolbox" in encoders
    except (OSError, subprocess.SubprocessError):
        return False


def video_encode_args() -> list:
    codec = (["-c:v", "h264_videotoolbox", "-q:v", "60"] if has_videotoolbox()
             else ["-c:v", "libx264", "-crf", "18", "-preset", "medium"])
    return codec + [
        "-profile:v", "high", "-pix_fmt", "yuv420p", "-color_primaries", "bt709",
        "-color_trc", "bt709", "-colorspace", "bt709", "-movflags", "+faststart",
    ]


def audio_args(src_codec: str | None) -> list:
    """Copy AAC as-is; re-encode anything else so it's guaranteed MP4-legal."""
    if src_codec is None:
        return []
    if src_codec == "aac":
        return ["-c:a", "copy"]
    return ["-c:a", "aac", "-b:a", "192k"]


def verify_playable(path, data=None) -> dict:
    """Decode-test the finished file. Raises if it isn't genuinely playable."""
    path = Path(path)
    if not path.exists() or path.stat().st_size == 0:
        raise RuntimeError(f"Output missing or empty: {path}")

    info = probe(path, data)

    if info["width"] > 4096:
        raise RuntimeError(
            f"Output is {info['width']}x{info['height']} — wider than the 4096px "
            f"hardware H.264 decode limit; it would not play smoothly."
        )

    # Actually decode a slice rather than trusting the container metadata.
    proc = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-t", "3", "-f", "null", "-"],
        capture_output=True,
        text=True,
    )
    if proc.returncode != 0 or proc.stderr.strip():
        raise RuntimeError(f"Output failed decode test: {proc.stderr.strip()[:300]}")

    return info


def free_bytes(path="/tmp") -> int:
    import shutil

    return shutil.disk_usage(path).free
