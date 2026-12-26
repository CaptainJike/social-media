"""Load an explicitly reviewed selection. No automatic deletion or guessed version ordering."""
from datetime import date
import hashlib
import json
from pathlib import Path
import re
import xml.etree.ElementTree as ET
import zipfile

PACKS = ["第二包-MoliCat历史作品与脚本", "第四包-MoliCat创作规范"]
MUSE = Path("资料交接/Muse")
DIMENSIONS = "demand emotion title value timeliness coverage interaction differentiation".split()


def research(db, put, key, rel, path):
    if rel.suffix != ".json" or "01-选题储备" not in rel.parts:
        return
    data = json.loads(path.read_text())
    if rel.name.endswith("-候选.json"):
        label = "候选"
        collected = date.fromisoformat(rel.name[:10]).isoformat()
        rows = data
    elif re.fullmatch(r"raw-\d{8}", rel.parent.name) and not rel.stem.endswith("-args"):
        label = rel.stem
        collected = date.fromisoformat(rel.parent.name[4:]).isoformat()
        result = data["structuredContent"]
        if result.get("error") or "list" not in result:
            return  # The original error response remains accessible. No fabricated result.
        rows = result["list"]
    else:
        return
    for i, row in enumerate(rows, 1):
        dims = row.get("dims", {})
        scores = [dims.get(name) for name in DIMENSIONS]
        if any(n is not None and not (isinstance(n, (int, float)) and 0 <= n <= 100) for n in scores):
            raise ValueError("候选分值无效")
        platform_id = row.get("photoId") or row.get("workId")
        put(db, "research_items", [
            key, i, collected, label, row.get("title") or row.get("content"),
            row.get("source_url") or row.get("workUrl") or row.get("url"),
            str(platform_id) if platform_id is not None else None,
            row.get("userName") or row.get("accountName"), row.get("likeCount"),
            row.get("commentCount"), row.get("collectCount"), row.get("shareCount"),
            row.get("evidence_grade"), row.get("format"), row.get("needs_quota"), *scores,
        ], 2)


def document(db, put, key, path):
    with zipfile.ZipFile(path) as doc:
        part = doc.getinfo("word/document.xml")
        if part.file_size > 10 * 1024 ** 2:
            raise ValueError("文档过大")
        root = ET.fromstring(doc.read(part))
        text = "\n".join("".join(t.text or "" for t in p.findall(".//{*}t"))
                         for p in root.findall(".//{*}p"))
    if not text.strip():
        raise ValueError("文档没有可预览文字")
    put(db, "document_text", [key, text], 1)


def import_history(source, folder, db, created, selection, store_assets, put, checked, check_zip):
    plan = json.loads(selection.read_text())
    files = {}
    for name in PACKS:
        base = MUSE / "解压资料" / name
        paths = {}
        for path in sorted((source / base).rglob("*")):
            if not path.is_file():
                continue
            rel = path.relative_to(source)
            with checked(source, rel).open("rb") as f:
                sha = hashlib.file_digest(f, "sha256").hexdigest()
            paths[str(rel.relative_to(base))] = sha
            files[str(rel)] = sha
        check_zip(checked(source, MUSE / "原始包" / (name + ".zip")), paths, True)
    if not files or set(files) != set(plan):
        raise ValueError("核准清单与来源文件不一致")
    items = []
    for name, row in plan.items():
        if row["sha256"] != files[name]:
            raise ValueError(f"清单内容已变化 {name}")
        if row.get("skip"):
            continue
        if not row.get("group") or not row.get("category"):
            raise ValueError("缺少作品分组或用途")
        items.append((Path(name), row["category"], "collection", row["group"], files[name]))
    mapping = store_assets(source, folder, db, created, items)
    for rel, key in mapping.items():
        if rel.suffix == ".docx":
            document(db, put, key, source / rel)
        research(db, put, key, rel, source / rel)
    return {"selected": len(mapping), "skipped": len(files) - len(mapping),
            "assets": db.execute("SELECT COUNT(*) FROM assets").fetchone()[0],
            "research": db.execute("SELECT COUNT(*) FROM research_items").fetchone()[0]}
