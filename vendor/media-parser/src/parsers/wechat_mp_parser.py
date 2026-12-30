"""微信公众号 (WeChat Official Accounts) 文章图文与媒体解析器。"""

from html import unescape
import re

from utils.page import attr, document, meta, text

from src.parsers.base_parser import BaseParser


class WechatMpParser(BaseParser):
    """通过 SSR 页面结构解析 mp.weixin.qq.com 公众号文章、原画图集与音频。"""


    def __init__(self, real_url):
        super().__init__(real_url)
        self.title = "微信公众号文章"
        self.headers = self.html_headers(self.USER_AGENT)
        html = self.fetch_html_content(timeout=12)
        if not html or "该内容已被发布者删除" in html or "此内容因违规无法查看" in html:
            return
        if "环境异常" in html and ("secitptpage/verify" in html or "完成验证后即可继续访问" in html):
            return

        page = document(html)

        def value(prefix):
            match = re.search(r"(?:" + prefix + r""")['"](.*?)['"]""", html)
            return clean(match[1]) if match else ""

        title = value(r"var msg_title\s*=\s*|msg_title\s*:\s*|title\s*:\s*(?:xml\s*\?\s*getXmlValue\([^)]*\)\s*:\s*)?")
        self.title = (unescape(title) or meta(page, "og:title")
                      or text(page.find(".//h1[@id='activity-name']")) or self.title)
        self.author = (unescape(value(r"var nickname\s*=\s*|nick_name\s*:\s*"))
                       or meta(page, "og:article:author", "author") or text(page.find(".//a[@id='js_name']")))
        self.cover_url = value(r"var msg_cdn_url\s*=\s*|cdn_url\s*:\s*") or meta(page, "og:image")
        article = page.find(".//div[@id='js_content']")
        if article is None:
            article = page
        self.description = text(article, "\n") or None
        images = (img.get("data-src") or img.get("src", "") for img in article.iter("img"))
        self.image_list = list(dict.fromkeys(
            re.sub(r"/(?:640|300|0)\?", "/0?", src)
            for src in images if src.startswith("http") and "qpic.cn" in src
        ))
        if not self.image_list and self.cover_url:
            self.image_list.append(self.cover_url)
        voice = attr(page.find(".//mpvoice"), "voice_encode_fileid")
        if voice:
            self.audio_url = "https://res.wx.qq.com/voice/getvoice?mediaid=" + voice
        self.video_list = videos(html)
        self.video_url = next(iter(self.video_list), None)


def clean(value):
    return value.replace(r"\x26amp;", "&").replace("&amp;", "&")


def video_id(url):
    match = re.search(r"mpvideo\.qpic\.cn/([a-zA-Z0-9_-]+)", url)
    return match[1] if match else url.split("?")[0]


def videos(html):
    # 每组只保存最高质量，评分相同保留首次出现的地址。
    best = {}
    for match in re.finditer(r"""\{[^{}]*?url\s*:\s*['"\x60](https?://mpvideo\.qpic\.cn/[^'"\x60]+)['"\x60][^{}]*?\}""", html):
        def number(key):
            field = re.search(key + r"""\s*:\s*['"\x60]?(\d+)""", match[0])
            return int(field[1]) if field else 0

        url = clean(match[1])
        key = video_id(url)
        score = number("video_quality_level"), number("width") * number("height"), number("filesize")
        if key not in best or best[key][0] < score:
            best[key] = score, url
    if best:
        if "video_page_info" in html and "video_page_infos" not in html and "videoPageInfos" not in html:
            return [max(best.values(), key=lambda item: item[0])[1]]
        return [url for _, url in best.values()]
    direct = {}
    for raw in re.findall(r"""https?://mpvideo\.qpic\.cn/[^\s'"\x60]+""", html):
        url = clean(raw)
        direct.setdefault(video_id(url), url)
    return list(direct.values())
