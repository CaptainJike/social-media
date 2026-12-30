"""可灵AI 分享作品解析器。"""

import re
from urllib.parse import parse_qs, urlparse

from configs.general_constants import USER_AGENT_M
from src.parsers.base_parser import BaseParser


class KlingParser(BaseParser):
    """通过可灵公开分享接口提取作品媒体信息。"""

    DETAIL_API = "https://klingai-share.kuaishou.com/app/creatives/query"

    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = {
            "User-Agent": USER_AGENT_M[-4],
            "Accept": "application/json, text/plain, */*",
            "Accept-Language": "zh",
            "Referer": "https://klingai-share.kuaishou.com/",
        }
        creative, kind = self._extract_creative()
        params = {"creativeId": creative, "creativeType": kind}
        result = self.get_object(self.DETAIL_API, params, timeout=15) if creative else {}
        data = result.get("data")
        if not (result.get("status") == 200 and result.get("result") == 1 and isinstance(data, dict)):
            data = {}
        self.title = data.get("introduction") or "可灵AI 作品"
        self.video_url = self._resource_url(data.get("resource"))
        self.cover_url = self._resource_url(data.get("cover")) or self._resource_url(data.get("firstFrame"))
        profile = data.get("userProfile")
        self.author = (profile.get("userName") or "") if isinstance(profile, dict) else ""

    def _extract_creative(self):
        text = (self.real_url or "").strip()
        if "://" in text:
            query_params = parse_qs(urlparse(text).query)
            creative_id = (
                query_params.get("creative_id") or query_params.get("work_id") or [""]
            )[0]
            creative_type = (query_params.get("creative_type") or ["WORK"])[0]
            if creative_id:
                return creative_id, creative_type

        match = re.fullmatch(r"\d+", text)
        if match:
            return match.group(), "WORK"
        return "", "WORK"

    @staticmethod
    def _resource_url(value):
        if isinstance(value, dict) and value.get("resource"):
            return str(value["resource"]).replace("\\/", "/")
        return None
