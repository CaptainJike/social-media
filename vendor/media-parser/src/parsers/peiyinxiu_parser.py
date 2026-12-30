"""配音秀作品分享页解析器。"""

import html
import re

from utils.page import document, first, attr, meta, text

from src.parsers.base_parser import BaseParser


class PeiyinxiuParser(BaseParser):
    """解析配音秀公开作品页中的原始 MP4 与作品元数据。"""


    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = {"User-Agent": self.MOBILE_UA, "Referer": "https://www.peiyinxiu.com/"}
        if not self.fetch_html_content(timeout=10):
            return
        page = document(self.html_content)
        title = first(page, "filmName")
        self.title = attr(title, "data-title") or text(title) or meta(page, "og:title") or ""
        self.author = text(first(page, tag="span", within="athorName")).lstrip("@")
        video = self._script_value("filmurl")
        self.video_list = [video] if video else []
        self.cover_url = self._script_value("filmimg") or meta(page, "og:image")

    def _script_value(self, key):
        match = re.search(
            rf"\b{key}\s*:\s*['\"]([^'\"]+)['\"]", self.html_content or "", re.I
        )
        return self._absolute_url(html.unescape(match.group(1))) if match else None

    @staticmethod
    def _absolute_url(url):
        if not isinstance(url, str) or not url:
            return None
        if url.startswith("//"):
            return f"https:{url}"
        return url if url.startswith(("http://", "https://")) else None
