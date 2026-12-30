import json
import re
from urllib.parse import parse_qs, unquote, urlsplit

from configs.general_constants import USER_AGENT_M
from src.parsers.base_parser import strings_in, TextTitleParser


class QianwenParser(TextTitleParser):
    """通义千问（Qwen）及夸克 AI 生成作品与对话分享解析器。"""

    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = self.html_headers(USER_AGENT_M[0])
        self._parse()


    def _parse(self):
        if not self.real_url:
            return
        page = urlsplit(self.real_url)
        query = parse_qs(page.query)
        share = (query.get("share_id") or query.get("shareId") or [None])[0]
        if not share and (match := re.search(r"/share/chat/([\w-]+)", page.path, re.ASCII)):
            share = match[1]
        if share:
            try:
                response = self.session.post(
                    "https://chat2-api.qianwen.com/api/v1/share/info?pr=qwen&fr=mac",
                    json={"share_id": share, "biz_id": (query.get("biz_id") or query.get("bizId") or ["ai_qwen"])[0]},
                    headers={"User-Agent": USER_AGENT_M[0], "Content-Type": "application/json"},
                    timeout=10,
                )
                payload = response.json() if response.status_code == 200 else {}
                data = payload.get("data") or {}
                if payload.get("code") == 0 and (data.get("session") or data.get("title")):
                    self._extract_from_data(data)
                    if self.image_list or self.video_list or self.video_url:
                        return
            except Exception:
                pass

        body = self.fetch_html_content(10) or ""
        _, marker, tail = body.partition("window.__INITIAL_PROPS__")
        if not marker:
            for field, name in (("title", "title"), ("cover_url", "image")):
                if tag := re.search(fr'<meta property="og:{name}" content="([^"]+)"', body):
                    setattr(self, field, tag[1])
            return
        try:
            raw = json.loads(tail.lstrip(" =").partition("</script>")[0].rstrip().rstrip(";"))
            data = raw.get("initialData", {})
            if isinstance(data, str):
                data = json.loads(unquote(data) if data.startswith("%") else data)
            if isinstance(data, dict):
                self._extract_from_data(data["data"] if isinstance(data.get("data"), dict) else data)
        except (ValueError, TypeError, AttributeError, RecursionError):
            pass

    @staticmethod
    def _prompt(session):
        if session.get("title"):
            return session["title"]
        records = session.get("record_list")
        record = records[0] if isinstance(records, list) and records else None
        if not isinstance(record, dict):
            return None
        query = record.get("query")
        if isinstance(query, str):
            return query
        if isinstance(query, dict):
            return query.get("content") or query.get("text")
        messages = record.get("request_messages")
        message = messages[0] if isinstance(messages, list) and messages else None
        return message.get("content") if isinstance(message, dict) else None

    def _extract_from_data(self, data):
        if not isinstance(data, dict):
            return
        self.title = data.get("title") or data.get("shareSubtitle") or data.get("shareTitle")
        session = data.get("session")
        if not self.title and isinstance(session, dict):
            self.title = self._prompt(session)
        creator = data.get("creator") or (data.get("content") or {}).get("creator")
        if creator and isinstance(creator, dict):
            self.author = creator.get("nick") or ""

        def link(item):
            if isinstance(item, dict):
                return item.get("url") or item.get("downloadUrl")
            return item if isinstance(item, str) else None

        images = data.get("images") or [data.get("image")]
        self.image_list = self._unique(map(link, images))
        play = data.get("playInfo")
        direct = link(play) if isinstance(play, dict) else None
        self.video_list = [direct] if direct else []
        if self.image_list and self.video_list:
            return
        videos, pictures = [], []
        for key, value in strings_in(data):
            if key not in ("url", "downloadUrl", "playUrl") or not value.startswith("http"):
                continue
            url = value.replace("\\u0026", "&")
            path = unquote(urlsplit(url).path).lower()
            if path.endswith((".mov", ".m4v", ".webm")) or "/video/" in path or ".mp4" in path:
                videos.append(url)
            elif path.endswith((".jpeg", ".webp", ".gif")) or ".jpg" in path or ".png" in path:
                pictures.append(url)
        self.video_list = self.video_list or self._unique(videos)
        self.image_list = self.image_list or self._unique(pictures)
