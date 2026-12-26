import argparse
import subprocess as sp
from pathlib import Path

import cv2
import numpy as np
import torch
from modules.enhancement.upscaler import load_model
from config.paths import REFERENCE

parser = argparse.ArgumentParser()
parser.add_argument("source", type=Path)
parser.add_argument("-o", type=Path, required=True)
args = parser.parse_args()
if not REFERENCE.is_file():
    raise ValueError("请先在数据目录配置 brand/AI.png 母图")
ref = cv2.imread(str(REFERENCE))
if ref is None:
    raise ValueError("母图无法解码")
src, out = args.source, args.o
cap = cv2.VideoCapture(str(src))
device = "mps" if torch.backends.mps.is_available() else "cpu"
model = load_model("cpu").to(device)
if device == "mps":
    model.half()
print(device, flush=True)


def patch(w, h):
    plate = cv2.resize(ref, (w, h), interpolation=cv2.INTER_LANCZOS4)
    y, x = np.mgrid[: int(h * 0.13), :w]
    mask = np.clip((x * 480 / w - 270) / 20, 0, 1) * np.clip(
        (102 - y * 854 / h) / 26, 0, 1
    )
    mask = (mask * mask * (3 - 2 * mask)).astype("float32")[:, :, None]

    def restore(frame):
        roi = frame[: len(mask)]
        roi[:] = np.rint(roi * (1 - mask) + plate[: len(mask)] * mask)
        return frame

    return restore


w, h = [int(cap.get(k)) for k in (3, 4)]
if w != 480 or not 848 <= h <= 860:
    raise ValueError("需要 480P 竖屏原片")
fps = cap.get(cv2.CAP_PROP_FPS)
total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
clean = patch(w, h)
logo = patch(1080, 1920)
template = cv2.resize(ref, (w, h))[74:127, 256:456]


def aligned(frame):
    match = cv2.matchTemplate(frame[64:137, 246:466], template, cv2.TM_CCOEFF_NORMED)
    _, score, _, (x, y) = cv2.minMaxLoc(match)
    return score > 0.72 and max(abs(x - 10), abs(y - 10)) <= 4


enc = sp.Popen(
    [
        "ffmpeg",
        "-v",
        "error",
        "-n",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "bgr24",
        "-s",
        "1080x1920",
        "-r",
        str(fps),
        "-i",
        "-",
        "-protocol_whitelist",
        "file",
        "-f",
        "mov",
        "-i",
        str(src),
        "-map",
        "0:v",
        "-map",
        "1:a?",
        "-c:v",
        "libx264",
        "-crf",
        "15",
        "-preset",
        "fast",
        "-threads",
        "4",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "copy",
        "-movflags",
        "+faststart",
        str(out),
    ],
    stdin=sp.PIPE,
)
try:
    with torch.inference_mode():
        for i in range(total):
            ok, frame = cap.read()
            if not ok:
                raise ValueError("视频解码失败")
            if not aligned(frame):
                raise ValueError(
                    f"第 {i + 1} 帧墙标位置不匹配，请使用茉莉固定机位的原片"
                )
            frame = clean(frame)
            t = (
                torch.from_numpy(frame[:, :, ::-1].copy())
                .permute(2, 0, 1)[None]
                .to(device, dtype=next(model.parameters()).dtype)
                / 255
            )
            sr = (
                model(t)
                .clamp_(0, 1)
                .mul_(255)
                .round_()
                .byte()[0]
                .permute(1, 2, 0)
                .contiguous()
                .cpu()
                .numpy()
            )
            sr = cv2.resize(sr, (1080, 1920), interpolation=cv2.INTER_AREA)
            sr = cv2.cvtColor(sr, cv2.COLOR_RGB2BGR)
            normal = cv2.resize(frame, (1080, 1920), interpolation=cv2.INTER_LANCZOS4)
            result = logo(cv2.addWeighted(sr, 0.76, normal, 0.24, 0))
            enc.stdin.write(result.tobytes())
            if i % 5 == 0 or i + 1 == total:
                print(f"{i + 1}/{total}", flush=True)
finally:
    cap.release()
    enc.stdin.close()
    code = enc.wait()
if code:
    raise RuntimeError("编码失败")
