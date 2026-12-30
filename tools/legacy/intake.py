"""Import one original MoliCat handoff into its registered account. Never remove sources."""
import argparse
import csv
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import sqlite3
import tempfile
from uuid import uuid4
import zipfile

ROOT = Path(__file__).resolve().parents[2]
BRAND = Path("资料交接/Muse/解压资料/第一包-MoliCat品牌资产")
BASE = Path("创作稿/茉莉介绍×Concat")
SPECIAL = {
    "创作稿/通用素材/白猫关注/MoliCat-白猫关注-B-透明.mov": ("透明动画", "overlay"),
    "创作稿/通用素材/白猫关注/茉莉介绍-v8-片尾试看.mp4": ("使用示例", "example"),
    "创作稿/茉莉数字人介绍/Moli-25秒-V7Flash.mp4": ("生成原片", "portrait"),
    **{str(BASE / f"海螺/回片/茉莉-海螺H3-{s}秒-原片.mp4"): ("生成原片", "h3") for s in [6, 15]},
}
OBS = "作品,发布日期,发布时间,观察窗口,时长(秒),播放量,2秒跳出率,5秒完播率,平均观看(秒),全片完播率,点赞,评论,收藏,新增关注,账号粉丝,点赞率"
RUNS = "任务编号,制作项目,服务,模型,模式,比例,分辨率,成片秒数,参考类型,生成条数,扣除积分,时区,提交时间,提交时间精度,首次已提交观测,平台开工时间,末次进度观测,末次进度百分比,平台完成时间,用户报好时间,下载完成时间,验收完成时间,排队秒数,生成秒数,提交到完成秒数,等待下界秒数,结果,备注,提交到可见秒数,平台作品ID,文件实际秒数"
FACES = {
    "表情": "no,cn,en,eye_L,eye_R,glance_dx,mouth,mouth_cn,use,file,circle_file",
    "嘴型": "no,mouth,cn,file,layer_file",
}


