"""Adapted from CaptainJike/social-media-upload-douyin @ 517a728.
The workbench owns confirmation and deduplication. Only JSON events leave this worker.
"""
import hashlib
import json
import re
import select
import sys
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlsplit

BASE = "https://creator.douyin.com/creator-micro/content/"
EDITOR = "post/video"
TITLE = 'input[placeholder^="填写作品标题"]'
BODY = 'div.editor-kit-container[contenteditable="true"]'
SEARCH = 'input[placeholder="搜索作品标题、正文"]'
STATEMENT = "内容由AI生成"


class Stop(Exception):
    """停止自动操作，保留当前页面给操作者。"""


class Cancelled(Exception):
    pass


def report(phase, **fields):
    print(json.dumps(dict(phase=phase, **fields), ensure_ascii=False), flush=True)


def gate(page, phase):
    """Keep dispatching browser events while waiting for the operator or a closed tab."""
    report(phase)
    while not page.is_closed():
        if select.select([sys.stdin], [], [], 0)[0]:
            if sys.stdin.readline().strip() != phase:
                raise Cancelled()
            return
        page.wait_for_timeout(200)
    raise Cancelled()


def unchanged(path):
    if path.resolve(strict=True) != path:
        raise Stop("文件位置已变化，请刷新审片室")


def check_files(a):
    unchanged(a.video)
    if a.cover:
        unchanged(a.cover)
    if not a.video.is_file() or a.video.suffix.lower() != ".mp4":
        raise Stop("找不到 MP4 成片或扩展名不符")
    digest = hashlib.sha256()
    with a.video.open("rb") as stream:
        if stream.read(12)[4:8] != b"ftyp":
            raise Stop("无法识别 MP4 文件头，请核对成片")
        stream.seek(0)
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    if a.cover:
        signatures = {".png": b"\x89PNG\r\n\x1a\n", ".jpg": b"\xff\xd8\xff", ".jpeg": b"\xff\xd8\xff"}
        signature = signatures.get(a.cover.suffix.lower())
        if not signature or not a.cover.is_file():
            raise Stop("找不到 PNG/JPG 封面或扩展名不符")
        with a.cover.open("rb") as stream:
            if stream.read(len(signature)) != signature:
                raise Stop("封面文件头与扩展名不符")
            stream.seek(0)
            return digest.hexdigest(), hashlib.file_digest(stream, "sha256").hexdigest()
    return digest.hexdigest(), None


def clean(text):
    return " ".join(text.replace("\u200b", "").split())


def guard(page, view, *, dialog=False):
    """仅在创作者中心的指定页面操作。避开正文、作品列表和导航里的同名文字。"""
    url = urlsplit(page.url)
    if url.scheme + "://" + url.netloc + url.path.rstrip("/") != BASE + view:
        raise Stop("页面已跳转或需要登录，请在原窗口核对")
    problem = page.evaluate(r"""allowDialog => {
        if (!navigator.onLine) return '网络离线';
        const skip = 'article,nav,li,tr,[role=row],[contenteditable=true],[class*=work-card]';
        const panels = 'dialog,[role=dialog],[aria-modal=true],[role=alertdialog]';
        const alerts = '[role=alert],[class*=toast i],[class*=captcha i],[class*=login i],[class*=modal i]';
        for (const el of document.querySelectorAll(panels + ',' + alerts + ',p,span,div')) {
            const panel = el.matches(panels);
            const message = el.matches(alerts);
            if ((!panel && !message && el.children.length) || el.closest(skip)) continue;
            if (!el.getClientRects().length || getComputedStyle(el).visibility==='hidden' ||
                el.closest('[hidden],[aria-hidden=true]')) continue;
            const text = el.innerText?.trim() || '';
            if (/^(安全验证|请?拖动滑块|请先登录|扫码登录|登录已失效|登录已过期|上传失败|视频上传失败|网络异常)/.test(text) ||
                ((panel || message) && /请重新登录|扫码登录|安全验证|完成验证|网络连接失败|上传失败/.test(text)))
                return '请在浏览器中检查登录、验证或上传错误';
            if (panel && !allowDialog) return '页面有未处理的弹窗';
        }
    }""", dialog)
    if problem:
        raise Stop(problem)


