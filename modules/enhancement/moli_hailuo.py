"""MoliCat fixed-camera H3 clean plate. Preserve the original raster, timing and audio."""

import argparse
import json
import subprocess as sp
import sys
from pathlib import Path

import cv2 as cv
import numpy as np
from PIL import Image, ImageFilter
from modules.editor.video_common import verify_playable

from config.paths import REFERENCE

W, H = 768, 1344
RW, RH = 512, 288
RECT = (188, 216, 502, 270)
FORMAT_ERROR = "请使用海螺 H3 原片（768 × 1344、24 fps、固定机位 MP4）"
MATCH_ERROR = "右下角与茉莉母图不匹配或机位变化，已停止修复"
MOV = ["-protocol_whitelist", "file", "-f", "mov", "-enable_drefs", "0"]


def inspect_source(path):
    try:
        result = sp.run(
            [
                "ffprobe",
                "-v",
                "error",
                *MOV,
                "-show_entries",
                "stream=codec_type,width,height,avg_frame_rate,r_frame_rate,nb_frames,duration,pix_fmt",
                "-of",
                "json",
                str(path),
            ],
            capture_output=True,
            timeout=12,
            check=True,
        )
        streams = json.loads(result.stdout)["streams"]
        video = next(s for s in streams if s["codec_type"] == "video")
        frames = int(video["nb_frames"])
        if (
            (video["width"], video["height"]) != (W, H)
            or video["pix_fmt"] != "yuv420p"
            or frames <= 0
            or video["r_frame_rate"] != "24/1"
            or video["avg_frame_rate"] != "24/1"
            or abs(float(video["duration"]) - frames / 24) > 0.002
        ):
            raise ValueError(FORMAT_ERROR)
        return {
            "frames": frames,
            "duration": frames / 24,
            "audio": any(s["codec_type"] == "audio" for s in streams),
        }
    except (ValueError, KeyError, StopIteration, sp.SubprocessError) as exc:
        raise ValueError(FORMAT_ERROR) from exc


def gray(im):
    return cv.cvtColor(im, cv.COLOR_BGR2GRAY)


