import random
from requests import RequestException

from configs.general_constants import USER_AGENT_PC
from src.parsers.base_parser import BaseParser
from utils.web_fetcher import UrlParser


class HuyaParser(BaseParser):
    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = {
            "User-Agent": random.choice(USER_AGENT_PC),
            "Referer": "https://www.huya.com/",
        }
        video_id = UrlParser.get_video_id(self.real_url)
        if not video_id or not str(video_id).isdigit():
            return
        req_url = f"https://liveapi.huya.com/moment/getMomentContent?videoId={video_id}"
        try:
            resp = self.session.get(req_url, headers=self.headers, timeout=10)
            resp.raise_for_status()
            info = resp.json()["data"]["moment"]["videoInfo"]
            self.cover_url = info.get("videoCover")
            self.title = info.get("videoTitle")
            self.video_url = info["definitions"][0]["url"]
        except (RequestException, TypeError, KeyError, IndexError, AttributeError, ValueError):
            return