def confirm_account(page, title):
    from playwright.sync_api import TimeoutError as BrowserTimeout

    report("search")
    page.goto(BASE + "manage", wait_until="domcontentloaded")
    search = page.locator(SEARCH)
    try:
        search.wait_for(timeout=12_000)
    except BrowserTimeout:
        gate(page, "login")
        page.goto(BASE + "manage", wait_until="domcontentloaded")
        search.wait_for()
    guard(page, "manage")
    search.fill(title)
    search.press("Enter")
    gate(page, "confirm")
    guard(page, "manage")
    if search.input_value() != title:
        raise Stop("搜索词与标题不一致，请核对作品管理")


def select_video(page, a, expected):
    from playwright.sync_api import TimeoutError as BrowserTimeout

    page.goto(BASE + "upload", wait_until="domcontentloaded")
    page.wait_for_function("""() =>
        /上次未发布的视频|继续编辑|恢复草稿|扫码登录|安全验证/.test(document.body.innerText) ||
        [...document.querySelectorAll('input[type=file]')].some(e => /video|mp4/i.test(e.accept))""")
    # 续编提示可能晚于上传控件出现。
    draft = page.get_by_text(re.compile("上次未发布的视频|继续编辑|恢复草稿")).filter(visible=True)
    try:
        draft.first.wait_for(timeout=1500)
        raise Stop("发现待续编视频，请先核对，未选择文件")
    except BrowserTimeout:
        pass
    guard(page, "upload")
    text = page.locator("body").inner_text()
    if "发布视频" not in text or not re.search("上传视频|点击上传|选择视频", text):
        raise Stop("未识别到视频上传页")
    inputs = [el for el in page.locator('input[type=file]').element_handles()
              if el.evaluate("""e => e.accept.split(',').some(t =>
                ['video/mp4','video/*','.mp4'].includes(t.trim().toLowerCase()))""")]
    if len(inputs) != 1 or inputs[0].evaluate("e => e.disabled || e.multiple || e.files.length"):
        raise Stop("视频选择框不唯一、不可用、可多选或已有文件")
    if check_files(a) != expected:
        raise Stop("视频或封面在确认过程中已改变，未选片")
    guard(page, "upload")
    if draft.count() or not inputs[0].evaluate("e => e.isConnected && !e.disabled && !e.files.length"):
        raise Stop("上传页状态发生变化，未选择文件")
    # Commit a unique receipt before selection, even if the worker subsequently crashes.
    gate(page, "reserve")
    guard(page, "upload")
    unchanged(a.video)
    if draft.count() or not inputs[0].evaluate("e => e.isConnected && !e.disabled && !e.multiple && !e.files.length"):
        raise Stop("上传页状态发生变化，未选择文件")
    inputs[0].set_input_files(str(a.video))


def fill_copy(page, a):
    guard(page, EDITOR)
    title, body = page.locator(TITLE), page.locator(BODY)
    if title.input_value() not in ("", a.title, a.video.name, a.video.stem) or clean(body.inner_text()):
        raise Stop("编辑页已有其他文案，未覆盖")
    title.fill(a.title)
    if title.input_value() != a.title:
        raise Stop("标题回读不符，请检查长度")
    body.click()
    if a.desc:
        page.keyboard.insert_text(a.desc + (" " if a.tags else ""))
    for i, tag in enumerate(a.tags):
        guard(page, EDITOR)
        if not body.evaluate("e => e.contains(document.activeElement)"):
            raise Stop("简介失去焦点，请人工核对话题")
        page.keyboard.insert_text(tag)
        page.keyboard.press("Space")
        body.locator("[data-mention]").nth(i).wait_for(timeout=5000)
        if clean(body.locator("[data-mention]").nth(i).inner_text()) != tag:
            raise Stop(f"第 {i + 1} 个话题识别不符")


def verify_copy(page, a):
    guard(page, EDITOR)
    body = page.locator(BODY)
    tags = [clean(t) for t in body.locator("[data-mention]").all_inner_texts()]
    if (page.locator(TITLE).input_value() != a.title or tags != a.tags or
            clean(body.inner_text()) != clean(" ".join([a.desc, *a.tags]))):
        raise Stop("标题、简介或话题回读不符，请人工核对")


