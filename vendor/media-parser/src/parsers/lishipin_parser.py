import re
import random
from utils.page import document, first, text
from utils.web_fetcher import UrlParser
from src.parsers.base_parser import BaseParser


class LishipinParser(BaseParser):
    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = self.desktop_headers(self.real_url, json_type=True)
        video_id = UrlParser.get_video_id(real_url)
        params = {"contId": "".join(filter(str.isdigit, video_id)), "mrd": random.random()}
        self.cover_url = ""
        try:
            response = self.fetch("https://www.pearvideo.com/videoStatus.jsp", params=params, timeout=5)
            if response.status_code == 200:
                info = response.json()["videoInfo"]
                self.cover_url = info.get("video_image", "")
                if url := info.get("videos", {}).get("srcUrl"):
                    self.video_url = re.sub(r"\d+-(\d+-hd\.mp4)", f"cont-{video_id}-" + r"\1", url)
        except Exception:
            pass
        page = document(self.fetch_html_content())
        self.title = text(first(page, "summary", tag="div"))
        author = first(page, "thiscat", tag="div")
        self.author = text(first(author, "col-name", tag="div"))
