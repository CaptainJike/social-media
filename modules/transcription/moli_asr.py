"""Offline Mandarin word alignment and short, single-line caption cues."""

import argparse
from modules.transcription.model import local_model
import logging
import re
import subprocess
from pathlib import Path

import jieba
import jieba.posseg as pos
import numpy as np
from modules.editor.moli_files import write_files
from opencc import OpenCC

jieba.setLogLevel(logging.WARNING)
CONVERT = OpenCC("t2s")
VOCAB = [
    "MoliCat",
    "Moli",
    "AI热点",
    "大模型",
    "人工智能",
    "数字人主播",
    "数字人",
    "办公搭子",
    "自媒体工作台",
    "工作台",
    "程序员",
    "老板",
    "写稿",
    "做分镜",
    "剪视频",
    "选题",
    "审片",
    "省事",
    "开源项目",
    "实测新工具",
    "开源权重",
    "推理模型",
    "本地部署",
    "免费",
    "付费",
    "限免",
    "价格",
    "成本",
    "调用量",
    "上下文",
    "多模态",
    "智能体",
    "生成视频",
    "图生视频",
    "文生视频",
    "提示词",
    "代码生成",
    "关键词",
    "分辨率",
    "搭建过程",
    "为你工作",
]
for word in VOCAB:
    jieba.add_word(word, 100000, "nz")
STOP = {
    "自己",
    "他们",
    "我们",
    "这个",
    "那个",
    "什么",
    "如果",
    "可以",
    "需要",
    "还是",
    "因为",
    "所以",
    "今天",
    "现在",
    "真的",
    "就是",
    "怎么",
    "以后",
    "一个",
    "一下",
    "大家",
    "大家好",
    "这里",
    "还有",
}
PUNCT = "，。！？、；：…"
END = "。！？；"
PROMPT = "简体中文，Moli，MoliCat，AI，数字人主播，分镜、剪视频、审片，开源项目。"


def normalize(words):
    # Keep each character's acoustic onset, even when a BPE token spans words.
    chars = []
    for w in words:
        raw = CONVERT.convert(w.word).translate(str.maketrans("!?;:", "！？；："))
        raw = raw.replace("�", "")
        if (
            chars
            and raw.startswith(" ")
            and chars[-1][0].isascii()
            and raw.lstrip()[:1].isascii()
        ):
            chars.append((" ", w.start, w.start))
        raw = raw.strip()
        if not raw:
            continue
        n = max(1, len(raw.rstrip(PUNCT + ".,")))
        dt = (w.end - w.start) / n
        for k, ch in enumerate(raw):
            if ch in "，," and chars and chars[-1][0] == "嗯":
                ch = "…"
            chars.append((ch, w.start + min(n, k) * dt, w.start + min(n, k + 1) * dt))
    # Decimal points and version strings can cross speech-token boundaries.
    for i, (ch, a, b) in enumerate(chars):
        if ch not in ".,":
            continue
        before = chars[i - 1][0] if i else ""
        after = chars[i + 1][0] if i + 1 < len(chars) else ""
        if before.isdigit() and after.isdigit():
            continue
        if ch == "." and all(x.isascii() and x.isalnum() for x in (before, after)):
            continue
        chars[i] = ("，" if ch == "," else "。", a, b)
    # A pause before 的 is often transcribed as a comma.
    return [
        (ch, a, b)
        for i, (ch, a, b) in enumerate(chars)
        if not (ch == "，" and i + 1 < len(chars) and chars[i + 1][0] == "的")
    ]


def units(s):
    return sum(0.58 if c.isascii() else 1 for c in s)


def needs_space(a, b):
    return a.isalnum() and b.isalnum() and a.isascii() != b.isascii()


def phrases(chars):
    """Prefer punctuation and breath pauses. Keep short list items together."""
    start = 0
    while start < len(chars):
        if chars[start][0] in PUNCT + " ":
            start += 1
            continue
        choices = []
        limit = start
        display_length = 0
        while limit < len(chars):
            ch, a, _b = chars[limit]
            if limit > start and a - chars[limit - 1][2] > 0.78:
                break
            display_length += 1 + int(
                limit > start and needs_space(chars[limit - 1][0], ch)
            )
            if display_length > 24:
                break
            if (
                ch not in PUNCT
                and units("".join(c[0] for c in chars[start : limit + 1])) > 13
            ):
                break
            limit += 1
            if ch in END:
                break
        text = "".join(c[0] for c in chars[start:limit])
        if (
            limit < len(chars)
            and text[-1] not in END
            and chars[limit][1] - chars[limit - 1][2] <= 0.78
        ):
            for _, _, e in jieba.tokenize(text):
                left = text[:e]
                right = text[e : e + 1] or chars[limit][0]
                if right in PUNCT:
                    continue
                if (
                    left[-1].isascii()
                    and left[-1].isalnum()
                    and right.isascii()
                    and right.isalnum()
                ):
                    continue
                if left[-1] in ".," and right.isdigit():
                    continue
                if left[-1].isdigit() and right in ".,%％倍元万亿秒":
                    continue
                if units(left) < 3.2:
                    continue
                gap = chars[start + e][1] - chars[start + e - 1][2]
                score = (
                    6 * (left[-1] in "，；：")
                    + 4 * (left[-1] == "、")
                    + min(2, gap * 6)
                )
                score -= abs(units(left) - 9) * 0.28 + 2 * (left[-1] in "和把让的给与")
                choices.append((score, start + e))
            if choices:
                limit = max(choices)[1]
        # Separate consecutive full clauses, even when both fit the width.
        for i in range(start + 1, limit):
            if (
                chars[i][0] == "，"
                and i - start >= 5
                and limit - i >= 5
                and chars[i][2] - chars[start][1] > 0.95
                and chars[limit - 1][2] - chars[i][2] > 0.9
            ):
                limit = i + 1
                break
        part = chars[start:limit]
        while part and part[-1][0] in "，。、；： ":
            part.pop()
        if part:
            yield part
        start = limit