def set_cover(page, path, expected):
    # 竖横裁切共享一张原图。按可见的「上传封面」区域找输入框，避免依赖全页下标。
    portrait = """() => {
        const box = [...document.querySelectorAll('div[class*="coverControl-"]')]
            .find(e => /竖封面3:4/.test(e.innerText.replace(/\\s/g, '')));
        const img = box?.querySelector('img');
        return img?.complete && img.naturalWidth ? img.currentSrc : '';
    }"""
    before = page.evaluate(portrait)
    page.get_by_text("设置封面", exact=True).click()
    page.get_by_text("选择封面", exact=True).filter(visible=True).first.click()
    upload = page.wait_for_function(r"""() => {
        const inputs = [...document.querySelectorAll('input[type=file]')].filter(e => {
            const box = e.parentElement?.parentElement;
            return box?.offsetWidth && box.innerText.includes('上传封面') &&
                !e.disabled && !e.files.length && !/video/i.test(e.accept);
        });
        return inputs.length === 1 && inputs[0];
    }""").as_element()
    guard(page, EDITOR, dialog=True)
    unchanged(path)
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
            raise Stop("封面已变化，请在原页核对")
    upload.set_input_files(str(path))
    # 两个选项卡和底部按钮可能重名，只点按钮，不另外上传横图。
    horizontal = page.get_by_role("button", name="设置横封面", exact=True)
    horizontal.click(timeout=30000)
    done = page.get_by_role("button", name="完成", exact=True)
    guard(page, EDITOR, dialog=True)
    done.click(timeout=30000)
    done.wait_for(state="hidden", timeout=30000)
    page.wait_for_function(
        "old => {const src = (" + portrait + ")(); return src && src !== old}",
        arg=before, timeout=30000,
    )


def declare_ai(page):
    # 只在自主声明表单项回读，不接受弹窗选项或简介中的同名文字。
    row = page.get_by_text("自主声明", exact=True).locator(
        "xpath=ancestor::*[normalize-space(.)!='自主声明'][1]"
    )
    def value():
        return re.sub(r"^自主声明[：:]?", "", re.sub(r"\s", "", row.inner_text()))

    if value() == STATEMENT:
        return
    if value() != "请选择自主声明":
        raise Stop("已有其他声明或无法识别声明，请人工核对")
    row.get_by_text("请选择自主声明", exact=True).click()
    box = page.get_by_text("对作品内容添加声明", exact=True).locator(
        "xpath=ancestor::*[not(self::body) and not(self::html) and "
        ".//button[normalize-space(.)='确定'] and contains(., '无需添加自主声明')][1]"
    )
    box.wait_for()
    guard(page, EDITOR, dialog=True)
    box.get_by_text(STATEMENT, exact=True).click()
    option = box.locator("label,[role=radio]").filter(has_text=STATEMENT)
    if option.count():
        page.wait_for_function("""el => el.matches('[aria-checked=true]') ||
            el.querySelector('input:checked,[aria-checked=true]')""", arg=option.first.element_handle())
    guard(page, EDITOR, dialog=True)
    box.get_by_role("button", name="确定", exact=True).click()
    box.wait_for(state="hidden")
    guard(page, EDITOR)
    if value() != STATEMENT:
        raise Stop("自主声明回读失败")


def wait_editor(page, timeout, *, preview=False):
    # 编辑器出现时上传可能还在进行，预览可用也不等于服务器已成功收件。
    state = page.wait_for_function(r"""([title,body,preview]) => {
        if (location.origin !== 'https://creator.douyin.com') return '页面跳转到站外';
        if (!navigator.onLine) return '网络离线';
        if (/\/login(?:\/|$)/.test(location.pathname)) return '请在原窗口登录';
        if (/(?:^|\n)(?:上传失败|视频上传失败|文件格式不支持|网络异常|安全验证|扫码登录)(?:$|\n|[，。！])/.test(document.body.innerText))
            return '出现上传或登录提示，请核对原页';
        if (location.pathname.replace(/\/$/, '') !== '/creator-micro/content/post/video') return false;
        if (!document.querySelector(title) || !document.querySelector(body)) return false;
        if (preview && ![...document.querySelectorAll('video')].some(v =>
            v.readyState >= 2 && isFinite(v.duration) && v.duration > 0)) return false;
        return 'ready';
    }""", arg=[TITLE, BODY, preview], polling=300, timeout=timeout * 1000).json_value()
    if state != "ready":
        raise Stop(state)


