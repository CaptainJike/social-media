import random
import re

from utils.page import document, first, attr, text
from configs.general_constants import USER_AGENT_M
from src.parsers.base_parser import BaseParser


class LvzhouParser(BaseParser):
    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = {
            "User-Agent": random.choice(USER_AGENT_M),
            "Referer": "https://oasis.weibo.cn/",
        }
        html = self.fetch_html_content(timeout=10) or ""
        page = document(html)
        self.video_url = attr(page.find(".//video"), "src")
        self.title = text(first(page, "status-text", "status-title")) or None
        self.image_list = [
            image.get("src") for image in page.iter("img")
            if image.get("src") and any("media" in el.get("class", "").split() for el in image.iterancestors())
        ]
        match = re.search(r"background-image:url\((.*?)\)", html)
        self.cover_url = match[1] if match else next(iter(self.image_list), None)
        self.author = text(first(page, "nickname", within="user"))