def sample(video, frames):
    # Bound memory on longer clips. Check both halves of the mark on every frame.
    cap = cv.VideoCapture(str(video), cv.CAP_FFMPEG)
    imgs = []
    step = max(8, (frames + 59) // 60)
    try:
        for i in range(frames):
            ok, f = cap.read()
            if not ok or f.shape[:2] != (H, W):
                raise ValueError(FORMAT_ERROR)
            crop = f[-RH:, -RW:]
            luma = gray(crop)[115:, 60:]
            if i == 0:
                start = luma.copy()
            elif cv.absdiff(luma, start).mean() > 6:
                raise ValueError(MATCH_ERROR)
            mark = luma[111:143, 141:430] > 201
            if not (
                300 < mark[:, :124].sum() < 1500 and 350 < mark[:, 165:].sum() < 1800
            ):
                raise ValueError("未检测到匹配的海螺右下角标识，请使用未处理的原片")
            if i % step == 0:
                imgs.append(crop.copy())
    finally:
        cap.release()
    return np.median(imgs, axis=0).astype("uint8")


def aligned_plate(base, reference):
    plate = cv.resize(reference, (W, H), interpolation=cv.INTER_LANCZOS4)[-RH:, -RW:]
    mask = Image.new("L", (RW, RH))
    mask.paste(255, RECT)
    valid = 255 - np.asarray(mask)
    valid[:109, :] = 0
    valid[:, 0:60] = 0
    warp = np.array([[1.0, 0.0, -3], [0.0, 1.0, 0.0]], np.float32)
    try:
        cc, m = cv.findTransformECC(
            gray(plate),
            gray(base),
            warp,
            cv.MOTION_AFFINE,
            (cv.TERM_CRITERIA_EPS | cv.TERM_CRITERIA_COUNT, 80, 1e-5),
            valid,
            5,
        )
    except cv.error as e:
        raise ValueError(MATCH_ERROR) from e
    corners = np.array(
        [[188, 216, 1], [502, 216, 1], [188, 270, 1], [502, 270, 1]], np.float32
    )
    if not cc > 0.95 or not np.max(np.abs(corners @ m.T - corners[:, :2])) < 16:
        raise ValueError(MATCH_ERROR)
    plate = cv.warpAffine(
        plate, m, (RW, RH), flags=cv.INTER_CUBIC, borderMode=cv.BORDER_REPLICATE
    )
    plate = cv.GaussianBlur(plate, (5, 5), 0.92).astype(np.float32)
    support = valid.astype(np.float32) / 255

    def blur(z):
        return cv.GaussianBlur(z, (0, 0), 13)

    delta = (base.astype(np.float32) - plate).clip(-16, 16)
    plate += (
        blur(delta * support[:, :, None]) / np.maximum(blur(support), 0.02)[:, :, None]
    )
    plate = np.clip(plate, 0, 255).round().astype("uint8")
    a = (
        np.asarray(mask.filter(ImageFilter.GaussianBlur(radius=4.0))).astype(np.float32)
        / 255
    )
    a = a * a * (3 - 2 * a)
    return plate, a, cc


def planes(flat, w, h):
    n = w * h
    return (
        flat[:n].reshape(h, w),
        flat[n : n + n // 4].reshape(h // 2, w // 2),
        flat[n + n // 4 :].reshape(h // 2, w // 2),
    )


def restore(src, out):
    if out.exists():
        raise ValueError("输出已存在，已保留原文件")
    info = inspect_source(src)
    cv.setNumThreads(2)
    total = info["frames"]
    base = sample(src, total)
    ref = cv.imread(str(REFERENCE))
    if ref is None:
        raise ValueError("找不到茉莉母图 AI.png，请核对品牌素材")
    plate, alpha, cc = aligned_plate(base, ref)
    print(f"alignment={cc:.6f}", flush=True)
    patch = planes(cv.cvtColor(plate, cv.COLOR_BGR2YUV_I420).ravel(), RW, RH)
    masks = [alpha] + [
        cv.resize(alpha, (RW // 2, RH // 2), interpolation=cv.INTER_AREA)
    ] * 2
    decode = [
        "ffmpeg",
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        *MOV,
        "-i",
        str(src),
        "-map",
        "0:v:0",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "yuv420p",
        "pipe:1",
    ]
    encode = [
        "ffmpeg",
        "-n",
        "-v",
        "error",
        "-f",
        "rawvideo",
        "-s",
        f"{W}x{H}",
        "-pix_fmt",
        "yuv420p",
        "-r",
        "24",
        "-i",
        "pipe:0",
        *MOV,
        "-i",
        str(src),
        "-map",
        "0:v:0",
        "-map",
        "1:a:0?",
        "-map_metadata",
        "1",
        "-c:v",
        "libx264",
        "-crf",
        "12",
        "-preset",
        "medium",
        "-threads",
        "5",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "copy",
        "-movflags",
        "+faststart",
        str(out),
    ]
    try:
        with (
            sp.Popen(decode, stdout=sp.PIPE) as dec,
            sp.Popen(encode, stdin=sp.PIPE) as enc,
        ):
            for i in range(total):
                data = bytearray(dec.stdout.read(W * H * 3 // 2))
                if len(data) != W * H * 3 // 2:
                    raise ValueError("原片解码提前结束")
                for z, refp, a in zip(
                    planes(np.frombuffer(data, np.uint8), W, H), patch, masks
                ):
                    ph, pw = a.shape
                    roi = z[-ph:, -pw:]
                    roi[:] = np.rint(roi * (1 - a) + refp * a)
                enc.stdin.write(data)
                if i % 10 == 0 or i + 1 == total:
                    print(f"{i + 1}/{total}", flush=True)
            enc.stdin.close()
            if dec.stdout.read(1) or dec.wait() or enc.wait():
                raise ValueError("视频编码失败或帧数异常")
        check = verify_playable(out)
        if inspect_source(out) != info or check["nb_frames"] != total:
            raise ValueError("输出音视频轨或帧数不符")
    except Exception:
        out.unlink(missing_ok=True)
        raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("src", type=Path)
    parser.add_argument("-o", type=Path, required=True)
    args = parser.parse_args()
    try:
        restore(args.src, args.o)
    except ValueError as e:
        print(f"修复失败：{e}", file=sys.stderr)
        sys.exit(1)
