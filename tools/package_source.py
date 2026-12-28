"""Only explicitly reviewed source files may leave this workspace."""
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZIP_DEFLATED
import io
import re
import subprocess
import sys


ROOT = Path(__file__).resolve().parents[1]
CODE = {".py", ".js", ".jsx", ".mjs", ".css", ".html", ".md", ".sql"}
ALLOWED = {
    ".githooks/pre-commit", ".gitignore", "LICENSE", "package.json", "package-lock.json", "requirements.in",
    "requirements.lock", "启动工作台.command", "models/manifest.json",
    "public/brand.svg", "tools/source-files.txt", "modules/enhancement/LICENSE.pixverse-cleaner",
    "vendor/media-parser/LICENSE", "vendor/media-parser/REVISION",
    "vendor/media-parser/configs/business_config.json", "vendor/media-parser/requirements.lock",
    "vendor/media-parser/requirements.txt",
}
TREES = {"web", "server", "modules", "storage", "config", "docs", "integrations", "vendor", "tools", "tests"}


EXECUTABLES = {"启动工作台.command", ".githooks/pre-commit"}
PRIVATE_PARSERS = {f"{site}_parser.py" for site in (
    "cctv", "jianying", "kugou_music", "kwaiying", "xianyu", "xinpianchang"
)}
BLOCKED_DIRS = {"node_modules", "data", "dist", "accounts", "backup", "backups", "renders",
                "uploads", "drafts", "exports", "returns", "credentials", "secrets", "__pycache__"}
CHECKS = {
    "个人绝对路径": r"(?i)(?:/(?:Users|home|Volumes|private/var/folders|var/folders)/[^/\s]+(?:/|\b)|[a-z]:[\\/]+Users[\\/]+)",
    "私钥": r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----",
    "访问凭据": r"(?:gh[pousr]_[a-zA-Z0-9]{30,}|github_pat_[\w]{30,}|(?:AKIA|ASIA)[A-Z0-9]{16}|sk-(?:proj-)?[\w-]{20,}|AIza[\w-]{35}|xox[baprs]-[\w-]{10,}|hf_[a-zA-Z0-9]{25,})",
    "配置密钥": r"""(?i)\b(?:api[_-]?key|app[_-]?(?:secret|key)|sign(?:ature)?[_-]?(?:key|salt)|client[_-]?secret|secret|password|passwd|(?:access[_-]?|refresh[_-]?)?token|authorization|cookie|sessionid)['"]?\s*[:=]\s*['"][^'"\r\n]{6,}['"]""",
    "登录信息": r"""(?i)(?:\bBearer\s+[\w.-]{12,}|https?://[^\s/@"']+:[^\s/@"']{6,}@|[?&](?:access_token|api_key|token|signature)=[\w.%+-]{12,})""",
    "账号路径": r"(?i)(?:accounts/|/w/)[a-f0-9-]{36}(?:/|\b)",
    "内嵌媒体": r"(?i)data:(?:video|audio|image)/[\w.+-]+;base64,[a-z0-9+/]{128,}",
}


def validate(name, raw):
    path = Path(name)
    if (not path.parts or path.is_absolute() or "\\" in name or ".." in path.parts
            or name != path.as_posix() or path.name.lower() in PRIVATE_PARSERS):
        raise ValueError("拒绝无效路径或仅限本机的解析模块")
    if name not in ALLOWED and name not in {"AGENTS.md", "README.md", "index.html"}:
        if (path.parts[0] not in TREES or path.suffix not in CODE
                or any(p.startswith(".") or p.lower() in BLOCKED_DIRS for p in path.parts)
                or re.search(r"(?i)^(secrets?|credentials?|cookies?|local)\.", path.name)):
            raise ValueError(f"此文件不在公开源码范围内 {name}")
    if b"\0" in raw or len(raw) > 2 * 1024 * 1024:
        raise ValueError(f"检测到二进制或过大的源文件 {name}")
    content = raw.decode("utf-8")
    for label, pattern in CHECKS.items():
        hit = re.search(pattern, content)
        if hit:
            line = content.count("\n", 0, hit.start()) + 1
            raise ValueError(f"{name} 第 {line} 行疑似含有{label}，未输出内容")
    return raw


def read_source(name):
    src = ROOT / name
    if (not src.is_relative_to(ROOT) or src.resolve(strict=True) != src or
            not src.is_file() or src.stat().st_nlink > 1):
        raise ValueError(f"不允许外部文件或链接 {name}")
    return validate(name, src.read_bytes())


def manifest(raw):
    names = validate("tools/source-files.txt", raw).decode().splitlines()
    required = ALLOWED | {"server/main.mjs", "README.md", "AGENTS.md", "index.html", "tools/package_source.py"}
    if len(names) != len(set(names)) or not required.issubset(names):
        raise ValueError("源码清单重复或缺少必要文件")
    for name in names:
        validate(name, b"")
    return names


def git(*args, data=None):
    return subprocess.check_output(["git", *args], input=data, cwd=ROOT)


def check_index():
    # Read the actual staged blobs, including unchanged files and partial staging.
    entries = {}
    for record in git("ls-files", "--stage", "-z").split(b"\0"):
        if not record:
            continue
        meta, name = record.split(b"\t", 1)
        mode, oid, stage = meta.split()
        name = name.decode()
        if stage != b"0" or mode != (b"100755" if name in EXECUTABLES else b"100644"):
            raise ValueError(f"暂存区权限、链接或合并状态异常 {name}")
        entries[name] = oid
    names = manifest(git("show", ":tools/source-files.txt"))
    if set(entries) != set(names):
        raise ValueError(f"暂存区与交付清单不一致，多出 {len(set(entries)-set(names))} 项，缺少 {len(set(names)-set(entries))} 项。请检查 git diff --cached --stat")
    object_ids = b"".join(entries[name] + b"\n" for name in names)
    sizes = git("cat-file", "--batch-check=%(objectsize)", data=object_ids).splitlines()
    if len(sizes) != len(names) or any(int(size) > 2 * 1024 * 1024 for size in sizes):
        raise ValueError("暂存区包含过大的对象")
    stream = io.BytesIO(git("cat-file", "--batch", data=object_ids))
    for name in names:
        oid, kind, length = stream.readline().split()
        if kind != b"blob" or oid != entries[name] or int(length) > 2 * 1024 * 1024:
            raise ValueError(f"暂存区对象异常 {name}")
        validate(name, stream.read(int(length)))
        if stream.read(1) != b"\n":
            raise ValueError("暂存区对象读取失败")
    print(f"已核对 Git 暂存区全部 {len(names)} 个文件与执行权限")


def build():
    names = manifest(read_source("tools/source-files.txt"))
    target = ROOT.parent / datetime.now().strftime("social-media-source-%Y%m%d-%H%M%S-%f.zip")
    with TemporaryDirectory(dir=ROOT.parent) as temp:
        archive = Path(temp) / "source.zip"
        with ZipFile(archive, "x", compression=ZIP_DEFLATED) as package:
            for name in names:
                data = read_source(name)
                package.writestr("social-media/" + name, data)
                package.filelist[-1].external_attr = (0o100755 if name in EXECUTABLES else 0o100644) << 16
        with ZipFile(archive) as package:
            if package.testzip() is not None:
                raise ValueError("压缩包校验失败")
        target.hardlink_to(archive)
    print(f"已打包 {len(names)} 个源文件")
    print(target)


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["--index"]:
            check_index()
        elif not sys.argv[1:]:
            build()
        else:
            raise ValueError("仅支持 --index 或无参数打包")
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(f"交付检查失败，{error}")
