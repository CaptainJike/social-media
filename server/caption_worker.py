"""Account-local video processor, launched on demand by the local workbench."""

import json
import os
import secrets
import shutil
import signal
import sys
import threading
import time
import uuid
from pathlib import Path

from flask import jsonify, request, g
from werkzeug.serving import make_server

from modules.enhancement import jobs as engine
from server import hailuo_jobs
from storage import drafts as storage

socket, data, drafts = map(Path, sys.argv[1:])
storage.DB = data / "studio.sqlite"
engine.drafts.ROOT = drafts
engine.TMP = data / "caption-jobs"
engine.TMP.mkdir(mode=0o700, parents=True, exist_ok=True)
app = engine.app


def episode_id(value):
    if not value:
        return None
    if not storage.episode_exists(value):
        raise ValueError("制作项目已变动，请刷新工作台")
    return value


def publish(doc, temp, state):
    # Only complete versions become visible to loadLibrary. Keep the clean draft separate.
    key = str(uuid.uuid4())
    dest = data / "renders" / key
    staging = dest.with_name("." + key)
    staging.mkdir(parents=True, mode=0o700)
    try:
        for ext in ("mp4", "srt", "csv", "json"):
            shutil.move(temp / ("final." + ext), staging / ("preview." + ext))
        meta = {
            "type": "captions",
            "created": int(time.time() * 1000),
            "episode": state["episode"],
            "draft": doc["id"],
            "name": Path(doc["name"]).stem,
            "revision": doc["rev"],
            "style": doc["style"],
        }
        (staging / "render.json").write_text(json.dumps(meta, ensure_ascii=False))
        staging.rename(dest)
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    print("published " + key, flush=True)
    state.update(version=key, name=meta["name"] + "_HUD", percent=100, status="done")


engine.drafts.publish_render = publish
engine.drafts.render_folder = data / "renders"


@app.before_request
def check_request():
    if not secrets.compare_digest(request.headers.get("X-Studio-Nonce", ""), nonce):
        return jsonify(error="仅允许工作台访问"), 403
    if request.path == "/api/process":
        settings = engine.settings()
        mode = request.form.get("preset")
        if mode == "moli-hailuo" and settings["repair"]:
            return hailuo_jobs.submit(data, settings)
        if (
            mode not in ("standard", "moli")
            or (mode == "moli" and not settings["enhancement"])
            or request.form.get("captions", "hud") != "hud"
        ):
            return jsonify(error="请使用当前账号的处理预设"), 400
        g.settings = settings
        if any(job["status"] == "processing" for job in engine.jobs.values()):
            return jsonify(error="已有底片正在处理，请稍后重试"), 409
    if request.path.endswith("/export"):
        try:
            episode_id(request.get_json().get("episode"))
        except ValueError as exc:
            return jsonify(error=str(exc)), 400


def watch_parent():
    # The Node process closes the pipe on shutdown, including unexpected exits.
    sys.stdin.buffer.read()
    for proc in list(engine._procs.values()):
        if proc.poll() is None:
            proc.terminate()
    httpd.shutdown()


# Let the parent close stdin on Ctrl+C. Exiting while the pipe reader owns
# Python's input buffer can otherwise abort the interpreter during shutdown.
signal.signal(signal.SIGINT, signal.SIG_IGN)
nonce = os.environ.pop("STUDIO_NONCE")
network = str(socket) == "loopback"
httpd = make_server("127.0.0.1" if network else "unix://" + str(socket), 0, app, threaded=True)
threading.Thread(target=watch_parent, daemon=True).start()
print(httpd.server_port if network else 0, flush=True)
httpd.serve_forever()
