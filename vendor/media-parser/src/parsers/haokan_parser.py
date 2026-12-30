import re
import json
import random
from urllib.parse import unquote
from src.parsers.base_parser import BaseParser, page_value
from configs.general_constants import USER_AGENT_M


class HaokanParser(BaseParser):
    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = {
            "content-type": "application/json; charset=UTF-8",
            'User-Agent': random.choice(USER_AGENT_M),
            'referer': 'https://haokan.baidu.com/v'
        }
        data = self.fetch_html_data()
        if not isinstance(data, dict) or not data:
            self.title = self.cover_url = ""
            self.author = {}
            return
        inner = data["data"] if isinstance(data.get("data"), dict) else data
        info = inner.get("videoInfo") or inner.get("response")
        info = info if isinstance(info, dict) else {}
        meta = data.get("curVideoMeta") or inner.get("curVideoMeta") or {}
        meta = meta if isinstance(meta, dict) else {}
        self.title = info.get("title") or inner.get("title") or meta.get("title", "")
        cover = (info.get("posterImage") or info.get("poster") or info.get("cover")
                 or inner.get("poster") or meta.get("poster"))
        self.cover_url = cover.replace("\\/", "/") if isinstance(cover, str) else ""
        self.author = self._author(inner, meta)
        self.video_url = self._video_url(info, meta, inner)

    def fetch_html_data(self):
        try:
            resp = self.fetch(self.real_url)
            if resp.status_code == 200:
                self.html_content = resp.content.decode('utf-8', errors='replace')
            else:
                self.html_content = ""
        except Exception:
            self.html_content = ""

        if not self.html_content:
            return None

        for name in ("jsonData", "__PRELOADED_STATE__"):
            data = page_value(self.html_content, name, javascript=name == "__PRELOADED_STATE__")
            if isinstance(data, dict):
                return data

        # Mobile search results may embed an anonymous JSON script.
        for script in re.finditer(r"<script[^>]*>(.*?)</script>", self.html_content, re.S):
            raw = script[1].strip()
            if not raw.startswith("{") or not any(k in raw for k in ('"url"', '"play_url"', '"vid"')):
                continue
            try:
                data = json.loads(raw)
            except ValueError:
                continue
            inner = data["data"] if isinstance(data.get("data"), dict) else data
            if inner.get("url") or inner.get("play_url") or inner.get("videoInfo"):
                return data

    @staticmethod
    def _video_url(info, meta, inner):
        try:
            choices = info.get("clarityArr") or info.get("clarity_arr")
            best = None
            if isinstance(choices, list):
                best = max(
                    (item for item in choices if isinstance(item, dict) and item.get("url")),
                    key=lambda item: int(item.get("rank", 0)),
                    default=None,
                )
            raw = best["url"] if best else info.get("play_url") or info.get("playurl") or info.get("url")
            if not raw:
                legacy = meta.get("clarityUrl")
                if isinstance(legacy, list) and legacy:
                    raw = legacy[-1].get("url")
                raw = raw or meta.get("playurl")
            if not raw:
                raw = inner.get("url")
                if not isinstance(raw, str) or not (".mp4" in raw or "bdstatic" in raw):
                    return None
            url = unquote(raw).replace("\\/", "/")
            return f"https:{url}" if url.startswith("//") else url
        except (TypeError, ValueError, AttributeError):
            return None

    @staticmethod
    def _author(inner_data, cur_meta):
        author = inner_data.get("author") or {}
        if isinstance(author, dict):
            name = author.get("name") or author.get("author_name")
            if name:
                return name
        channel = cur_meta.get("mth")
        return channel.get("author_name") if isinstance(channel, dict) else None
