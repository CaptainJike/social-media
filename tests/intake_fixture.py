"""Make a small, synthetic legacy input. No platform services or real files."""
import csv
from pathlib import Path
import subprocess
import sys
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools" / "legacy"))
from intake import BRAND, SPECIAL, OBS, RUNS, FACES


root = Path(sys.argv[1])
brand = root / BRAND


def save(path, data):
    path.parent.mkdir(exist_ok=True, parents=True)
    path.write_bytes(data)


def record(path, header, values):
    path.parent.mkdir(exist_ok=True, parents=True)
    with path.open("w", encoding="utf-8-sig", newline="") as out:
        w = csv.writer(out)
        fields = header.split(",")
        w.writerow(fields)
        w.writerow([values.get(key, "") for key in fields])


(root / "OpenTV").mkdir(parents=True)
save(brand / "01-原始参考图/AI.png", b"plate")
save(brand / "02-logo/01_face/a.png", b"a")
save(brand / "02-logo/02_face/b.png", b"b")
save(brand / "02-logo/copy.png", b"a")
for kind, header in FACES.items():
    record(brand / "02-logo/07_docs" / (kind + "清单.csv"), header, {
        "no": "1", "cn": "微笑", "en": "happy", "mouth": "smile",
        "file": "01_face/a.png", "circle_file": "02_face/b.png", "layer_file": "02_face/b.png",
    })
archive = root / "资料交接/Muse/原始包" / (BRAND.name + ".zip")
archive.parent.mkdir(parents=True)
with zipfile.ZipFile(archive, "w") as out:
    for p in brand.rglob("*"):
        if p.is_file():
            out.write(p, str(p.relative_to(brand)))
record(root / "抖音作品数据.csv", OBS, {
    "作品": "测试", "发布日期": "2026-01-01", "发布时间": "16:30",
    "观察窗口": "三小时", "播放量": "0", "2秒跳出率": "45.25%",
})
record(root / "视频生成耗时.csv", RUNS, {
    "任务编号": "test", "制作项目": "茉莉介绍×Concat", "服务": "海螺",
    "成片秒数": "6", "扣除积分": "7", "平台作品ID": "09876543212345678901",
})
for rel, (_, usage) in SPECIAL.items():
    dest = root / rel
    dest.parent.mkdir(exist_ok=True, parents=True)
    if usage in ("overlay", "portrait"):
        video = usage == "portrait"
        src = "color=blue:s=96x160:r=10:d=2" if video else "color=red@0.5:s=96x160:r=10:d=1,format=yuva444p10le"
        args = (["-f", "lavfi", "-i", "sine=duration=2", "-c:v", "libx264", "-c:a", "aac"]
                if video else ["-c:v", "prores_ks", "-profile:v", "4"])
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", src, *args, dest], check=True)
    else:
        save(dest, rel.encode())

# One approved file, one discarded draft, one candidate and one text document.
import hashlib
import json
from io import BytesIO
from intake_history import PACKS, MUSE

plan = {}
word = BytesIO()
with zipfile.ZipFile(word, "w") as out:
    out.writestr("word/document.xml", "<body><p><t>操作模板</t></p></body>")
for package, files in zip(PACKS, [
    {"script.md": b"approved", "draft.md": b"skip"},
    {"01-选题储备/2026-01-01-候选.json": json.dumps([{
        "title": "example", "dims": {"value": 45}, "needs_quota": False,
    }]).encode(), "template.docx": word.getvalue()},
]):
    folder = root / MUSE / "解压资料" / package
    archive = root / MUSE / "原始包" / (package + ".zip")
    with zipfile.ZipFile(archive, "w") as out:
        for name, data in files.items():
            path = folder / name
            save(path, data)
            out.write(path, name)
            fields = {"skip": "已替代"} if name == "draft.md" else {"group": "样例作品", "category": "脚本"}
            plan[str(path.relative_to(root))] = dict(sha256=hashlib.sha256(data).hexdigest(), **fields)
(root / "selection.json").write_text(json.dumps(plan))

from intake_production import PACK, PACKAGE

production = {}
with zipfile.ZipFile(root / PACKAGE, "w") as out:
    for name, text in {
        "episode-timer.csv": "ts,episode,stage,event\n2026-01-01T09:00:00,sample,edit,start\n",
        "factory100/examples/candidates-sample.json": '[{"title":"example only","score_preset":90}]',
    }.items():
        path = root / PACK / name
        save(path, text.encode())
        out.write(path, name)
        production[str(path.relative_to(root))] = path
for name, text in {
    "剪辑时间线.json": '{"captions":[{"text":"字幕","start":0,"end":1.5}]}',
    "导出三轮.json": '[{"run":1,"seconds":0.4,"frames":15,"bytes":124,"status":"ok"}]',
    "说明.md": "[字幕](剪辑时间线.json)",
    "参考.py": "raise SystemExit('must never run')",
}.items():
    path = root / "创作稿/工程" / name
    save(path, text.encode())
    production[str(path.relative_to(root))] = path
movie = root / "创作稿/工程/第二段.mp4"
subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=white:s=96x160:r=10:d=1",
                "-c:v", "libx264", movie], check=True)
production[str(movie.relative_to(root))] = movie
(root / "production.json").write_text(json.dumps({
    rel: dict(sha256=hashlib.sha256(path.read_bytes()).hexdigest(), group="测试工程", category="资料")
    for rel, path in production.items()
}))
