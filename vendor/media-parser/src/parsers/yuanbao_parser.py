import html
import json
import re
from urllib.parse import parse_qs, urlparse

from utils.page import document

from configs.general_constants import USER_AGENT_M
from src.parsers.base_parser import strings_in, BaseParser


class YuanbaoParser(BaseParser):
    """腾讯元宝公开对话、AI 生图和 AI 视频分享解析器。"""

    GENERAL_SHARE_DETAIL_API = "https://yb.tencent.com/api/share/general_share_detail"

    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = self.html_headers(USER_AGENT_M[0])

        self.title = ""
        self._parse()

    def _parse(self):
        if not self.real_url:
            return
        try:
            response = self.get(timeout=15)
            self.real_url = response.url

            page = document(response.text)
            payload = self._load_next_data(page)
            page_props = payload.get("props", {}).get("pageProps", {})
            self._parse_page_props(page_props, page)

            if not self.video_list and not self.image_list:
                detail = self._fetch_standalone_share_detail(page_props)
                if detail:
                    self._parse_share_detail(detail)
        except Exception:
            pass

    @staticmethod
    def _load_next_data(page):
        try:
            return json.loads(page.findtext(".//script[@id='__NEXT_DATA__']", "{}"))
        except (TypeError, json.JSONDecodeError):
            return {}

    def _parse_page_props(self, page_props, page):
        if not isinstance(page_props, dict):
            return

        full_share = page_props.get("fullChatShareData")
        if isinstance(full_share, dict):
            self._parse_chat_share(full_share)

        detail = page_props.get("shareDetailData")
        if isinstance(detail, dict):
            self._parse_share_detail(detail)

        if not isinstance(full_share, dict) and not isinstance(detail, dict):
            self._collect_direct_media(page_props)

        if not self.title:
            self.title = page.findtext(".//title", "").strip()

        self.video_list = self._unique(self.video_list)
        self.image_list = self._unique(self.image_list)

    def _parse_chat_share(self, payload):
        chat = payload.get("chat") or {}
        card = chat.get("shareCardInfo") or {}
        conversations = chat.get("convs") or []

        self.title = self._clean_title(card.get("title"))
        self.author = self._name(chat.get("userInfo"))
        prompt = None
        for part in conversations:
            if not isinstance(part, dict):
                continue
            if part.get("speaker") == "human":
                self.author = self.author or self._name(part.get("role"))
                text = part.get("displayPrompt") or part.get("speech")
                if prompt is None and isinstance(text, str) and text.strip():
                    prompt = self._clean_title(text)
            elif part.get("speaker") == "ai":
                for speech in part.get("speechesV2") or []:
                    extra = speech.get("extra") if isinstance(speech, dict) else None
                    for replace in (extra or {}).get("replaces") or []:
                        if isinstance(replace, dict):
                            for media in replace.get("multimedias") or []:
                                self._collect_multimedia(media)
        self.title = self.title or ("腾讯元宝分享" if prompt is None else prompt)

        card_media_type = str(card.get("imageFrom") or "").lower()
        card_image = self._valid_url(card.get("coverUrl") or card.get("imageUrl"))
        if card_image:
            if "video" in card_media_type:
                self.cover_url = self.cover_url or card_image
            elif not self.image_list:
                self.image_list.append(card_image)
                self.cover_url = self.cover_url or card_image

    def _collect_multimedia(self, media):
        if not isinstance(media, dict):
            return

        media_type = " ".join(
            str(media.get(key) or "").lower()
            for key in ("type", "mediaType", "mimeType", "display")
        )
        is_video = "video" in media_type
        primary = self._first_url(media, "downloadUrl", "url", "resourceUrl", "playUrl", "videoUrl")
        if primary:
            (self.video_list if is_video else self.image_list).append(primary)
        cover = self._first_url(media, "downloadCoverUrl", "cover", "coverUrl", "thumbnailUrl", "previewUrl")
        if cover and (is_video or not self.cover_url):
            self.cover_url = cover

    def _parse_share_detail(self, detail):
        if not isinstance(detail, dict):
            return
        self.title = self.title or self._clean_title(
            detail.get("title") or detail.get("prompt")
        )

        extra = detail.get("extra")
        if isinstance(extra, str):
            try:
                extra = json.loads(extra)
            except json.JSONDecodeError:
                extra = {}
        if isinstance(extra, dict):
            self._collect_direct_media(extra)
        self._collect_direct_media(detail)

        if not self.author:
            self.author = self._name(
                detail.get("userInfo") or detail.get("author") or {}
            )

    def _collect_direct_media(self, data):
        for key, value in strings_in(data):
            key = key.lower()
            url = self._valid_url(value)
            if not url or any(k in key for k in ("avatar", "icon", "logo", "target")):
                continue
            if "video" in key or "playurl" in key:
                self.video_list.append(url)
            elif any(k in key for k in ("cover", "poster", "thumbnail")):
                self.cover_url = self.cover_url or url
            elif key in {"downloadurl", "imageurl", "image_url"}:
                self.image_list.append(url)

    def _fetch_standalone_share_detail(self, page_props):
        path = urlparse(self.real_url).path
        if "/bot/app/share/" not in path:
            return {}

        share_id = page_props.get("shareId") or path.rstrip("/").split("/")[-1]
        user_id = parse_qs(urlparse(self.real_url).query).get("userId", [""])[0]
        if not share_id:
            return {}

        headers = {
            "User-Agent": self.headers["User-Agent"],
            "Accept": "application/json, text/plain, */*",
            "Content-Type": "application/json",
            "Origin": "https://yb.tencent.com",
            "Referer": self.real_url,
            "X-Requested-With": "XMLHttpRequest",
            "x-source": "web",
            "x-verify-flag": "1",
        }

        try:
            response = self.session.post(
                self.GENERAL_SHARE_DETAIL_API,
                headers=headers,
                json={
                    "shareType": "videoWeb",
                    "shareId": share_id,
                    "userId": user_id,
                },
                timeout=10,
            )
            if response.status_code != 200:
                return {}
            payload = response.json()
            return payload if isinstance(payload, dict) and not payload.get("error") else {}
        except Exception:
            return {}

    @staticmethod
    def _name(data):
        if isinstance(data, dict):
            name = data.get("name") or data.get("nickname") or data.get("nick")
            return str(name) if name else None

    @staticmethod
    def _clean_title(value):
        if not isinstance(value, str):
            return ""
        value = html.unescape(value).strip()
        value = re.sub(r"^\[(?:图片|视频)\]\s*", "", value)
        return value

    @staticmethod
    def _valid_url(value):
        if not isinstance(value, str) or not value.startswith(("http://", "https://")):
            return None
        return html.unescape(value).replace("\\u0026", "&")

    @classmethod
    def _first_url(cls, media, *keys):
        for key in keys:
            url = cls._valid_url(media.get(key))
            if url:
                return url
        return None
