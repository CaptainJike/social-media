"""One private worker process per account. No shared job or media directories."""

import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import time
import uuid
from collections import deque
from pathlib import Path

from flask import Flask, g, abort, jsonify, request, send_file
from modules.editor import drafts
from modules.editor.video_common import probe
from storage import drafts as store

TMP: Path | None = None
app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 4 * 1024**3
app.register_blueprint(drafts.api)
jobs = {}
_procs = {}
lock = threading.RLock()
preset = json.loads(os.environ["STUDIO_DEFAULTS"])
legacy = preset["enhancement"]
FORMATS = {"vertical": (1080, 1920), "horizontal": (1920, 1080), "square": (1080, 1080)}


def settings():
    with store.connection() as db:
        row = db.execute("SELECT settings FROM preferences").fetchone()
    return preset | json.loads(row[0])


def plate_for(config):
    if not config.get("plateAsset"):
        return None
    with store.connection() as db:
        row = db.execute(
            "SELECT path FROM assets WHERE id=? AND type='image'", (config["plateAsset"],)
        ).fetchone()
    if row:
        root = store.DB.parent.resolve()
        plate = root / row[0]
        if (
            plate.resolve() == plate
            and plate.is_file()
            and plate.is_relative_to(root)
            and plate.suffix.lower() == ".png"
        ):
            return plate
    raise ValueError("当前账号参考母图不可用，请重新选择")


def saved_input():
    # This internal header is rebuilt by the account server from its own media registry.
    header = request.headers.get("X-Studio-Input")
    if not header:
        return None
    ref = json.loads(base64.b64decode(header))
    path = Path(ref["file"])
    if (
        not path.is_file()
        or path.suffix.lower() != ".mp4"
        or path.resolve() != path
        or not path.is_relative_to(store.DB.parent.resolve())
        or path.stat().st_size > 4 * 1024**3
    ):
        abort(400)
    return path, Path(ref["name"]).name


def cleanup_upload(path, key):
    # Never unlink an original selected from the library.
    if path == TMP / (key + "_in.mp4"):
        path.unlink(missing_ok=True)


def draft_key(path, config, enhanced):
    digest = drafts.identity(path)
    profile = [
        enhanced,
        config["ratio"],
        config["language"],
        config["vocabulary"],
        config["studioWords"],
        config["size"],
        config["color"],
    ]
    if not config.get("plateAsset") and profile == [
        legacy,
        "vertical",
        "zh",
        [],
        legacy,
        100,
        "#6cfaff",
    ]:
        return digest
    if enhanced and config.get("plateAsset"):
        profile.append(config["plateAsset"])
    return hashlib.sha256((digest + json.dumps(profile)).encode()).hexdigest()[:24]


def fit_filter(ratio):
    if ratio == "source":
        return "pad=ceil(iw/2)*2:ceil(ih/2)*2,setsar=1"
    w, h = FORMATS[ratio]
    return (
        f"scale={w}:{h}:force_original_aspect_ratio=decrease,"
        f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1"
    )


def execute(key, command, words=None, plate=None):
    job = jobs[key]
    with lock:
        if job["status"] == "cancelled":
            return 1, []
        env = os.environ.copy()
        if words:
            env["STUDIO_WORDS"] = " ".join(words)
        if plate:
            env["STUDIO_PLATE"] = str(plate)
        proc = subprocess.Popen(
            command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env=env
        )
        _procs[key] = proc
    lines = deque(maxlen=12)
    try:
        for line in proc.stdout:
            lines.append(line.strip())
            match = re.match(r"^(\d+)/(\d+)", line)
            if match and int(match[2]):
                job.update(
                    frame_cur=int(match[1]),
                    frame_total=int(match[2]),
                    progress=int(int(match[1]) * 100 / int(match[2])),
                )
        return proc.wait(), list(lines)
    finally:
        _procs.pop(key, None)


