"""Read a reviewed P2 manifest. The workbench never executes handoff code."""
import csv
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
from uuid import uuid4

PACK = Path("资料交接/Muse/解压资料/第三包-MoliCat制作工具及源代码")
PACKAGE = PACK.parents[1] / "原始包" / (PACK.name + ".zip")


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def structured(path, key, db, put):
    if path.name == "episode-timer.csv":
        with path.open(encoding="utf-8-sig", newline="") as file:
            reader = csv.reader(file, strict=True)
            if next(reader) != ["ts", "episode", "stage", "event"]:
                raise ValueError("计时表字段不匹配")
            for pos, row in enumerate(reader, 1):
                if len(row) != 4 or not all(row):
                    raise ValueError("计时记录不完整")
                datetime.fromisoformat(row[0])
                put(db, "production_events", [key, pos, *row], 2)
    elif path.name == "导出三轮.json":
        for row in json.loads(path.read_text()):
            put(db, "export_samples", [key, row["run"], row["seconds"], row["frames"],
                                       row["status"], row["bytes"]], 2)
    elif path.match("*/factory100/examples/candidates-*.json"):
        for pos, row in enumerate(json.loads(path.read_text()), 1):
            put(db, "screening_examples", [key, pos, row["title"], row.get("source_url"),
                row.get("evidence_grade"), row.get("format"), row.get("needs_quota"),
                row.get("banned"), row.get("score_preset")], 2)
    elif path.name == "剪辑时间线.json" or path.match("*/hud-motion/cues-*.json"):
        data = json.loads(path.read_text())
        for field, kind in (("captions", "字幕"), ("subtitles", "字幕"), ("hud_events", "信息卡")):
            for i, cue in enumerate(data.get(field, []), 1):
                text = cue.get("text") or cue.get("title") or cue.get("kicker")
                if not text:
                    raise ValueError("缺失时间线文字")
                put(db, "production_markers", [key, kind, i, cue["start"], cue["end"], text], 3)


def refresh_links(file, key, folder, db, checked, created):
    if key not in ("guide", "lessons"):
        raise ValueError("只能同步已迁入的说明文档")
    path, old = db.execute("SELECT path,digest FROM assets WHERE id=?", (key,)).fetchone()
    previous = checked(folder, path)
    digest = sha(file)
    if digest == old:
        return
    def body(p):
        return re.sub(r"\]\([^)]+\)", "]", p.read_text())
    if sha(previous) != old or body(previous) != body(file):
        raise ValueError("文档内容不一致，不能仅同步链接")
    target = f"assets/{digest}.md"
    dest = folder / target
    if not os.path.lexists(dest):
        with dest.open("xb") as out, file.open("rb") as src:
            created.append(dest)
            shutil.copyfileobj(src, out)
        dest.chmod(0o600)
    if sha(checked(folder, target)) != digest:
        raise ValueError("文档校验失败")
    db.execute("UPDATE assets SET path=?,digest=? WHERE id=?", (target, digest, key))


def import_production(source, folder, db, created, selection, store_assets, put, checked, check_zip):
    plan = json.loads(selection.read_text())
    if (folder / "assets").resolve() != folder / "assets":
        raise ValueError("账号素材目录异常")
    paths = {str(f.relative_to(source / PACK)): sha(checked(source, f.relative_to(source)))
             for f in (source / PACK).rglob("*") if f.is_file()}
    if not paths or set(paths) != {str(Path(f).relative_to(PACK)) for f in plan if Path(f).is_relative_to(PACK)}:
        raise ValueError("第三包与清单不一致")
    check_zip(checked(source, PACKAGE), paths, True)
    for name in paths:
        if name.endswith(".zip"):
            check_zip(source / PACK / name, paths)
    protected = set()
    for file, in db.execute("SELECT path FROM connections WHERE kind='concat'"):
        project = Path(file)
        protected.add(project.parent)
        for item in json.loads(project.read_text())["media"].values():
            protected.add(Path(item["path"]).resolve(strict=True))
    items = []
    for name, row in plan.items():
        rel = Path(name)
        if rel.is_absolute() or ".." in rel.parts or not rel.parts or str(rel) != name:
            raise ValueError("无效来源")
        if rel.parts[0] == "OpenTV" or any(p.startswith("Concat-") for p in rel.parts):
            raise ValueError("外部工程不能迁入")
        if not (rel.is_relative_to(PACK) or rel.parts[0] == "创作稿" or
                (len(rel.parts) == 1 and rel.suffix == ".md")):
            raise ValueError("清单路径超出迁入范围")
        file = checked(source, rel)
        if any(file.is_relative_to(p) for p in protected):
            raise ValueError("仍在使用的 Concat 文件")
        if row["sha256"] != sha(file):
            raise ValueError(f"源文件已变化 {name}")
        if row.get("skip"):
            continue
        if not row.get("group") or not row.get("category"):
            raise ValueError("缺少分组或用途")
        if row.get("reuse"):
            existing = row["reuse"]
            if not re.fullmatch(r"renders/[0-9a-f-]{36}/(?:render\.json|preview\.(?:srt|json))", existing):
                raise ValueError("只能引用当前账号已确认的成片附属文件")
            if sha(checked(folder, existing)) != row["sha256"]:
                raise ValueError("附属文件与来源不一致")
            if not db.execute("SELECT id FROM assets WHERE digest=?", (row["sha256"],)).fetchone():
                db.execute("INSERT INTO assets VALUES(?,?,?,?,?,?,?)", (
                    str(uuid4()), rel.stem, row["category"], "doc", existing, row["sha256"],
                    file.stat().st_mtime_ns // 1000000))
        if row.get("relink"):
            refresh_links(file, row["relink"], folder, db, checked, created)
        items.append((rel, row["category"], "production", row["group"], row["sha256"]))
    mapping = store_assets(source, folder, db, created, items)
    for rel, key in mapping.items():
        structured(source / rel, key, db, put)
    return {"selected": len(mapping), "skipped": len(plan)-len(mapping),
            **{k: db.execute(f"SELECT count(*) FROM {k}").fetchone()[0] for k in
               ("assets", "production_markers", "screening_examples", "production_events", "export_samples")}}
