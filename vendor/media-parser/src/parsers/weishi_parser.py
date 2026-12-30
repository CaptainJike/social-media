import re
import json
import random
from src.parsers.base_parser import BaseParser
from configs.general_constants import USER_AGENT_PC


class WeishiParser(BaseParser):
    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = {
            "content-type": "application/json; charset=UTF-8",
            'User-Agent': random.choice(USER_AGENT_PC),
            'referer': 'https://isee.weishi.qq.com'
        }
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
            self.author = {
                "nickname": poster.get("nick", "未知用户"),
                "avatar": poster.get("avatar", ""),
                "author_id": poster.get("id", ""),
            }
