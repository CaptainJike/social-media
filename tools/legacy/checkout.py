"""Materialize a reviewed production tree on request. Never run imported code."""
import argparse
import os
from pathlib import Path
import re
import shlex
import shutil
import sqlite3
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from intake import BASE, checked, digest, personal_root

EDIT = BASE / "工程"
PROJECT = "茉莉介绍与Concat实测"


def stage(target, name, original, expected):
    rel = Path(name)
    if not rel.parts or rel.is_absolute() or ".." in rel.parts or str(rel) != str(name):
        raise ValueError("工程相对路径异常")
    dest = target / rel
    dest.parent.mkdir(parents=True, exist_ok=True)
    with original.open("rb") as source, dest.open("xb") as out:
        shutil.copyfileobj(source, out)
    if digest(dest) != expected:
        raise ValueError(f"工程校验失败 {rel}")
    return dest


def bind(target, data, account):
    helper = target / EDIT / "账号素材.py"
    if not helper.exists():
        return
    # Update only the working copy, including after a restore under a new ID.
    text = helper.read_text()
    for key, value in [("DATA", f"Path({str(data)!r})"), ("ACCOUNT", repr(account))]:
        text, count = re.subn(rf"(?m)^{key} = .+$", lambda _: f"{key} = {value}", text)
        if count != 1:
            raise ValueError("无法绑定账号素材")
    helper.write_text(text)
    for script in helper.parent.glob("v8-*/局部合成.sh"):
        script.write_text(script.read_text().replace('python="$root/../social-media/.venv/bin/python"',
                          "python=" + shlex.quote(sys.executable)))


def reference_media(target, db):
    row = db.execute("SELECT path FROM connections WHERE kind='opentv'").fetchone()
    if not row:
        raise ValueError("请先关联 OpenTV 或省略 --with-media")
    linked = Path(row[0])
    project = linked / PROJECT
    if linked.resolve(strict=True) != linked or project.resolve(strict=True) != project:
        raise ValueError("外部工程路径异常")
    inputs = [Path("assets/videos") / f for f in ("studio-zoom.mp4", "concat-m4.mp4")]
    outputs = [f.relative_to(project) for f in (project / "导出").iterdir()
               if f.suffix.lower() in (".mp4", ".srt", ".png") and f.is_file()]
    if not outputs:
        raise ValueError("未找到外部导出文件")
    for rel in inputs + outputs:
        original = checked(project, rel)
        stage(target, Path("OpenTV") / PROJECT / rel, original, digest(original))
    return len(inputs) + len(outputs)


def checkout(data, account, destination, with_media):
    data = personal_root(data)
    if not re.fullmatch(r"[0-9a-f-]{36}", account):
        raise ValueError("账号编号异常")
    with sqlite3.connect(checked(data, "accounts.sqlite").as_uri() + "?mode=ro", uri=True) as reg:
        if not reg.execute("SELECT 1 FROM accounts WHERE id=?", (account,)).fetchone():
            raise ValueError("账号未注册")
    target = destination.parent.resolve(strict=True) / destination.name
    if os.path.lexists(target) or target.is_relative_to(data) or target.is_relative_to(ROOT):
        raise ValueError("请在工作台和数据目录外指定一个不存在的目录")
    folder = data / "accounts" / account
    path = checked(data, Path("accounts") / account / "studio.sqlite")
    with sqlite3.connect(path.as_uri() + "?mode=ro", uri=True) as db:
        db.execute("BEGIN")
        if db.execute("PRAGMA user_version").fetchone()[0] > 18:
            raise ValueError("数据库版本超出支持范围")
        for kind, value in db.execute("SELECT kind,path FROM connections"):
            scope = Path(value).resolve()
            if target.is_relative_to(scope.parent if kind == "concat" else scope):
                raise ValueError("不能导出到外部工程内")
        rows = db.execute("""SELECT source,path,digest FROM asset_sources
            JOIN assets ON asset=id WHERE usage='production' ORDER BY source""").fetchall()
        if not rows:
            raise ValueError("当前账号没有已导入的制作工程")
        with tempfile.TemporaryDirectory(dir=target.parent, prefix=".checkout-") as tmp:
            work = Path(tmp) / "project"
            for name, rel, sha in rows:
                stage(work, name, checked(folder, rel), sha)
            bind(work, data, account)
            extra = reference_media(work, db) if with_media else 0
            if os.path.lexists(target):
                raise FileExistsError(target)
            work.rename(target)
            print(f"已校验并提取 {len(rows)} 项，附带 {extra} 个外部媒体文件。未执行脚本。")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("account")
    parser.add_argument("destination", type=Path)
    parser.add_argument("--with-media", action="store_true", help="另取本账号关联的茉莉剪辑参考媒体")
    args = parser.parse_args()
    checkout(Path(os.environ.get("SOCIAL_MEDIA_DATA") or ROOT / "data"),
             args.account, args.destination, args.with_media)
