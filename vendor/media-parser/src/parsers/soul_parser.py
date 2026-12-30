"""Soul 分享帖解析器。"""

import json
import random
from urllib.parse import parse_qs, urlparse

from configs.general_constants import USER_AGENT_M
from src.parsers.base_parser import BaseParser


class SoulParser(BaseParser):
    """通过 Soul H5 公开接口提取帖子媒体和作者信息。"""

    POST_DETAIL_API = "https://api-h5.soulapp.cn/html/v3/post/detail"
    USER_INFO_API = "https://api-h5.soulapp.cn/html/v2/user/info"
    REQUIRED_PARAMS = ("postIdEcpt", "sign", "signVersion")

    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = {
            "User-Agent": random.choice(USER_AGENT_M),
            "Accept": "application/json, text/plain, */*",
            "Referer": "https://w13.soulsmile.cn/",
            "Origin": "https://w13.soulsmile.cn",
        }
        post = self._data(self.POST_DETAIL_API, self._parse_page_params()).get("post")
        if not isinstance(post, dict):
            self.author = ""
            return
        self.title = post.get("title") or None
        self.description = post.get("content") or None
        author = post.get("authorIdEcpt")
        user = self._data(self.USER_INFO_API, {"userIdEcpt": author}) if author else {}
        self.author = user.get("nickName") or ""
        attachments = post.get("attachments")
        if not isinstance(attachments, list):
            return
        video = None
        for item in attachments:
            if not isinstance(item, dict):
                continue
            if item.get("type") == "VIDEO":
                video = video or item
                continue
            for key in ("fileUrl", "imageUrl", "imageOriginUrl", "pictureUrl"):
                if item.get(key):
                    self.image_list.append(self._normalize_url(item[key]))
                    break
        if video:
            self.video_url = self._normalize_url(video.get("fileUrl"))
            cover = video.get("videoCoverUrl")
            if not cover:
                try:
                    cover = json.loads(video.get("ext") or "{}").get("videoCoverUrl")
                except (TypeError, AttributeError, ValueError):
                    pass
            self.cover_url = self._normalize_url(cover)

    def _data(self, url, params):
        result = self.get_object(url, params, timeout=15)
        data = result.get("data")
        return data if result.get("success") and isinstance(data, dict) else {}

    def _parse_page_params(self):
        parsed = urlparse(self.real_url)
        query_params = parse_qs(parsed.query)
        fragment_params = {}
        if "?" in parsed.fragment:
            fragment_params = parse_qs(parsed.fragment.split("?", 1)[1])

        params = {
            key: (query_params.get(key, [None])[0] or fragment_params.get(key, [None])[0])
            for key in self.REQUIRED_PARAMS
        }
        missing = [key for key, value in params.items() if not value]
        if missing:
            raise ValueError(f"Soul URL 缺少必要参数: {', '.join(missing)}")
        return params

    @staticmethod
    def _normalize_url(url):
        return str(url).replace("\\/", "/") if url else None
