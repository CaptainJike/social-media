import random
from requests import RequestException
from utils.web_fetcher import UrlParser
from src.parsers.base_parser import BaseParser
from configs.general_constants import USER_AGENT_PC


class PipigaoxiaoParser(BaseParser):
    def __init__(self, url):
        super().__init__(url)
        self.headers = {
            "content-type": "application/json; charset=UTF-8",
            'User-Agent': random.choice(USER_AGENT_PC),
            'referer': self.real_url
        }
        params = {"mid": "null", "pid": int(UrlParser.get_video_id(url)), "type": "post"}
        try:
            response = self.session.post(
                "https://h5.pipigx.com/ppapi/share/fetch_content",
                json=params, headers=self.headers, timeout=5,
            )
            if response.status_code != 200:
                return
            data = response.json().get("data", {})
        except (RequestException, ValueError, AttributeError):
            return
        if not isinstance(data, dict):
            return
        post = data.get("post") or {}
        if not isinstance(post, dict):
            return
        self.description = post.get("content") or None
        self.author = self._author(data.get("user", {}), post)
        imgs = post.get("imgs")
        if isinstance(imgs, list) and imgs:
            self.image_list = self._images(imgs)
            if isinstance(imgs[0], dict):
                first = imgs[0].get("id")
                self.cover_url = f"https://file.ippzone.com/img/view/id/{first}"
                videos = post.get("videos")
                if isinstance(videos, dict) and isinstance(videos.get(str(first)), dict):
                    self.video_url = videos[str(first)].get("url")

    def get_cover_photo_url(self):
        return self.cover_url or ""

    def get_author_info(self):
        return self.author or {}

    @staticmethod
    def _images(imgs):
        try:
            image_list = []
            for img in imgs:
                if not isinstance(img, dict) or img.get('video'):
                    continue

                # 优先原图，其次 540/360 压缩图，最后回落到按图片 ID 拼的地址
                urls = img.get('urls') or {}
                candidates = []
                for key in ('origin', '540', '360'):
                    variant = urls.get(key) or {}
                    candidates.extend(variant.get('urls') or [])
                url = next((u for u in candidates if u), None)
                if not url and img.get('id'):
                    url = f"https://file.ippzone.com/img/view/id/{img['id']}"
                if url:
                    image_list.append(url)
            return image_list
        except Exception:
            return []

    @staticmethod
    def _author(user, post):
        if not isinstance(user, dict):
            return {}
        avatar = user.get("avatar", "")
        if avatar and str(avatar).isdigit():
            avatar = f"https://file.ippzone.com/img/view/id/{avatar}"
        return {
            "nickname": user.get("name", ""),
            "author_id": str(user.get("mid") or post.get("mid", "")),
            "avatar": str(avatar),
        }