def run_script(key, module, source, out, words=None, plate=None):
    return execute(
        key, [sys.executable, "-u", "-m", module, str(source), "-o", str(out)], words, plate
    )


def general_cues(key, source, duration, audio, config):
    if audio:
        code, lines = execute(
            key,
            [
                sys.executable,
                "-B",
                "-m",
                "modules.transcription.reference_asr",
                str(source),
                json.dumps({k: config[k] for k in ("vocabulary", "language")}),
            ],
        )
        if code or not lines:
            raise ValueError("离线语音识别启动失败，请检查本地环境")
        result = json.loads(lines[-1])
        if result.get("error") not in (None, "MODEL", "NO_SPEECH"):
            raise ValueError("识别失败，请检查音频与时长")
        items = []
        for seg in result.get("segments", []):
            text = seg["text"]
            for i in range(0, len(text), 24):
                scale = (seg["end"] - seg["start"]) / len(text)
                items.append(
                    dict(
                        text=text[i : i + 24],
                        start=seg["start"] + scale * i,
                        end=seg["start"] + scale * min(i + 24, len(text)),
                        keys=[],
                    )
                )
        if items:
            return items
    # A usable manual track for silent media and fresh installs without a model.
    jobs[key]["caption_note"] = "未识别到语音或未安装模型，可手动填入字幕"
    return [dict(start=0, end=duration, text="", keys=[])]


def prepare(key, source, info, branded, config):
    job = jobs[key]
    final = TMP / (key + "_final.mp4")
    cues = TMP / (key + ".json")
    try:
        timeline = []
        if config["studioWords"] and config["language"] == "zh" and info["audio_codec"]:
            code, lines = run_script(
                key, "modules.transcription.moli_asr", source, cues, config["vocabulary"]
            )
            if not code:
                timeline = json.loads(cues.read_text())
            elif branded:
                raise ValueError(
                    "校词转写需本地语音依赖和 Whisper small 模型，可关闭专用校词改用手动字幕"
                )
            elif job["status"] != "cancelled":
                timeline = general_cues(key, source, info["duration"], info["audio_codec"], config)
                job["caption_note"] = "专用校词不可用，已切换通用字幕，请手动复核"
        elif not branded or info["audio_codec"]:
            timeline = general_cues(key, source, info["duration"], info["audio_codec"], config)
        if branded:
            if job["status"] == "cancelled":
                return
            job.update(message="保护墙标并增强至 1080P")
            code, lines = run_script(
                key, "modules.enhancement.moli_clean", source, final, plate=plate_for(config)
            )
        else:
            job.update(message="正在准备本地底片")
            code, lines = execute(
                key,
                [
                    "ffmpeg",
                    "-nostdin",
                    "-v",
                    "error",
                    "-n",
                    "-protocol_whitelist",
                    "file",
                    "-f",
                    "mov",
                    "-enable_drefs",
                    "0",
                    "-i",
                    str(source),
                    "-map",
                    "0:v:0",
                    "-map",
                    "0:a:0?",
                    "-vf",
                    fit_filter(config["ratio"]),
                    "-c:v",
                    "libx264",
                    "-crf",
                    "16",
                    "-preset",
                    "fast",
                    "-pix_fmt",
                    "yuv420p",
                    "-c:a",
                    "aac",
                    "-movflags",
                    "+faststart",
                    str(final),
                ],
            )
        if job["status"] == "cancelled":
            return
        if code:
            detail = next(
                (x.partition("ValueError: ")[2] for x in reversed(lines) if "ValueError: " in x),
                "",
            )
            raise ValueError(detail or "处理失败，请核对本机模型及视频格式")
        with lock:
            if job["status"] == "cancelled":
                return
            if timeline:
                drafts.create(job["source_key"], job["filename"], final, timeline, config)
                job.update(draft=job["source_key"])
                final.unlink(missing_ok=True)
            else:
                job["caption_note"] = "原片无音轨或未识别到口播，已输出无字幕视频"
            job.update(status="done", progress=100)
    except Exception as e:
        if job["status"] != "cancelled":
            job.update(
                status="error",
                error=str(e) if isinstance(e, ValueError) else "请检查本地视频、模型与可用空间",
            )
    finally:
        cleanup_upload(source, key)
        for suffix in (".json", ".csv", ".srt"):
            cues.with_suffix(suffix).unlink(missing_ok=True)
        if job["status"] != "done":
            final.unlink(missing_ok=True)


