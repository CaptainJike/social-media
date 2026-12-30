"""知乎问答、文章、视频与 Pin 解析器。"""

import json
from functools import cached_property
import re
from urllib.parse import urlparse

from utils.page import document, meta, text

from configs.general_constants import USER_AGENT_M
from src.parsers.base_parser import BaseParser


class ZhihuParser(BaseParser):
    """通过知乎公开 API 解析问答、文章、zvideo 与 Pin 内容。"""

    API_ROOT = "https://api.zhihu.com"

    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = {"User-Agent": USER_AGENT_M[0], "Referer": "https://www.zhihu.com/"}
        self.content_type, self.content_id = self._extract_content_id()
        self.data = self._fetch_data()

    def _extract_content_id(self):
        path = urlparse(self.real_url).path
        patterns = (
            ("answer", r"question/\d+/answer/(\d+)"),
            ("answer", r"/answer/(\d+)"),
            ("zvideo", r"/zvideo/(\d+)"),
            ("pin", r"/pin/(\d+)"),
            ("article", r"(?:(?:zhuanlan\.)?zhihu\.com/p/|/p/|/article/)(\d+)"),
        )
        for content_type, pattern in patterns:
            match = re.search(pattern, self.real_url if content_type == "article" else path)
            if match:
                return content_type, match.group(1)
        return "", ""

    def _fetch_data(self):
        if not self.content_id:
            return {}
        api_path = {
            "answer": "answers",
            "zvideo": "videos",
            "pin": "pins",
            "article": "articles",
        }.get(self.content_type)
        if not api_path:
            return {}
        try:
            response = self.session.get(
                f"{self.API_ROOT}/{api_path}/{self.content_id}",
                headers=self.headers,
                timeout=15,
            )
            response.raise_for_status()
            data = response.json()
            if isinstance(data, dict) and not data.get("error"):
                return data
        except Exception:
            pass

        return self._fetch_from_html()

    def _fetch_from_html(self):
        try:
            resp = self.session.get(self.real_url, headers=self.headers, timeout=10)
            if resp.status_code != 200 or not resp.text:
                return {}
            html = resp.text
            match = re.search(r'<script id="js-initialData"[^>]*>(.*?)</script>', html, re.DOTALL)
            if match:
                try:
                    state = json.loads(match.group(1)).get("initialState", {})
                    entities = state.get("entities", {})
                    mapping = {
                        "article": "articles",
                        "answer": "answers",
                        "zvideo": "zvideos",
                    }
                    target_key = mapping.get(self.content_type)
                    if target_key and self.content_id in entities.get(target_key, {}):
                        return entities[target_key][self.content_id]
                except Exception:
                    pass

            from lxml.etree import tostring
            page = document(html)
            data = {
                "title": meta(page, "og:title"),
                "title_image": meta(page, "og:image"),
                "excerpt": meta(page, "og:description", "description"),
            }
            for block in page.iter("div"):
                if "RichText" in block.get("class", ""):
                    data["content"] = tostring(block, method="html", encoding="unicode", with_tail=False)
                    break
            return data
        except Exception:
            return {}

    @staticmethod
    def _first_url(value):
        if isinstance(value, str) and value:
            return value
        if isinstance(value, dict):
            return next((value.get(key) for key in ("url", "play_url") if value.get(key)), None)
        if isinstance(value, list):
            for item in value:
                if url := ZhihuParser._first_url(item):
                    return url
        return None

    @staticmethod
    def _playlist_url(playlist):
        if isinstance(playlist, dict):
            candidates = playlist.values()
        elif isinstance(playlist, list):
            candidates = playlist
        else:
            return None
        candidates = [item for item in candidates if isinstance(item, dict)]
        candidates.sort(
            key=lambda item: (int(item.get("bitrate") or 0), int(item.get("width") or 0) * int(item.get("height") or 0)),
            reverse=True,
        )
        return next((item.get("play_url") or item.get("url") for item in candidates if item.get("play_url") or item.get("url")), None)

    def _pin_video(self):
        content = self.data.get("content") or []
        for item in content if isinstance(content, list) else []:
            if isinstance(item, dict) and item.get("type") == "video":
                return item
        return {}

    def get_real_video_url(self):
        direct_url = self._playlist_url(self.data.get("playlist"))
        if direct_url:
            return direct_url
        pin_video = self._pin_video()
        direct_url = self._playlist_url(pin_video.get("playlist"))
        if direct_url:
            return direct_url
        content = self.data.get("content")
        if not isinstance(content, str):
            return None
        lens_match = re.search(r'data-lens-id="(\d+)"', content)
        if lens_match:
            try:
                response = self.session.get(
                    f"https://lens.zhihu.com/api/v4/videos/{lens_match.group(1)}",
                    headers=self.headers,
                    timeout=15,
                )
                response.raise_for_status()
                return self._playlist_url(response.json().get("playlist"))
            except Exception:
                pass
        return None

    def get_title_content(self):
        question = self.data.get("question") or {}
        return question.get("title") or self.data.get("title") or self.data.get("excerpt_title") or None

    def get_description(self):
        excerpt = self.data.get("excerpt") or ""
        if excerpt:
            return excerpt
        return text(self._content, " ") or None

    @cached_property
    def _content(self):
        markup = self.data.get("content_html") or self.data.get("content")
        return document(markup if isinstance(markup, str) else "")

    def get_cover_photo_url(self):
        pin_video = self._pin_video()
        return (
            self._first_url(pin_video.get("thumbnail"))
            or self._first_url(pin_video.get("cover_url"))
            or self._first_url(self.get_image_list())
        )

    def get_image_list(self):
        return self._images

    @cached_property
    def _images(self):
        images = []
        for key in ("title_image", "title_img", "titleImage", "cover_url", "cover", "thumbnail", "image_url", "imageUrl"):
            if cover := self._first_url(self.data.get(key)):
                images.append(cover)
                break

        content = self.data.get("content") or []
        for item in content if isinstance(content, list) else []:
            if isinstance(item, dict) and item.get("type") == "image":
                if url := self._first_url(item.get("url") or item.get("image")):
                    images.append(url)
        content_html = self.data.get("content") or self.data.get("content_html") or ""
        if isinstance(content_html, str):
            page = self._content if content_html == (self.data.get("content_html") or self.data.get("content")) else document(content_html)
            for image in page.iter("img"):
                if url := image.get("data-original") or image.get("data-actualsrc") or image.get("src"):
                    if url.startswith("http"):
                        images.append(url)
        return list(dict.fromkeys(images))

    def get_author_info(self):
        author = self.data.get("author") or {}
        return author.get("name") or author.get("nickname") or ""
