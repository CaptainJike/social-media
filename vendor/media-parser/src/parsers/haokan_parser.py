import re
import json
import random
from urllib.parse import unquote
from src.parsers.base_parser import BaseParser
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
            resp = self.session.get(self.real_url, headers=self.headers, timeout=10)
            if resp.status_code == 200:
                self.html_content = resp.content.decode('utf-8', errors='replace')
            else:
                self.html_content = ""
        except Exception:
            self.html_content = ""

        if not self.html_content:
            return None

        # 1. 优先尝试提取现代百度/好看视频使用的 window.jsonData
        pattern_json_data = re.compile(r'window\.jsonData\s*=\s*(\{.*?\});\s*(?:window\.|\n|<)', re.DOTALL)
        match = pattern_json_data.search(self.html_content)
        if not match:
            pattern_json_data = re.compile(r'window\.jsonData\s*=\s*(\{.*)', re.DOTALL)
            match = pattern_json_data.search(self.html_content)
        if match:
            raw_json = match.group(1).strip()
            if raw_json.endswith(';'):
                raw_json = raw_json[:-1].strip()
            if '</script>' in raw_json:
                raw_json = raw_json.split('</script>')[0].strip().rstrip(';')
            try:
                return json.loads(raw_json)
            except Exception:
                pass

        # 2. 兜底提取旧版 window.__PRELOADED_STATE__
        pattern_preloaded = re.compile(r'window\.__PRELOADED_STATE__\s*=\s*(\{.*\};)', re.DOTALL)
        json_data = BaseParser.parse_html_data(self.html_content, pattern_preloaded)
        if json_data:
            try:
                return json.loads(json_data)
            except ValueError:
                return None

        # 3. 兜底提取百度移动端视频搜索落地页中的 script JSON 数据
        for s in re.findall(r'<script[^>]*>(.*?)</script>', self.html_content, re.DOTALL):
            st = s.strip()
            if st.startswith('{') and st.endswith('}') and ('"url"' in st or '"play_url"' in st or '"vid"' in st):
                try:
                    parsed_obj = json.loads(st)
                    if isinstance(parsed_obj, dict):
                        inner = parsed_obj.get('data') if isinstance(parsed_obj.get('data'), dict) else parsed_obj
                        if inner.get('url') or inner.get('play_url') or inner.get('videoInfo'):
                            return parsed_obj
                except Exception:
                    pass

        return None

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