def prepare(page, a, expected):
    """在可见的 Playwright 页面中执行，页面由调用者保留。没有发布步骤。"""
    page.set_default_timeout(12000)
    page.set_default_navigation_timeout(60000)
    confirm_account(page, a.title)
    select_video(page, a, expected)
    wait_editor(page, a.timeout)
    report("copy")
    fill_copy(page, a)
    verify_copy(page, a)
    if a.cover:
        report("cover")
        set_cover(page, a.cover, expected[1])
        verify_copy(page, a)
    if a.ai:
        report("ai")
        declare_ai(page)
    tab = page.get_by_text("预览视频", exact=True)
    if tab.count() == 1 and tab.is_visible():
        tab.click()
    wait_editor(page, a.timeout, preview=True)
    verify_copy(page, a)
    report("ready")


def open_browser(pw, root):
    from playwright.sync_api import Error

    for channel in ("chrome", "msedge", "chromium"):
        if (root / ("browser-" + channel)).is_symlink():
            raise Stop("请检查账号浏览器目录")
        try:
            return pw.chromium.launch_persistent_context(
                root / ("browser-" + channel), headless=False, no_viewport=True,
                channel=None if channel == "chromium" else channel,
            )
        except Error as exc:
            if not re.search("not found|doesn't exist|not installed", str(exc), re.I):
                raise Stop("无法启动浏览器，请检查同一配置是否已打开或被占用") from None
    raise Stop("找不到浏览器，请安装 Chrome 或 Edge")


def run(a, expected):
    from playwright.sync_api import Error, TimeoutError, sync_playwright

    root = Path(a.profile)
    unchanged(root)
    with sync_playwright() as pw:
        context = open_browser(pw, root)
        page = next((p for p in context.pages if p.url == "about:blank"), None) or context.new_page()
        try:
            if a.mode == "manage":
                page.goto(BASE + "manage", wait_until="domcontentloaded")
                report("manage")
            else:
                prepare(page, a, expected)
        except Cancelled:
            report("cancelled")
            context.close()
            return
        except (Stop, OSError, Error) as exc:
            reason = "页面等待超时，请核对原窗口" if isinstance(exc, TimeoutError) else "操作中断，请核对原窗口"
            report("error", message=str(exc) if isinstance(exc, Stop) else reason)
        # Never close a partially filled editor just because a selector changed.
        if not page.is_closed():
            try:
                page.wait_for_event("close", timeout=0)
            except Error:
                pass  # The whole browser was closed.
        context.close()


def main():
    a = SimpleNamespace(**json.loads(sys.stdin.readline()))
    expected = None
    if a.mode != "manage":
        a.video = Path(a.video)
        a.cover = Path(a.cover) if a.cover else None
        a.desc = a.description
        a.timeout = 600
        expected = check_files(a)
        report("checked", digest=expected[0])
        if a.mode == "check" or sys.stdin.readline().strip() != "open":
            return
    run(a, expected)


if __name__ == "__main__":
    try:
        main()
    except ImportError:
        report("error", message="请在工作台安装抖音上传助手")
    except Stop as exc:
        report("error", message=str(exc))
    except OSError:
        report("error", message="无法读取本机文件，请核对成片、封面和目录权限")
    except Exception:
        report("error", message="助手中断，请核对浏览器和作品管理")


# SPDX-License-Identifier: MIT
# MIT License
#
# Copyright (c) 2026 CaptainJike
#
# Permission is hereby granted, free of charge, to any person obtaining a copy
# of this software and associated documentation files (the "Software"), to deal
# in the Software without restriction, including without limitation the rights
# to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
# copies of the Software, and to permit persons to whom the Software is
# furnished to do so, subject to the following conditions:
#
# The above copyright notice and this permission notice shall be included in all
# copies or substantial portions of the Software.
#
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
# IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
# FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
# OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.
