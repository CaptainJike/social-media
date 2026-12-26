"""Durable local subtitle drafts. Only a confirmed export encodes the HUD."""

import hashlib
import io
import logging
import math
import re
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from pathlib import Path

import cv2
from flask import Blueprint, abort, jsonify, request, send_file
from modules.editor.subtitle_files import write_files
from modules.editor.moli_hud import HUD
from PIL import Image
from modules.editor.video_common import probe

from storage import drafts as storage
from storage.drafts import load, store

ROOT: Path | None = None
STYLE = {"x": 496, "y": 1651, "size": 100, "color": "#6cfaff"}
api = Blueprint("caption_editor", __name__, url_prefix="/api/drafts")
lock = threading.RLock()
exports = {}
publish_render = None
render_folder = None


def identity(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()[:24]


def folder(key):
    if not re.fullmatch("[0-9a-f]{24}", key):
        abort(404)
    return ROOT / key


def create(key, name, master, cues, config):
    """Keep the clean master privately, independently of /tmp files and exported versions."""
    with lock:
        dest = folder(key)
        if storage.exists(key) and (dest / "clean.mp4").is_file():
            return
        info = probe(master)
        w, h = info["width"], info["height"]
        if min(w, h) < 16 or max(w, h) > 8192:
            raise ValueError("底片尺寸超出范围")
        dest.mkdir(mode=0o700, parents=True, exist_ok=True)
        # Publish the master atomically. If only the video was removed, retain existing edits.
        shutil.copy2(master, dest / "clean.tmp")
        (dest / "clean.tmp").replace(dest / "clean.mp4")
        if storage.exists(key):
            return
        cues = [validate(cue) for cue in cues]
        doc = {
            "id": key,
            "name": Path(name).name,
            "rev": 1,
            "updated": time.time(),
            "duration": info["duration"],
            "style": dict(
                x=round(w * STYLE["x"] / 1080),
                y=round(h * STYLE["y"] / 1920),
                size=config["size"],
                color=config["color"],
            ),
            "cues": cues,
            "original": cues,
        }
        store(doc)


def validate(cue):
    if not isinstance(cue, dict) or not isinstance(cue.get("text"), str):
        raise TypeError("无效的字幕")
    text = cue["text"]
    if len(text) > 24 or "\n" in text:
        raise ValueError("单句最多 24 个字符")
    start, end = cue["start"], cue["end"]
    if not (0 <= start < end and math.isfinite(end)):
        raise ValueError("字幕时间有误")
    if len(cue["keys"]) > 12:
        raise ValueError("每句最多 12 个高亮")
    keys = []
    for item in cue["keys"]:
        a, b = item["lo"], item["hi"]
        if not 0 <= a < b <= len(text) or any(a < k["hi"] and b > k["lo"] for k in keys):
            raise ValueError("高亮范围有误")
        if not start <= item["start"] < end:
            raise ValueError("高亮超出字幕时间")
        keys.append({"lo": a, "hi": b, "start": item["start"], "word": text[a:b]})
    return {
        "start": start,
        "end": end,
        "text": text,
        "keys": sorted(keys, key=lambda k: k["start"]),
    }


def style(data, width=1080, height=1920):
    for k, lo, hi in [("x", 0, width), ("y", 0, height), ("size", 60, 135)]:
        if type(data[k]) is not int or not lo <= data[k] <= hi:
            raise ValueError("字幕位置或大小超出范围")
    if not re.fullmatch("#[0-9a-fA-F]{6}", data["color"]):
        raise ValueError("无效的颜色")
    return {k: data[k] for k in STYLE}


@api.errorhandler(ValueError)
def bad_request(e):
    return jsonify(error=str(e)), 400


@api.errorhandler(KeyError)
@api.errorhandler(TypeError)
def invalid_data(_):
    return jsonify(error="字幕格式有误，请检查高亮和时间"), 400


@api.get("")
def recent():
    return jsonify([row for row in storage.recent() if (folder(row["id"]) / "clean.mp4").is_file()])


@api.get("/<key>")
def project(key):
    doc = load(key)
    info = probe(folder(key) / "clean.mp4")
    return jsonify(**doc, width=info["width"], height=info["height"])


@api.get("/<key>/video")
def clean(key):
    return send_file(folder(key) / "clean.mp4", conditional=True)


@api.put("/<key>")
def save(key):
    data = request.get_json()
    with lock:
        doc = load(key)
        if doc["rev"] != data["rev"]:
            return jsonify(error="另一个窗口已修改此草稿，请刷新后再编辑"), 409
        cues = [validate(c) for c in data["cues"]]
        if len(cues) != len(doc["original"]) or any(
            (c["start"], c["end"]) != (o["start"], o["end"]) for c, o in zip(cues, doc["original"])
        ):
            raise ValueError("字幕时间轴与原片不一致")
        info = probe(folder(key) / "clean.mp4")
        doc.update(
            cues=cues,
            style=style(data["style"], info["width"], info["height"]),
            updated=time.time(),
            rev=doc["rev"] + 1,
        )
        store(doc)
        return jsonify(rev=doc["rev"])


@api.post("/sprite")
def sprite():
    # All highlight states for one line, generated by the same renderer as export.
    data = request.get_json()
    cue = validate(data["cue"])
    hud = HUD([cue], style(data["style"], 8192, 8192))
    hud.layout(0)
    img = Image.new("RGBA", (hud.w, hud.h * (len(cue["keys"]) + 1)))
    for n in range(len(cue["keys"]) + 1):
        img.paste(hud.slide(cue, n), (0, n * hud.h))
    buf = io.BytesIO()
    img.save(buf, "PNG", compress_level=1)
    buf.seek(0)
    response = send_file(buf, mimetype="image/png")
    response.headers["X-HUD-Width"] = str(hud.width)
    return response


def encode(src, target, cues, config, state):
    video = cv2.VideoCapture(str(src))
    width = int(video.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(video.get(cv2.CAP_PROP_FRAME_HEIGHT))
    hud = HUD(cues, config, (width, height))
    fps = video.get(cv2.CAP_PROP_FPS)
    total = int(video.get(cv2.CAP_PROP_FRAME_COUNT))
    if fps <= 0 or total <= 0:
        video.release()
        raise ValueError("无法读取底片")
    cmd = [
        "ffmpeg",
        "-nostdin",
        "-loglevel",
        "error",
        "-n",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "bgr24",
        "-s",
        f"{width}x{height}",
        "-r",
        str(fps),
        "-i",
        "-",
        "-i",
        str(src),
        "-map",
        "0:v",
        "-map",
        "1:a?",
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "15",
        "-threads",
        "5",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "copy",
        "-movflags",
        "+faststart",
        str(target),
    ]
    try:
        with subprocess.Popen(cmd, stdin=subprocess.PIPE) as enc:
            for i in range(total):
                ok, frame = video.read()
                if not ok:
                    raise ValueError("底片解码失败")
                hud.paint(frame, i / fps)
                enc.stdin.write(memoryview(frame))
                state["percent"] = round(98 * (i + 1) / total)
            enc.stdin.close()
            if enc.wait():
                raise ValueError("字幕编码失败")
    finally:
        video.release()
    if probe(target)["nb_frames"] != total:
        raise ValueError("导出帧数不匹配")


def render(doc, state):
    try:
        with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
            tmp = Path(tmp)
            encode(
                folder(doc["id"]) / "clean.mp4",
                tmp / "final.mp4",
                doc["cues"],
                doc["style"],
                state,
            )
            write_files(tmp / "final.json", doc["cues"])
            publish_render(doc, tmp, state)
    except Exception as e:
        logging.getLogger(__name__).exception("Subtitle export failed")
        state.update(status="error", error=str(e))


@api.post("/<key>/export")
def export(key):
    with lock:
        doc = load(key)
        if doc["rev"] != request.get_json()["rev"]:
            return jsonify(error="草稿已更新，请刷新"), 409
        if any(not c["text"].strip() for c in doc["cues"]):
            raise ValueError("请补全空白字幕后导出")
        if any(e["id"] == key and e["status"] == "processing" for e in exports.values()):
            return jsonify(error="此草稿正在导出"), 409
        token = uuid.uuid4().hex
        state = {"id": key, "status": "processing", "percent": 0}
        if publish_render is not None:
            state["episode"] = request.get_json().get("episode") or None
        exports[token] = state
        threading.Thread(target=render, args=(doc, state), daemon=True).start()
    return jsonify(token=token)


@api.get("/export/<token>")
def progress(token):
    if token not in exports:
        abort(404)
    return jsonify(exports[token])


@api.get("/export/<token>/<ext>")
def download(token, ext):
    job = exports.get(token, {})
    if job.get("status") != "done" or ext not in ("mp4", "srt", "csv"):
        abort(404)
    return send_file(
        render_folder / job["version"] / ("preview." + ext),
        as_attachment=True,
        download_name=job["name"] + "." + ext,
    )
