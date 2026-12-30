import re
import json
from src.parsers.base_parser import BaseParser
from configs.general_constants import USER_AGENT_PC, USER_AGENT_M


class XiaohongshuParser(BaseParser):
    def __init__(self, real_url):
        super().__init__(real_url)
        self.note_data = {}
        self.fetch_and_parse()

    def fetch_and_parse(self):
        # 桌面页优先，遇到访问限制时回退到移动页。
        blocked = ("xiaohongshu.com/404", "undertake_note_error", "xiaohongshu.com/login")
        for ua in (USER_AGENT_PC[0], USER_AGENT_M[0]):
            headers = self.html_headers(ua, "https://www.xiaohongshu.com/")
            try:
                resp = self.session.get(self.real_url, headers=headers, timeout=6)
                if resp.status_code != 200 or any(marker in resp.url for marker in blocked):
                    continue
                self.html_content = resp.text
                note = self._extract_note_from_html(self.html_content)
                if note:
                    self.note_data = note
                    return
                if self.terminal_error:
                    return
            except Exception:
                continue

    def _extract_note_from_html(self, html_content):
        if not html_content:
            return None
        pattern = re.compile(r'window\.__INITIAL_STATE__\s*=\s*(\{.*?\})</script>', re.DOTALL)
        match = pattern.search(html_content)
        if not match:
            pattern = re.compile(r'window\.__INITIAL_STATE__\s*=\s*(\{.*\})', re.DOTALL)
            match = pattern.search(html_content)
        if not match:
            return None

        json_str = match.group(1)
        json_str = re.sub(r'\bundefined\b', 'null', json_str)
        json_str = re.sub(r'new\s+Map\s*\([^)]*\)', '{}', json_str)
        json_str = re.sub(r'new\s+Set\s*\([^)]*\)', '[]', json_str)
        json_str = re.sub(r'new\s+Date\s*\([^)]*\)', 'null', json_str)
        try:
            full_data = json.loads(json_str)
        except json.JSONDecodeError:
            return None

        desktop = full_data.get("note", {})
        mobile = full_data.get("noteData", {})
        if first := desktop.get("firstNoteId"):
            item = desktop.get("noteDetailMap", {}).get(first)
            if isinstance(item, dict) and isinstance(item.get("note"), dict):
                if item["note"]:
                    return item["note"]
                self.terminal_error = {"detail_msg": "该小红书笔记已被作者删除或设置为私密不可见"}
                return None
        return mobile.get("data", {}).get("noteData") or mobile.get("note") or desktop.get("note")

    @staticmethod
    def _clean_image_url(image):
        key = None
        url = image
        if isinstance(image, dict):
            key = image.get("fileId")
            url = image.get("urlDefault") or image.get("url")
            variants = image.get("infoList")
            if not url and not key and isinstance(variants, list) and variants:
                url = variants[-1].get("url") or variants[0].get("url")
        if not key:
            if not isinstance(url, str) or not url:
                return None
            url = url.replace("\\u002F", "/")
            match = re.search(r"/[0-9a-f]{32}/(.+?)(?:!|$)", url)
            if not match:
                return re.sub(r"![^?]*", "", url)
            key = match[1]
        return f"https://sns-img-qc.xhscdn.com/{key}?imageView2/2/w/1920/format/jpg"

    def get_author_info(self):
        user = self.note_data.get('user', {})
        return user.get('nickname') or user.get('nickName', '')

    def _ensure_https(self, url):
        if not url or not isinstance(url, str):
            return url
        url = url.replace("\\u002F", "/")
        if url.startswith("http://"):
            return "https://" + url[7:]
        return url

    def _origin(self, data):
        if not isinstance(data, dict):
            return None
        key = data.get("originVideoKey") or data.get("origin_video_key")
        if not isinstance(key, str) or not key:
            return None
        if key.startswith(("http://", "https://")):
            return self._ensure_https(key)
        return "https://sns-video-bd.xhscdn.com/" + key.lstrip("/")

    def get_real_video_url(self):
        info = self.note_data.get("video")
        if not isinstance(info, dict):
            return None
        if origin := self._origin(info.get("consumer")) or self._origin(info):
            return origin
        if isinstance(info.get("mediaV2"), str):
            try:
                data = json.loads(info["mediaV2"])
                video = data.get("video", {})
                variants = video.get("opaque1", {})
                url = variants.get("hd_screencast_stream") or variants.get("default_screencast_stream")
                if url:
                    return self._ensure_https(url)
                if origin := self._origin(video.get("consumer") or data.get("consumer")):
                    return origin
            except (TypeError, ValueError, AttributeError):
                pass

        streams = (info.get("media") or {}).get("stream") or info.get("stream") or {}
        fallback = None
        for codec in ("h264", "h265", "av1"):
            variants = streams.get(codec)
            if not isinstance(variants, list):
                continue
            for item in variants:
                if not isinstance(item, dict) or not item.get("masterUrl"):
                    continue
                url = self._ensure_https(item["masterUrl"])
                if item.get("streamType") not in (259, 309) or "X264_MP4" in (item.get("streamDesc") or ""):
                    return url
                fallback = fallback or url
        return fallback

    def get_title_content(self):
        return self.note_data.get('title', '') or None

    def get_description(self):
        return self.note_data.get('desc', '') or None

    def get_cover_photo_url(self):
        if cover := self._clean_image_url(self.note_data.get("cover")):
            return cover
        images = self.note_data.get("imageList")
        if isinstance(images, list) and images:
            return self._clean_image_url(images[0])

    def get_image_list(self):
        result = []
        images = self.note_data.get("imageList")
        if not isinstance(images, list):
            return result
        for image in images:
            if not isinstance(image, dict) or not (url := self._clean_image_url(image)):
                continue
            streams = (image.get("stream") or {}).get("h264") if image.get("livePhoto") else None
            if isinstance(streams, list) and streams and (live := streams[0].get("masterUrl")):
                url = {"url": url, "live_photo_url": self._ensure_https(live)}
            result.append(url)
        return result