@app.post("/api/process")
def process():
    video = request.files.get("video")
    saved = saved_input()
    if not saved and (not video or not video.filename.lower().endswith(".mp4")):
        return jsonify(error="请选择 MP4 原片"), 400
    key = uuid.uuid4().hex[:8]
    source = saved[0] if saved else TMP / (key + "_in.mp4")
    started = False
    try:
        if not saved:
            video.save(source)
        branded = request.form.get("preset") == "moli"
        config = g.settings.copy()
        config["ratio"] = "vertical" if branded else request.form.get("ratio", config["ratio"])
        config["language"] = request.form.get("language", config["language"])
        if config["ratio"] not in (*FORMATS, "source") or config["language"] not in (
            "zh",
            "auto",
            "en",
            "ja",
            "ko",
            "es",
            "fr",
            "de",
        ):
            raise ValueError("请选择支持的画幅和语言")
        info = probe(source)
        if not info["duration"] or not 0 < info["fps"] <= 60:
            raise ValueError("无法读取视频时长或帧率超过 60 fps")
        if branded and (info["width"] != 480 or not 848 <= info["height"] <= 860):
            raise ValueError("需要 480P 竖屏原片")
        if not branded and info["duration"] > 1800:
            raise ValueError("视频超过 30 分钟")
        if config["ratio"] == "source" and (
            max(info["width"], info["height"]) > 8192
            or info["width"] * info["height"] > 16777216
            or min(info["width"], info["height"]) < 16
        ):
            raise ValueError("原片尺寸超出范围，请选用标准画幅")
        digest = draft_key(source, config, branded)
        if store.exists(digest) and (drafts.folder(digest) / "clean.mp4").is_file():
            return jsonify(draft=digest)
        with lock:
            if any(j["status"] == "processing" for j in jobs.values()):
                return jsonify(error="同一账号已有任务，请稍后重试"), 409
            jobs[key] = dict(
                status="processing",
                filename=saved[1] if saved else Path(video.filename).name,
                source_key=digest,
                started_at=time.time(),
                message="正在准备本地字幕",
                progress=0,
            )
            threading.Thread(
                target=prepare, args=(key, source, info, branded, config), daemon=True
            ).start()
            started = True
        return jsonify(id=key)
    except (ValueError, subprocess.SubprocessError, OSError) as e:
        return jsonify(
            error=str(e) if isinstance(e, ValueError) else "无法读取视频，请核对文件和 FFmpeg"
        ), 400
    finally:
        if not started:
            cleanup_upload(source, key)


@app.get("/api/jobs")
def all_jobs():
    return jsonify([dict(id=k, **v) for k, v in list(jobs.items())])


@app.get("/api/status/<key>")
def status(key):
    if key not in jobs:
        abort(404)
    return jsonify(jobs[key])


@app.get("/api/video/<key>")
def video(key):
    file = TMP / (key + "_final.mp4")
    if jobs.get(key, {}).get("status") != "done" or not file.is_file():
        abort(404)
    return send_file(file, mimetype="video/mp4")


@app.post("/api/cancel/<key>")
def cancel(key):
    with lock:
        if jobs.get(key, {}).get("status") != "processing":
            return jsonify(error="任务已结束"), 409
        jobs[key]["status"] = "cancelled"
        proc = _procs.get(key)
        if proc and proc.poll() is None:
            proc.terminate()
    return "", 204