def digest(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def checked(root, relative):
    file = root / relative
    if Path(relative).is_absolute() or not file.is_relative_to(root) or file.resolve(strict=True) != file or not file.is_file():
        raise ValueError(f"来源文件或路径异常 {relative}")
    return file


def check_zip(file, objects, exact=False):
    verified = {}
    with zipfile.ZipFile(file) as archive:
        for item in archive.infolist():
            if item.is_dir() or "__pycache__" in Path(item.filename).parts:
                continue
            if item.file_size > 512 * 1024 ** 2 or item.filename in verified:
                raise ValueError("压缩包有重复条目或过大文件")
            with archive.open(item) as f:
                sha = hashlib.file_digest(f, "sha256").hexdigest()
            if sha not in objects.values():
                raise ValueError(f"压缩包包含未展开的资料 {item.filename}")
            verified[item.filename] = sha
    if exact and verified != objects:
        raise ValueError("原始包与解压目录不一致")
    return len(verified)


def classify(rel):
    first = rel.parts[0][:2]
    group = {"01": "母图", "02": "品牌标识", "03": "封面模板", "04": "字幕规范",
             "05": "配音样例", "06": "账号档案"}.get(first, "品牌说明")
    if first == "02":
        group = {"00": "表情预览", "01": "表情", "02": "透明表情", "03": "嘴型",
                 "04": "嘴型图层", "05": "分层零件", "06": "品牌标识",
                 "07": "制作说明"}.get(rel.parent.name.split("_")[0], group)
        if rel.parent.name == "mouths":
            group = "嘴型图层"
        if rel.parent.name == "layers":
            group = "分层零件"
    return group


def read_rows(path, header):
    with path.open("r", encoding="utf-8-sig", newline="") as file:
        reader = csv.reader(file, strict=True)
        if next(reader, []) != header.split(","):
            raise ValueError(f"{path.name} 表头不匹配")
        for row in reader:
            if not row:
                continue
            if len(row) != len(header.split(",")) or not row[0]:
                raise ValueError(f"{path.name} 第 {reader.line_num} 行无效")
            yield row


def number(s, percent=False):
    if not s:
        return None
    if percent and not s.endswith("%"):
        raise ValueError("百分比缺少单位")
    n = float(s.rstrip("%") if percent else s)
    if not math.isfinite(n) or n < 0 or (percent and n > 100):
        raise ValueError("数值越界")
    return n


def observations(source):
    for row in read_rows(checked(source, "抖音作品数据.csv"), OBS):
        if not all(row[:4]):
            raise ValueError("作品或观察窗口缺失")
        yield row[:4] + [number(value, i in (6, 7, 9, 15)) for i, value in enumerate(row[4:], 4)]


def generations(source):
    for row in read_rows(checked(source, "视频生成耗时.csv"), RUNS):
        if not row[1]:
            raise ValueError("任务归属缺失")
        yield [number(v) if i in (7, 9, 10, 17, 22, 23, 24, 25, 28, 30)
               else v or None for i, v in enumerate(row)]


def put(db, table, values, keys):
    # Re-importing the same data is a no-op. Never replace a different asset or observation silently.
    fields = [r[1] for r in db.execute(f"PRAGMA table_info({table})")]
    where = " AND ".join(k + "=?" for k in fields[:keys])
    actual = db.execute(f"SELECT * FROM {table} WHERE {where}", values[:keys]).fetchone()
    if actual:
        if actual != tuple(values):
            raise ValueError(f"{table} 已有不同内容，请先核对来源")
        return
    db.execute(f"INSERT INTO {table} VALUES ({','.join('?' for _ in values)})", values)


def collect(source):
    brand = source / BRAND
    objects = {str(f.relative_to(brand)): digest(checked(source, f.relative_to(source)))
               for f in sorted(brand.rglob("*")) if f.is_file()}
    if not objects:
        raise ValueError("品牌资产目录为空")
    check_zip(checked(source, Path("资料交接/Muse/原始包") / (brand.name + ".zip")), objects, True)
    for rel in objects:
        if rel.endswith(".zip"):
            check_zip(brand / rel, objects)
        else:
            yield BRAND / rel, classify(Path(rel)), "brand"
    for rel, (category, usage) in SPECIAL.items():
        yield Path(rel), category, usage


def store_assets(source, folder, db, created, items):
    dest = folder / "assets"
    if dest.resolve() != dest:
        raise ValueError("素材目录不能包含链接")
    dest.mkdir(exist_ok=True, mode=0o700)
    mapping = {}
    for rel, category, usage, label, expected in items:
        file = checked(source, rel)
        suffix = file.suffix.lower()
        kind = {".mov": "video", ".mp4": "video", ".mp3": "audio", ".png": "image",
                ".svg": "image", ".gif": "image", ".csv": "doc", ".py": "doc",
                ".json": "doc", ".md": "doc", ".docx": "doc", ".srt": "doc",
                ".txt": "doc", ".webm": "video", ".m4a": "audio", ".jpg": "image",
                ".jpeg": "image", ".webp": "image", ".wav": "audio", ".swift": "doc",
                ".sh": "doc", ".yaml": "doc", ".jsonl": "doc"}[suffix]
        sha = digest(file)
        if expected and expected != sha:
            raise ValueError(f"文件与核准清单不符 {rel}")
        saved = db.execute("SELECT id,path FROM assets WHERE digest=? ORDER BY created LIMIT 1", (sha,)).fetchone()
        if saved:
            key, path = saved
        else:
            key = str(uuid4())
            path = f"assets/{sha}{suffix}"
            out = folder / path
            if not os.path.lexists(out):
                with out.open("xb") as w, file.open("rb") as r:
                    created.append(out)
                    shutil.copyfileobj(r, w)
                out.chmod(0o600)
            db.execute("INSERT INTO assets VALUES(?,?,?,?,?,?,?)", (
                key, file.stem, category, kind, path, sha, file.stat().st_mtime_ns // 1000000))
        if digest(checked(folder, path)) != sha:
            raise ValueError(f"目标素材内容校验失败 {rel}")
        put(db, "asset_sources", [str(rel), key, category, usage, label], 1)
        mapping[rel] = key
    return mapping


def transfer(source, folder, db, created):
    items = ((rel, category, usage, rel.name if usage != "brand" else str(rel.relative_to(BRAND)), None)
             for rel, category, usage in collect(source))
    mapping = store_assets(source, folder, db, created, items)
    for kind, header in FACES.items():
        [path] = [p for p in mapping if p.name == kind + "清单.csv"]
        for row in read_rows(source / path, header):
            ref = dict(zip(header.split(","), row))
            first, second = [mapping[path.parent.parent / f] for f in row[-2:]]
            put(db, "face_parts", [kind, int(row[0]), ref["cn"], ref.get("en") or ref["mouth"],
                ref.get("eye_L"), ref.get("eye_R"), float(ref["glance_dx"]) if ref.get("glance_dx") else None,
                ref.get("mouth"), ref.get("mouth_cn"), ref.get("use"), first, second], 2)
    for row in observations(source):
        flash = db.execute("SELECT id,title FROM assets WHERE id='flash'").fetchone()
        key = flash[0] if flash and row[0].removesuffix("（Flash）") == flash[1] else None
        put(db, "work_observations", [*row, key], 4)
    for row in generations(source):
        candidates = [key for rel, key in mapping.items() if row[1] in rel.parts and row[2] == "海螺"
                      and row[7] and rel.name.endswith(f"-{row[7]:g}秒-原片.mp4")]
        if len(candidates) > 1:
            raise ValueError("任务对应多个原片")
        put(db, "generation_runs", [*row, candidates[0] if candidates else None], 1)
    return {table: db.execute(f"SELECT count(*) FROM {table}").fetchone()[0] for table in
            ("assets", "asset_sources", "face_parts", "work_observations", "generation_runs")}


def personal_root(data):
    data = data.resolve(strict=True)
    if any(p.exists() or p.is_symlink() for p in (data / ".team", data / ".rehearsal")):
        raise ValueError("数据目录不兼容，请选择个人工作台的数据目录")
    return data


def intake(source, data, account, apply=False, selection=None, production=None):
    source, data = source.resolve(strict=True), personal_root(data)
    with sqlite3.connect(checked(data, "accounts.sqlite").as_uri() + "?mode=ro", uri=True) as reg:
        if not reg.execute("SELECT 1 FROM accounts WHERE id=? AND preset='molicat'", (account,)).fetchone():
            raise ValueError("请选择已由旧版迁入的 MoliCat 账号")
    folder = data / "accounts" / account
    path = checked(data, Path("accounts") / account / "studio.sqlite")
    actual = sqlite3.connect(path.as_uri() + ("?mode=rw" if apply else "?mode=ro"), uri=True)
    with tempfile.TemporaryDirectory() as scratch:
        db = actual
        created = []
        try:
            if not apply:
                db = sqlite3.connect(":memory:")
                actual.backup(db)
                temp = Path(scratch).resolve()
                for file, in db.execute("SELECT path FROM assets"):
                    src = checked(folder, file)
                    (temp / file).parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(src, temp / file)
                if production is not None:
                    for row in json.loads(production.read_text()).values():
                        if row.get("reuse"):
                            src = checked(folder, row["reuse"])
                            to = temp / row["reuse"]
                            to.parent.mkdir(parents=True, exist_ok=True)
                            shutil.copyfile(src, to)
                folder = temp
            db.execute("PRAGMA foreign_keys=ON")
            version = db.execute("PRAGMA user_version").fetchone()[0]
            steps = [(4, "004-catalog.sql"), (5, "005-research.sql"), (6, "006-production.sql"),
                     (7, "007-workflow.sql"), (8, "008-storyboards.sql"), (9, "009-returns.sql"),
                     (10, "010-douyin.sql"), (11, "011-scoring.sql"), (12, "012-score-evidence.sql"),
                     (13, "013-knowledge.sql"), (14, "014-distillation.sql"), (15, "015-operations.sql"),
                     (16, "016-agent.sql"), (17, "017-models.sql"), (18, "018-creator.sql")]
            latest = steps[-1][0]
            if not 3 <= version <= latest:
                raise ValueError("请先使用新版运行工作台，检查数据库版本")
            if db.execute("SELECT path FROM connections WHERE kind='opentv'").fetchone() != (str(source / "OpenTV"),):
                raise ValueError("原工作区与账号外部工程不匹配")
            if selection is None and production is None:
                plate = checked(source, BRAND / "01-原始参考图/AI.png")
                if db.execute("SELECT digest FROM assets WHERE id='master'").fetchone() != (digest(plate),):
                    raise ValueError("账号母图与来源不一致")
            schema = "\n".join((ROOT / "storage/migrations" / name).read_text()
                               for step, name in steps if step > version)
            db.executescript("BEGIN IMMEDIATE;\n" + schema)
            db.execute(f"PRAGMA user_version={latest}")
            if production is not None:
                from intake_production import import_production
                report = import_production(source, folder, db, created, production, store_assets, put, checked, check_zip)
            elif selection is None:
                report = transfer(source, folder, db, created)
            else:
                from intake_history import import_history
                report = import_history(source, folder, db, created, selection, store_assets, put, checked, check_zip)
            if db.execute("PRAGMA foreign_key_check").fetchall() or db.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise ValueError("数据库校验失败")
            db.commit()
            return dict(apply=apply, newObjects=len(created), **report)
        except BaseException:
            if db.in_transaction:
                db.rollback()
                for file in created:
                    file.unlink(missing_ok=True)
            raise
        finally:
            db.close()
            actual.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("account")
    parser.add_argument("source", type=Path)
    parser.add_argument("--apply", action="store_true")
    kind = parser.add_mutually_exclusive_group()
    kind.add_argument("--production", type=Path, help="已核准的制作工程与第三包清单")
    kind.add_argument("--selection", type=Path, help="已核准的作品与规范清单")
    args = parser.parse_args()
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    print(json.dumps(intake(args.source, Path(os.environ.get("SOCIAL_MEDIA_DATA") or ROOT / "data"),
                            args.account, args.apply, args.selection, args.production), ensure_ascii=False))
