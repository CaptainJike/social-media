#!/usr/bin/env python3
"""
Shared video plumbing for the pipeline: probing, output limits, encoder
selection and playability verification.

Everything here exists to guarantee one thing: whatever we hand back is a
file that actually plays. The pipeline previously multiplied dimensions
blindly, which produced a 4304x7712 @ 120fps H.264 file — past the 4096px
width limit of Apple's hardware H.264 decoder, so macOS fell back to software
decode and the file was effectively unplayable.
"""

import json
import subprocess
from pathlib import Path

# ── Output limits ────────────────────────────────────────────────────────────
# 3840 keeps the long edge inside 4K and, critically, keeps width under the
# 4096px hardware-decode ceiling for H.264 on Apple Silicon. Above that the
# GPU decoder bails and playback falls back to software.
MAX_DIM = 3840
# Delivery platforms (YouTube/IG/TikTok) top out at 60. Beyond that we'd burn
# encode time on frames nothing will ever show.
MAX_FPS = 60
# H.264 in yuv420p requires even dimensions.
_MIN_DIM = 2


def _even(n) -> int:
    n = int(round(n))
    if n % 2:
        n -= 1
    return max(_MIN_DIM, n)


def fit_dims(w: int, h: int, max_dim: int = MAX_DIM) -> tuple[int, int]:
    """Scale (w,h) down so the long edge fits max_dim. Aspect preserved, dims even."""
    factor = min(1.0, max_dim / max(w, h))
    return _even(w * factor), _even(h * factor)


def clamp_fps(fps: float, max_fps: float = MAX_FPS) -> float:
    return min(fps, max_fps)


def effective_multiplier(fps: float, requested: int) -> int:
    """Largest interpolation multiplier <= requested that stays within the fps ceiling.

    Returns 1 when the source is already at/above the ceiling, meaning
    interpolation should be skipped entirely.
    """
    for m in (requested, 2):
        if m <= requested and fps * m <= MAX_FPS:
            return m
    return 1


# ── Probing ──────────────────────────────────────────────────────────────────


def probe(path) -> dict:
    """Return width, height, fps, nb_frames, duration, audio codec (or None)."""
    result = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-f",
            "mov",
            "-enable_drefs",
            "0",
            "-show_streams",
            "-show_format",
            "-of",
            "json",
            str(path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    data = json.loads(result.stdout)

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


# ── Encoding ─────────────────────────────────────────────────────────────────

_vt_cache: bool | None = None


def has_videotoolbox() -> bool:
    """True if Apple's hardware H.264 encoder is usable."""
    global _vt_cache
    if _vt_cache is None:
        try:
            out = subprocess.run(
                ["ffmpeg", "-hide_banner", "-encoders"],
                capture_output=True,
                text=True,
                check=True,
            ).stdout
            _vt_cache = "h264_videotoolbox" in out
        except Exception:
            _vt_cache = False
    return _vt_cache


def video_encode_args() -> list:
    """Codec flags that produce a universally playable H.264 stream.

    Hardware encoding is preferred not because it is dramatically faster at
    these sizes, but because it keeps CPU free so the machine stays usable
    while a long job runs.
    """
    if has_videotoolbox():
        codec = ["-c:v", "h264_videotoolbox", "-q:v", "60"]
    else:
        codec = ["-c:v", "libx264", "-crf", "18", "-preset", "medium"]
    return codec + [
        "-profile:v",
        "high",
        "-pix_fmt",
        "yuv420p",
        # Tag colour so players don't guess and wash the picture out.
        "-color_primaries",
        "bt709",
        "-color_trc",
        "bt709",
        "-colorspace",
        "bt709",
        # Put the moov atom up front so playback can start before the whole
        # file is read — large files otherwise appear to hang on open.
        "-movflags",
        "+faststart",
    ]


def audio_args(src_codec: str | None) -> list:
    """Copy AAC as-is; re-encode anything else so it's guaranteed MP4-legal."""
    if src_codec is None:
        return []
    if src_codec == "aac":
        return ["-c:a", "copy"]
    return ["-c:a", "aac", "-b:a", "192k"]


# ── Verification ─────────────────────────────────────────────────────────────


def verify_playable(path) -> dict:
    """Decode-test the finished file. Raises if it isn't genuinely playable."""
    path = Path(path)
    if not path.exists() or path.stat().st_size == 0:
        raise RuntimeError(f"Output missing or empty: {path}")

    info = probe(path)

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
