from requests import RequestException

from src.parsers.base_parser import BaseParser
from utils.web_fetcher import UrlParser


class HuyaParser(BaseParser):
    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = self.desktop_headers('https://www.huya.com/')
        video_id = UrlParser.get_video_id(self.real_url)
        if not video_id or not str(video_id).isdigit():
            return
        req_url = f"https://liveapi.huya.com/moment/getMomentContent?videoId={video_id}"
        try:
            info = self.get(req_url).json()["data"]["moment"]["videoInfo"]
            self.cover_url = info.get("videoCover")
            self.title = info.get("videoTitle")
            self.video_url = info["definitions"][0]["url"]
        except (RequestException, TypeError, KeyError, IndexError, AttributeError, ValueError):
            return
