import re
import random
from utils.page import document, first, text
from utils.web_fetcher import UrlParser
from src.parsers.base_parser import BaseParser
from configs.general_constants import USER_AGENT_PC


class LishipinParser(BaseParser):
    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = {
            "content-type": "application/json; charset=UTF-8",
            'User-Agent': random.choice(USER_AGENT_PC),
            'referer': self.real_url
        }
        self.video_id = UrlParser.get_video_id(self.real_url)
        self.data = self.fetch_html_data()
        self.page = document(self.fetch_html_content())

    def fetch_html_data(self):
        jsp_url = "https://www.pearvideo.com/videoStatus.jsp"
        params = {
            "contId": f"{''.join(filter(str.isdigit, self.video_id))}",
            "mrd": random.random()
        }
        try:
            response = self.session.get(jsp_url, params=params, headers=self.headers, timeout=5)
            if response.status_code == 200:
                return response.json()
            else:
                return None
        except Exception:
            return None

    def get_real_video_url(self):
        try:
            if not self.data: return None
            video_url = self.data.get('videoInfo', {}).get('videos', {}).get('srcUrl')
            if not video_url: return None

            new_value = f"cont-{self.video_id}"
            pattern = r'(\d+)-(\d+-hd\.mp4)'
            return re.sub(pattern, new_value + r'-\2', video_url)
        except (KeyError, TypeError):
            return None

    def get_title_content(self):
        return text(first(self.page, "summary", tag="div"))

    def get_cover_photo_url(self):
        try:
            if not self.data: return ""
            return self.data.get('videoInfo', {}).get('video_image', '')
        except Exception:
            return ""

    def get_author_info(self):
        author = first(self.page, "thiscat", tag="div")
        return text(first(author, "col-name", tag="div"))
