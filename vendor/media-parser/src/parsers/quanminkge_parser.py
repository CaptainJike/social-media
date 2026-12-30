import json
import random
import re
from urllib.parse import parse_qs, urlparse
from src.parsers.base_parser import BaseParser
from configs.general_constants import USER_AGENT_PC


class QuanminkgeParser(BaseParser):
    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = {
            "User-Agent": random.choice(USER_AGENT_PC),
            "Referer": "https://kg.qq.com/",
        }
        video_id = parse_qs(urlparse(self.real_url).query).get("s", [None])[0]
        if not video_id:
            return
        req_url = f"https://kg.qq.com/node/play?s={video_id}"
        try:
            resp = self.session.get(req_url, headers=self.headers, timeout=10)
            resp.raise_for_status()
        except Exception:
            return

        pattern = re.compile(r"window\.__DATA__\s*=\s*({.*?})\s*;\s*</script>", re.DOTALL)
        match = pattern.search(resp.text)
        if match:
            try:
                detail = json.loads(match.group(1))["detail"]
                self.video_url = detail.get("playurl_video")
                self.cover_url = detail.get("cover")
                self.title = detail.get("content")
            except (ValueError, KeyError, TypeError, AttributeError):
                return