def keywords(raw):
    candidates = []

    def offer(i, j, score):
        j = min(j, len(raw))
        if i < j and raw[i:j] not in STOP:
            candidates.append((score, i, j))

    for term in VOCAB:
        for m in re.finditer(re.escape(term), raw):
            if (
                term.isascii()
                and m.end() < len(raw)
                and raw[m.end()].isascii()
                and raw[m.end()].isalnum()
            ):
                continue
            offer(*m.span(), 10 + len(term))
    for m in re.finditer(
        r"[0-9]+(?:[.,]\d+)*(?:[%％万亿倍元秒分天折]|[KkMmBb])?|[a-zA-Z][a-zA-Z0-9.+_-]*",
        raw,
    ):
        offer(*m.span(), 11 if m[0][0].isdigit() else 8)
    i = 0
    for token, flag in pos.cut(raw):
        if len(token) >= 2 and flag.startswith(("n", "v", "a")):
            offer(
                i,
                i + len(token),
                (4 if flag.startswith("n") else 1) + len(token) * 0.35,
            )
        i += len(token)
    selected = []
    for score, i, j in sorted(candidates, key=lambda x: -x[0]):
        if any(i < e and j > s for s, e in selected):
            continue
        if selected and score < 5:
            continue
        selected.append((i, j))
        if len(selected) >= 4:
            break
    return sorted(selected)


def make_cues(words, duration):
    cues = []
    for part in phrases(normalize(words)):
        raw = "".join(c[0] for c in part)
        # Separate Han text and product names without losing the timing offsets.
        offsets = []
        text = ""
        for i, c in enumerate(raw):
            if i and needs_space(raw[i - 1], c):
                text += " "
            offsets.append(len(text))
            text += c
        offsets.append(len(text))
        a = max(0, part[0][1] - 0.065)
        b = min(duration, part[-1][2] + 0.28)
        if not text.strip() or b <= a:
            continue
        keys = []
        for i, j in keywords(raw):
            p = offsets[i]
            q = len(text[: offsets[j]].rstrip())
            keys.append(
                {"start": round(part[i][1], 3), "lo": p, "hi": q, "word": text[p:q]}
            )
        if cues:
            prev = cues[-1]
            if a - prev["end"] < 0.34:
                prev["end"] = round(a, 3)
            if prev["end"] <= prev["start"]:
                cues.pop()
        cues.append(
            {"start": round(a, 3), "end": round(b, 3), "text": text, "keys": keys}
        )
    # Trimming adjacent phrases can otherwise leave the last word past its cue.
    cues = [c for c in cues if c["end"] > c["start"]]
    for cue in cues:
        for key in cue["keys"]:
            key["start"] = max(
                cue["start"], min(round(cue["end"] - 0.001, 3), key["start"])
            )
    return cues


def transcribe(source):
    from faster_whisper import WhisperModel

    pcm = subprocess.check_output(
        [
            "ffmpeg",
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-f",
            "mov",
            "-enable_drefs",
            "0",
            "-i",
            str(source),
            "-map",
            "0:a:0",
            "-f",
            "f32le",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-",
        ]
    )
    audio = np.frombuffer(pcm, np.float32).copy()
    if not audio.size or np.max(np.abs(audio)) < 0.0001:
        return []
    model = WhisperModel(
        local_model(), device="cpu", compute_type="int8", local_files_only=True
    )
    segments, _ = model.transcribe(
        audio,
        language="zh",
        word_timestamps=True,
        initial_prompt=PROMPT,
        condition_on_previous_text=False,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 550},
    )
    words = [w for s in segments for w in (s.words or []) if w.word.strip()]
    return make_cues(words, len(audio) / 16000)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("-o", type=Path, required=True)
    args = parser.parse_args()
    write_files(args.o, transcribe(args.source))
