import json
import re
from urllib.parse import unquote, urljoin

from src.parsers.base_parser import BaseParser


class PipixiaParser(BaseParser):
    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = self.desktop_headers('https://h5.pipix.com/')
        self.page_title = ""
        self.item = {}
        self.data = self.fetch_html_data()
        item = self._get_item()
        self.item = item if isinstance(item, dict) else {}
        video = self.item.get("video")
        self.video = video if isinstance(video, dict) else {}
        self.title = self.page_title or None
        self.description = self.item.get("content") or None
        author = self.item.get("author") or {}
        self.author = author.get("name", "") if isinstance(author, dict) else {}

    def _extract_item_from_html(self, html_text):
        """从 H5 页面中解析注入的 script JSON 数据"""
        if not html_text:
            return None
        for s in re.findall(r'<script[^>]*>(.*?)</script>', html_text, re.DOTALL):
            st = s.strip()
            if any(token in st for token in ('%22ppxItemDetail%22', '%22itemId%22', '%7B%22')):
                st = unquote(st)
            elif 'ppxItemDetail' not in st:
                continue
            try:
                payload = json.loads(st)
                item = payload.get('ppxItemDetail', {}).get('item')
                if item:
                    if not self.page_title:
                        title = payload.get('seoTDK', {}).get('title', '')
                        self.page_title = re.sub(r"\s*-\s*皮皮虾\s*$", "", title).strip() if title else title
                    return item
            except (ValueError, TypeError, AttributeError):
                continue
        return None

    def fetch_html_data(self):
        resp = None
        try:
            resp = self.session.get(
                self.real_url, headers=self.headers, allow_redirects=False, timeout=10
            )
            raw_text = getattr(resp, "text", None)
            self.html_content = raw_text if isinstance(raw_text, str) else ""
        except Exception:
            self.html_content = ""

        if self.html_content:
            self.item = self._extract_item_from_html(self.html_content) or {}
            if not self.page_title:
                self.page_title = self._fetch_page_title(self.html_content)
            if self.item:
                return {"data": {"item": self.item}}

        # 兜底：通过 location / cell_comment API 获取
        location_url = ""
        if resp and hasattr(resp, "headers") and hasattr(resp.headers, "get"):
            location_val = resp.headers.get("location")
            if isinstance(location_val, str):
                location_url = location_val
        if not location_url and resp and isinstance(getattr(resp, "url", None), str):
            location_url = resp.url
        if not location_url:
            location_url = self.real_url
        location_url = urljoin(self.real_url, location_url)
        video_id = location_url.split("?")[0].split("/")[-1]
        if not video_id.isdigit():
            return {}

        req_url = f"https://api.pipix.com/bds/cell/cell_comment/?offset=0&cell_type=1&api_version=1&cell_id={video_id}&ac=wifi&channel=huawei_1319_64&aid=1319&app_name=super"
        try:
            api_resp = self.session.get(req_url, headers=self.headers, timeout=10)
            if hasattr(api_resp, "raise_for_status"):
                api_resp.raise_for_status()
            data = api_resp.json() if hasattr(api_resp, "json") else {}
            cell_comments = data.get("data", {}).get("cell_comments", [])
            if cell_comments:
                self.item = cell_comments[0].get("comment_info", {}).get("item", {})
            if not self.page_title:
                self.page_title = self._fetch_page_title(location_url)
            return data
        except Exception:
            return {}

    def _fetch_page_title(self, target):
        if not target:
            return ""
        if isinstance(target, str) and ("<html" in target.lower() or "<meta" in target.lower()):
            html_text = target
        else:
            try:
                resp = self.session.get(target, headers=self.headers, timeout=10)
                html_text = getattr(resp, "text", "")
            except Exception:
                return ""
        if not isinstance(html_text, str):
            return ""
        match = re.search(
            r'<meta\s+property=["\']og:title["\']\s+content=["\'](.*?)["\']',
            html_text,
            re.IGNORECASE,
        )
        title = match.group(1) if match else ""
        return re.sub(r"\s*-\s*皮皮虾\s*$", "", title).strip()

    def _get_item(self):
        if self.item:
            return self.item
        try:
            item = self.data["data"]["item"]
            if item:
                return item
        except (KeyError, TypeError):
            pass
        try:
            return self.data["data"]["cell_comments"][0]["comment_info"]["item"]
        except (KeyError, TypeError, IndexError):
            return {}

    @staticmethod
    def _url(media):
        if isinstance(media, dict) and media.get("url_list"):
            first = media["url_list"][0]
            if isinstance(first, dict):
                return first.get("url")

    def get_real_video_url(self):
        for key in ("video_download", "video_high", "video_fallback", "video_mid", "video_low"):
            if url := self._url(self.video.get(key)):
                return url

    def get_image_list(self):
        note = self.item.get("note")
        items = note.get("multi_image") if isinstance(note, dict) else None
        return [url for item in items or [] if (url := self._url(item))]

    def get_cover_photo_url(self):
        return self._url(self.item.get("cover")) or self._url(self.video.get("cover_image"))
