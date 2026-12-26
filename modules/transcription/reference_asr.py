"""General-purpose offline speech transcription. Never apply presenter-specific word replacements."""

import json
import os
import subprocess
import sys
from modules.transcription.model import local_model


def offline(event, args):
    if event in ("socket.connect", "socket.getaddrinfo", "socket.sendto"):
        raise PermissionError("Local speech recognition is offline")


sys.addaudithook(offline)

MAX_SECONDS = 1800
RATE = 16000


def transcribe(path, options=None):
    try:
        import numpy as np
        from faster_whisper import WhisperModel
        from opencc import OpenCC
    except ImportError:
        return {"error": "MODEL"}
    settings = options or {}
    lang = settings.get("language", "zh")
    prompt = ("你好，这是简体中文。请保留标点符号。" if lang == "zh" else "") + " ".join(
        settings.get("vocabulary", [])
    )
    # Local containers only, no playlists or network protocols. Keep silence in the timebase.
    proc = subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-v",
            "error",
            "-xerror",
            "-protocol_whitelist",
            "file",
            "-format_whitelist",
            "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,wav,mp3,flac,ogg,aac",
            "-i",
            path,
            "-map",
            "0:a:0",
            "-t",
            str(MAX_SECONDS + 1),
            "-ac",
            "1",
            "-ar",
            str(RATE),
            "-f",
            "s16le",
            "-",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        check=False,
        timeout=90,
    )
    if proc.returncode or not proc.stdout:
        return {"error": "NO_AUDIO"}
    duration = len(proc.stdout) / (2 * RATE)
    if duration > MAX_SECONDS:
        return {"error": "TOO_LONG"}
    audio = np.frombuffer(proc.stdout, dtype="<i2").astype(np.float32) / 32768
    del proc
    if np.max(np.abs(audio)) < 0.0001:
        return {"error": "NO_SPEECH"}

    try:
        model = WhisperModel(
            local_model(),
            device="cpu",
            compute_type="int8",
            cpu_threads=min(6, os.cpu_count() or 2),
            local_files_only=True,
        )
    except (OSError, ValueError, RuntimeError):
        return {"error": "MODEL"}
    segments, info = model.transcribe(
        audio,
        language=None if lang == "auto" else lang,
        beam_size=5,
        word_timestamps=True,
        condition_on_previous_text=False,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 500},
        initial_prompt=prompt or None,
    )
    converter = OpenCC("t2s")
    cues = []
    for s in segments:
        text = converter.convert(s.text.strip()) if info.language == "zh" else s.text.strip()
        start = round(max(cues[-1]["end"] if cues else 0, s.start), 3)
        end = round(min(duration, s.end), 3)
        if text and end > start:
            cues.append({"start": start, "end": end, "text": text})
    if not cues:
        return {"error": "NO_SPEECH"}
    return {
        "engine": "faster-whisper small · int8",
        "language": info.language,
        "duration": round(duration, 3),
        "segments": cues,
    }


if __name__ == "__main__":
    print(
        json.dumps(
            transcribe(sys.argv[1], json.loads(sys.argv[2]) if len(sys.argv) > 2 else None),
            ensure_ascii=False,
            allow_nan=False,
        )
    )
