from src.utils.parser_transport import ParserSession
from bs4 import BeautifulSoup


class BaseParser:
    def __init__(self, real_url):
        self.real_url = real_url
        self.headers = None
        self.html_content = None
        self.session = ParserSession()
        self.terminal_error = None
        self.title = self.author = self.description = None
        self.cover_url = self.audio_url = self.video_url = self.subtitles = None
        self.video_list = []
        self.image_list = []

    def set_media(self, media):
        """将已按工作台格式整理的字段转为标准属性，忽略站点的其他字段。"""
        self.title = media.get("title") or None
        self.description = media.get("desc") or None
        self.author = media.get("author")
        self.cover_url = media.get("cover_url")
        self.audio_url = media.get("audio_url")
        self.video_url = media.get("video_url")
        self.video_list = media.get("video_list") or []
        self.image_list = media.get("image_list") or []

    def get_real_video_url(self):
        return self.video_url

    def get_title_content(self):
        return self.title

    def get_description(self):
        return self.description

    def get_cover_photo_url(self):
        return self.cover_url

    def get_author_info(self):
        return self.author

    def get_audio_url(self):
        return self.audio_url

    def get_subtitles(self):
        return self.subtitles

    def get_image_list(self):
        return self.image_list

    def get_video_list(self):
        return self.video_list

    def fetch_html_content(self):
        try:
            resp = self.session.get(self.real_url, headers=self.headers, timeout=5)
            resp.raise_for_status()
            self.html_content = resp.text
            return self.html_content
        except Exception:
            return None

    @staticmethod
    def parse_html_data(html_content, pattern):
        page_obj = BeautifulSoup(html_content, 'lxml')
        script_tags = page_obj.find_all('script')
        for script in script_tags:
            if script.string:
                match = pattern.search(script.string)
                if match:
                    json_data = match.group(1)
                    json_data = json_data.rstrip(';')  # 部分需要去除分号
                    json_data = json_data.replace('undefined', 'null')  # 小红书需要这步骤
                    return json_data
