import re
import json
from src.parsers.base_parser import BaseParser


class WeishiParser(BaseParser):
    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = self.desktop_headers('https://isee.weishi.qq.com', json_type=True)
        pattern = re.compile(r'window\.Vise\.initState\s*=\s*(\{.*\};)', re.DOTALL)
        raw = self.parse_html_data(self.fetch_html_content(), pattern)
        if not raw:
            return
        try:
            feed = json.loads(raw)["feedsList"][0]
        except (KeyError, IndexError, TypeError, json.JSONDecodeError):
            return
        if not isinstance(feed, dict):
            return
        self.video_url = feed.get("videoUrl")
        self.title = feed.get("feedDesc")
        self.cover_url = feed.get("videoCover")
        poster = feed.get("poster", {})
        if isinstance(poster, dict):
            self.author = poster.get("nick", "未知用户")
