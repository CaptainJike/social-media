import random
import re
from urllib.parse import parse_qs, quote, urlparse

from src.parsers.base_parser import BaseParser


class WeChatChannelsParser(BaseParser):
    """解析微信视频号公开分享链接。"""

    FEED_INFO_API = "https://channels.weixin.qq.com/finder-preview/api/feed/get_feed_info"
    SPH_PAGE = "https://channels.weixin.qq.com/finder-preview/pages/sph"
    USER_AGENT = (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"
    )

    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = {"User-Agent": self.USER_AGENT}
        self.title = ""
        try:
            self.set_media(self._parse_public())
        except Exception:
            pass

    def _short_uri(self):
        match = re.search(r"(?:^|/)sph/([A-Za-z0-9]+)", urlparse(self.real_url).path)
        if match:
            return match.group(1)

        parsed = urlparse(self.real_url)
        short_uri = parse_qs(parsed.query).get("id", [""])[0]
        if short_uri:
            return short_uri

        response = self.session.get(self.real_url, headers=self.headers, allow_redirects=True, timeout=15)
        response.raise_for_status()
        short_uri = parse_qs(urlparse(response.url).query).get("id", [""])[0]
        if not short_uri:
            raise ValueError("链接不是可识别的视频号分享链接")
        return short_uri

    def _parse_public(self):
        short_uri = self._short_uri()
        referer = f"{self.SPH_PAGE}?id={quote(short_uri, safe='')}"
        payload = {"baseReq": {"generalToken": ""}, "shortUri": short_uri}
        request_id = f"{random.randrange(16**8):08x}"
        response = self.session.post(
            f"{self.FEED_INFO_API}?_rid={request_id}&_pageUrl={quote(self.SPH_PAGE, safe='')}",
            json=payload,
            headers={
                "Accept": "application/json, text/plain, */*",
                "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
                "Content-Type": "application/json",
                "Origin": "https://channels.weixin.qq.com",
                "Referer": referer,
                "User-Agent": self.USER_AGENT,
            },
            timeout=20,
        )
        response.raise_for_status()
        result = response.json()
        if result.get("errCode") not in (0, None):
            raise RuntimeError(result.get("errMsg") or "视频号接口返回错误")
        data = result.get("data") or {}
        feed = data.get("feedInfo") or {}
        author = data.get("authorInfo") or {}
        video_url = (
            feed.get("videoUrl")
            or (feed.get("h264VideoInfo") or {}).get("videoUrl")
            or (feed.get("h265VideoInfo") or {}).get("videoUrl")
        )
        pic_info = feed.get("picInfo") or []
        image_list = [
            item["url"]
            for item in pic_info
            if isinstance(item, dict) and item.get("url")
        ]
        audio_url = (feed.get("bgmInfo") or {}).get("bgmUrl")

        return {
            "title": feed.get("title") or None,
            "desc": feed.get("description") or None,
            "video_url": video_url,
            "video_list": [video_url] if video_url else [],
            "cover_url": feed.get("coverUrl"),
            "author": {
                "nickname": author.get("nickname") or "",
                "avatar": author.get("headImgUrl") or "",
                "author_id": author.get("id") or "",
            },
            "image_list": image_list,
            "audio_url": audio_url,
        }
