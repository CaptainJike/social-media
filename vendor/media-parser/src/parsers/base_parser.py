import json
import random
from configs.general_constants import USER_AGENT_PC
import re
from src.utils.parser_transport import ParserSession
from utils.page import document


def page_value(html, name, *, javascript=False):
    """Read only the first assigned JSON value. Never evaluate page code."""
    if not html:
        return None
    match = re.search(r'window\.' + re.escape(name) + r'\s*=\s*', html)
    if not match:
        return None
    start = match.end()
    try:
        return json.JSONDecoder().raw_decode(html, start)[0]
    except ValueError:
        if not javascript:
            return None
    end = html.find("</script>", start)
    fragment = html[start:end if end >= 0 else None]
    # A few mobile states contain JS placeholders. Leave quoted text unchanged.
    def literal(m):
        if m[0].startswith('"'):
            return m[0]
        return {"Map": "{}", "Set": "[]"}.get(m[1], "null")
    pattern = r'"(?:[^"\\]|\\.)*"|\bundefined\b|new\s+(Map|Set|Date)\s*\([^)]*\)'
    try:
        return json.JSONDecoder().raw_decode(re.sub(pattern, literal, fragment))[0]
    except ValueError:
        return None


class BaseParser:
    MOBILE_UA = (
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) "
        "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 "
        "Mobile/15E148 Safari/604.1"
    )
    USER_AGENT = (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    )

    @staticmethod
    def html_headers(agent, referer=None):
        headers = {
            "User-Agent": agent,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        }
        if referer:
            headers["Referer"] = referer
        return headers

    @staticmethod
    def desktop_headers(referer, *, json_type=False):
        headers = {"User-Agent": random.choice(USER_AGENT_PC), "Referer": referer}
        if json_type:
            headers["Content-Type"] = "application/json; charset=UTF-8"
        return headers

    def fetch(self, url, **options):
        options.setdefault("headers", self.headers)
        options.setdefault("timeout", 10)
        return self.session.get(url, **options)

    def get(self, url=None, *, headers=None, **options):
        response = self.fetch(url or self.real_url, headers=headers or self.headers, **options)
        response.raise_for_status()
        return response

    def get_object(self, url, params=None, *, optional=False, **options):
        try:
            value = self.get(url, params=params, **options).json()
            if isinstance(value, dict):
                return value
        except Exception:
            pass
        return None if optional else {}

    def json_headers(self):
        return {
            "Accept": "application/json, text/plain, */*",
            "Content-Type": "application/json",
            "User-Agent": self.USER_AGENT,
        }

    def post_json(self, url, payload, *, headers=None, timeout=30):
        response = self.session.post(url, headers=headers or self.headers, json=payload, timeout=timeout)
        response.raise_for_status()
        return response.json()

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

    @staticmethod
    def _valid_url(value):
        return isinstance(value, str) and value.startswith(("http://", "https://"))

    @staticmethod
    def _unique(values):
        return list(dict.fromkeys(value for value in values if value))

    def get_image_list(self):
        return self.image_list

    def get_video_list(self):
        return self.video_list

    def fetch_html_content(self, timeout=5):
        try:
            self.html_content = self.get(timeout=timeout).text
            return self.html_content
        except Exception:
            return None

    @staticmethod
    def parse_html_data(html_content, pattern):
        for script in document(html_content).iter("script"):
            match = pattern.search(script.text or "")
            if match:
                return match[1].rstrip(";").replace("undefined", "null")


class TextTitleParser(BaseParser):
    def get_title_content(self):
        return self.title or ""


class LandingPageParser(BaseParser):
    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = self.json_headers()
        self._parse_once()

    def landing_page(self, url):
        return self.get(url, headers={"User-Agent": self.USER_AGENT}, timeout=15)


def strings_in(data):
    """Iterate named JSON strings in document order, including nested arrays."""
    if isinstance(data, dict):
        for key, value in data.items():
            if isinstance(value, str):
                yield key, value
            elif isinstance(value, (dict, list)):
                yield from strings_in(value)
    elif isinstance(data, list):
        for item in data:
            yield from strings_in(item)


def parse_lyrics(source, *, keep_plain=False):
    """保留时间轴，只有支持无时间歌词的来源才接收纯文本行。"""
    if not isinstance(source, str):
        return None
    cues = []
    for raw in source.splitlines():
        line = raw.strip()
        match = re.match(r"\[(\d+):(\d+(?:\.\d+)?)\](.*)", line)
        if match and match[3].strip():
            start = int(match[1]) * 60 + float(match[2])
            cues.append({"start": round(start, 3), "text": match[3].strip()})
        elif keep_plain and line and not line.startswith("["):
            cues.append({"text": line})
    return cues or None
