import random
from urllib.parse import parse_qs, urlparse

from src.parsers.base_parser import BaseParser
from configs.general_constants import USER_AGENT_PC

# 最右实况图（动态照片）的动态片段实测 1-3 秒，帖子主视频实测 15 秒以上，用时长区分两者
LIVE_PHOTO_MAX_DURATION = 5

class ZuiyouParser(BaseParser):
    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = {
            "Content-Type": "application/json",
            "User-Agent": random.choice(USER_AGENT_PC),
            "Referer": "https://share.xiaochuankeji.cn/",
        }
        self.author = self.cover_url = ""
        try:
            pid = int(parse_qs(urlparse(real_url).query)["pid"][0])
            payload = self.post_json(
                "https://share.xiaochuankeji.cn/planck/share/post/detail_h5",
                {"h_av": "5.2.13.011", "pid": pid}, timeout=10,
            )
            post = payload["data"]["post"]
        except Exception:
            return
        if not isinstance(post, dict):
            return
        self.description = post.get("content") or None
        member = post.get("member")
        if isinstance(member, dict):
            self.author = member.get("name", "")
        images = post.get("imgs") or []
        videos = post.get("videos") or {}
        if not isinstance(videos, dict):
            videos = {}
        images = [img for img in images if isinstance(img, dict)] if isinstance(images, list) else []
        # Prefer the first image's video, then try the remaining clips in source order.
        first = images[0] if images else {}
        self.cover_url = post.get("cover") or self._extract_image_url(first) or ""
        for video in (videos.get(str(first.get("id"))), *videos.values()):
            if isinstance(video, dict) and video.get("url") and not self._is_live_photo(video):
                self.video_url = video["url"]
                break
        for img in images:
            video = videos.get(str(img.get("id")))
            cover = self._extract_image_url(img)
            if not cover:
                continue
            if video is None:
                self.image_list.append(cover)
            elif self._is_live_photo(video) and video.get("url"):
                self.image_list.append({"url": cover, "live_photo_url": video["url"]})

    def _extract_image_url(self, img_node):
        if not isinstance(img_node, dict):
            return None
        urls_dict = img_node.get("urls")
        if isinstance(urls_dict, dict):
            for key in ("origin", "origin_webp", "540", "540_webp", "360", "360_webp"):
                item = urls_dict.get(key)
                cand = item.get("urls") if isinstance(item, dict) else None
                if cand and isinstance(cand, list):
                    return cand[0]
        return img_node.get("url")

    @staticmethod
    def _is_live_photo(video_info):
        """时长在实况上限内的是实况图的动态片段，不是帖子主视频。"""
        if not isinstance(video_info, dict):
            return False
        duration = video_info.get("dur")
        if not isinstance(duration, (int, float)) or isinstance(duration, bool):
            return False
        return duration <= LIVE_PHOTO_MAX_DURATION
