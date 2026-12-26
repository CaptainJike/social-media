"""Local workbench jobs for the H3 clean-plate preset."""

import hashlib
import json
import os
import tempfile
import threading
import time
import uuid
from pathlib import Path

from modules.enhancement import moli_hailuo as h3
from flask import jsonify, request

from modules.enhancement import jobs as engine

lock = threading.Lock()


def repair(job_id, src, folder, key, info, plate):
    job = engine.jobs[job_id]
    out = engine.TMP / (job_id + "_final.mp4")
    try:
        code, lines = engine.run_script(
            job_id, "modules.enhancement.moli_hailuo", src, out, plate=plate
        )
        if job["status"] == "cancelled":
            return
        if code:
            reason = next(
                (line for line in reversed(lines) if line.startswith("修复失败")),
                "修复失败，请检查原片及本地 FFmpeg 环境",
            )
            raise ValueError(reason)
        if job["status"] != "processing":
            return
        with tempfile.TemporaryDirectory(dir=folder, prefix=".pending-") as tmp:
            staging = Path(tmp)
            os.replace(out, staging / "clean.mp4")
            meta = dict(name=job["filename"], created=int(time.time() * 1000), **info)
            (staging / "source.json").write_text(json.dumps(meta, ensure_ascii=False))
            if job["status"] == "processing":
                staging.rename(folder / key)
                job.update(
                    status="done",
                    progress=100,
                    asset="h3-" + key,
                    message="母图对齐修复完成",
                )
    except (OSError, ValueError) as e:
        if job["status"] != "cancelled":
            job.update(
                status="error",
                error=str(e) if isinstance(e, ValueError) else "无法保存修复版，请检查本地磁盘空间",
            )
    finally:
        engine.cleanup_upload(src, job_id)
        out.unlink(missing_ok=True)


def submit(data, settings):
    upload = request.files.get("video")
    saved = engine.saved_input()
    if not saved and (not upload or not upload.filename.lower().endswith(".mp4")):
        return jsonify(error="请选择海螺 MP4 原片"), 400
    folder = data / "hailuo"
    if folder.is_symlink():
        return jsonify(error="请使用工作台本地修复目录"), 400
    folder.mkdir(mode=0o700, exist_ok=True)
    job_id = uuid.uuid4().hex[:8]
    src = saved[0] if saved else engine.TMP / (job_id + "_in.mp4")
    started = False
    try:
        if not saved:
            upload.save(str(src))
        info = h3.inspect_source(src)
        key = engine.drafts.identity(src)
        plate = engine.plate_for(settings)
        if plate:
            key = hashlib.sha256((key + settings["plateAsset"]).encode()).hexdigest()[:24]
        with lock:
            if any(j["status"] == "processing" for j in engine.jobs.values()):
                return jsonify(error="已有底片正在处理，请稍后重试"), 409
            if (folder / key).exists():
                if all((folder / key / f).is_file() for f in ("clean.mp4", "source.json")):
                    return jsonify(asset="h3-" + key, cached=True)
                return jsonify(error="修复记录不完整，请核对本地文件"), 409
            engine.jobs[job_id] = {
                "status": "processing",
                "mode": "hailuo",
                "current_step": "remove",
                "filename": saved[1] if saved else Path(upload.filename).name,
                "started_at": time.time(),
                "frame_cur": 0,
                "frame_total": info["frames"],
                "progress": 0,
                "message": "核对机位并修复右下角",
            }
            threading.Thread(
                target=repair, args=(job_id, src, folder, key, info, plate), daemon=True
            ).start()
            started = True
        return jsonify(id=job_id)
    except ValueError as e:
        return jsonify(error=str(e)), 400
    finally:
        if not started:
            engine.cleanup_upload(src, job_id)
