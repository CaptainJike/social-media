"""Time-driven caption layer for a BGR frame of any supported aspect ratio. Shared between the browser preview and the final encode."""

import bisect
import glob
import os
import json
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

TOP, HEIGHT = 1564, 174
CX = 496
CYAN = (108, 250, 255, 255)


@lru_cache(None)
def font_source():
    explicit = os.environ.get("SOCIAL_MEDIA_FONT")
    candidates = (
        [(explicit, 0)]
        if explicit
        else [
            *(
                (path, 11)
                for path in glob.glob("/System/Library/AssetsV2/*/*/AssetData/PingFang.ttc")
            ),
            ("/System/Library/Fonts/STHeiti Medium.ttc", 0),
            ("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", 2),
            ("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc", 0),
            (str(Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts" / "msyh.ttc"), 0),
        ]
    )
    for path, index in candidates:
        try:
            face = ImageFont.truetype(path, 40, index=index)
            if bytes(face.getmask("创")) != bytes(face.getmask("作")):
                return path, index
        except (OSError, ValueError):
            continue
    raise ValueError("缺少中文字体，请用 SOCIAL_MEDIA_FONT 指定可用的中文字体文件")


@lru_cache(None)
def font(size):
    path, index = font_source()
    return ImageFont.truetype(path, size, index=index)


def plate(width):
    # Tapered translucent glass with open corner strokes. No badge above the text.
    w = width
    h = HEIGHT
    poly = [
        (9, 54),
        (34, 29),
        (w - 48, 29),
        (w - 9, 68),
        (w - 9, 115),
        (w - 36, 142),
        (45, 142),
        (9, 106),
    ]
    y, x = np.mgrid[:h, :w]
    v = np.clip(x / w, 0, 1)
    bg = np.zeros((h, w, 4), np.uint8)
    bg[:, :, 0] = 10 + 16 * v
    bg[:, :, 1] = 17 + 14 * (1 - v)
    bg[:, :, 2] = 53 + 16 * v
    alpha = np.zeros((h, w), np.uint8)
    cv2.fillPoly(alpha, [np.array(poly, np.int32)], 255, lineType=cv2.LINE_AA)
    bg[:, :, 3] = alpha * (0.57 + 0.28 * np.exp(-(((y - 84) / 48) ** 2)))
    glass = Image.fromarray(bg)
    edges = Image.new("RGBA", glass.size)
    d = ImageDraw.Draw(edges)
    d.line(poly + [poly[0]], fill=(148, 224, 255, 145), width=2)
    d.line([(9, 84), (9, 54), (34, 29), (100, 29)], fill=CYAN, width=4)
    d.line([(w - 9, 88), (w - 9, 115), (w - 36, 142), (w - 102, 142)], fill=CYAN, width=4)
    for j in range(3):
        x = 44 + j * 12
        d.polygon(
            [(x, 131), (x + 5, 131), (x + 10, 138), (x + 5, 138)],
            fill=(122, 233, 255, 245 - 58 * j),
        )
        d.polygon(
            [(w - x, 41), (w - x - 5, 41), (w - x - 10, 34), (w - x - 5, 34)],
            fill=(182, 173, 255, 245 - 58 * j),
        )
    return Image.alpha_composite(
        Image.alpha_composite(glass, edges.filter(ImageFilter.GaussianBlur(4))), edges
    )


class HUD:
    def __init__(self, cues, style=None, frame=(1080, 1920)):
        self.frame = frame
        self.style = style or {}
        self.color = tuple(bytes.fromhex(self.style.get("color", "#6cfaff")[1:])) + (255,)
        self.cues = cues
        self.starts = [c["start"] for c in cues]
        self.idx = -1
        self.cache = {}

    @classmethod
    def load(cls, path):
        return cls(json.loads(Path(path).read_text()))

    def layout(self, i):
        self.idx = i
        self.cache.clear()
        text = self.cues[i]["text"]
        size = 68
        while size > 30 and font(size).getlength(text) > 752:
            size -= 1
        self.face = font(size)
        self.width = min(840, max(492, 2 * round((self.face.getlength(text) + 86) / 2)))
        self.panel = plate(self.width)
        width, height = self.frame
        unit = min(width, height) / 1080
        self.scale = min(self.style.get("size", 100) / 100, 1056 / self.width) * unit
        self.w = max(1, int(self.width * self.scale + 0.5))
        self.h = max(1, int(HEIGHT * self.scale + 0.5))
        self.left = max(0, min(width - self.w, self.style.get("x", CX) - self.w // 2))
        self.top = max(
            0, min(height - self.h, self.style.get("y", TOP + HEIGHT // 2) - self.h // 2)
        )

    def slide(self, cue, count):
        if count not in self.cache:
            txt = cue["text"]
            panel = self.panel.copy()
            left = (self.width - self.face.getlength(txt)) / 2
            baseline = 82
            # Draw complete runs to keep the font's Latin spacing intact.
            keys = cue["keys"][:count]
            d = ImageDraw.Draw(panel)
            d.text(
                (left, baseline + 3),
                txt,
                font=self.face,
                fill="#071630",
                stroke_width=3,
                stroke_fill="#071630",
                anchor="lm",
            )
            d.text(
                (left, baseline),
                txt,
                font=self.face,
                fill="#FAFCFF",
                stroke_width=1,
                anchor="lm",
            )
            lit = Image.new("RGBA", panel.size)
            marks = ImageDraw.Draw(lit)
            for k in keys:
                x = left + self.face.getlength(txt[: k["lo"]])
                marks.text(
                    (x, baseline),
                    k["word"],
                    font=self.face,
                    anchor="lm",
                    fill=self.color,
                    stroke_width=1,
                )
            if keys:
                glow = lit.filter(ImageFilter.GaussianBlur(6))
                glow.putalpha(glow.getchannel("A").point(lambda a: a * 0.37))
                panel = Image.alpha_composite(Image.alpha_composite(panel, glow), lit)
            if self.scale != 1:
                panel = panel.resize((self.w, self.h), Image.Resampling.LANCZOS)
            self.cache[count] = panel
        return self.cache[count]

    def layer(self, cue, count):
        if ("blend", count) not in self.cache:
            rgba = np.asarray(self.slide(cue, count))
            opacity = rgba[:, :, 3:4].astype(np.float32) / 255
            self.cache["blend", count] = (rgba[:, :, 2::-1] * opacity, 1 - opacity)
        return self.cache["blend", count]

    def paint(self, frame, t):
        i = bisect.bisect_right(self.starts, t) - 1
        if i < 0 or t >= self.cues[i]["end"]:
            return
        cue = self.cues[i]
        if cue.get("mode") == "intentional_none":
            return
        if self.idx != i:
            self.layout(i)
        count = sum(k["start"] <= t + 0.001 for k in cue["keys"])
        rgb, remain = self.layer(cue, count)
        roi = frame[self.top : self.top + self.h, self.left : self.left + self.w]
        roi[:] = rgb + roi * remain
        # A time rail follows the line. Each diamond corresponds to a spoken keyword.
        span = max(0.01, cue["end"] - cue["start"])

        def point(sec):
            return 94 + round((self.width - 188) * min(1, max(0, (sec - cue["start"]) / span)))

        def at(x):
            return (round(x * self.scale), round(136 * self.scale))

        tip = point(t)
        cv2.line(
            roi,
            at(94),
            at(self.width - 94),
            (138, 104, 88),
            max(1, round(2 * min(self.frame) / 1080)),
            cv2.LINE_AA,
        )
        cv2.line(
            roi,
            at(94),
            at(tip),
            self.color[:3][::-1],
            max(1, round(2 * min(self.frame) / 1080)),
            cv2.LINE_AA,
        )
        for key in cue["keys"]:
            x, y = at(point(key["start"]))
            lit = t >= key["start"]
            r = round((6 if lit else 4) * self.scale)
            diamond = np.array([(x - r, y), (x, y - r), (x + r, y), (x, y + r)], np.int32)
            cv2.fillConvexPoly(
                roi, diamond, (255, 252, 175) if lit else (230, 182, 180), cv2.LINE_AA
            )
