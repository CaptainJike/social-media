import re
import json
import random
from urllib.parse import parse_qs, urlparse
from src.parsers.base_parser import BaseParser
from configs.general_constants import USER_AGENT_PC, USER_AGENT_M


ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"

def base62_decode(s):
    res = 0
    for char in s:
        res = res * 62 + ALPHABET.index(char)
    return res

def mid_to_id(mid):
    mid = str(mid)[::-1]
    size = len(mid) // 4 if len(mid) % 4 == 0 else len(mid) // 4 + 1
    res = []
    for i in range(size):
        s = mid[i*4 : (i+1)*4][::-1]
        part = str(base62_decode(s))
        if i != size - 1:
            part = part.zfill(7)
        res.append(part)
    res.reverse()
    return str(int(''.join(res)))

class WeiboParser(BaseParser):
    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = self.desktop_headers('https://weibo.com/')
        self.video_oid = self._extract_video_oid()
        self.numeric_id = self._extract_id()
        self.post_data = self._fetch_post_data()

    def _extract_video_oid(self):
        """提取微博视频页使用的 ``1034:<media_id>`` 或直播 ``1022:<media_id>`` 标识。"""
        if not self.real_url:
            return None

        fid = (parse_qs(urlparse(self.real_url).query).get("fid") or [""])[0]
        if re.fullmatch(r"\d+:[a-zA-Z0-9]+", fid):
            return fid
        if match := re.search(r"/(?:tv/|l/wblive/p/)?show/(\d+:[a-zA-Z0-9]+)", urlparse(self.real_url).path):
            return match.group(1)
        if match := re.search(r"/show/(\d+:[a-zA-Z0-9]+)", self.real_url):
            return match.group(1)
        return None

    def _extract_id(self):
        if self.video_oid:
            return self.video_oid.split(":", 1)[1]
        for pattern in (
            r"weibo\.(?:com|cn)/\d+/([a-zA-Z0-9]+)(?:/|\?|$)",
            r"weibo\.(?:cn|com)/(?:\d+/)?(?:status/|detail/|statuses/show\?id=)([a-zA-Z0-9]+)",
            r"id=(\d+)", r"id=([a-zA-Z0-9]+)", r"/([a-zA-Z0-9]{9})\b",
        ):
            if match := re.search(pattern, self.real_url or ""):
                value = match[1]
                return value if value.isdigit() else mid_to_id(value)

    def _fetch_post_data(self):
        if self.video_oid:
            return self._fetch_video_page_data() or {}

        if not self.numeric_id:
            return {}

        url = f"https://m.weibo.cn/statuses/show?id={self.numeric_id}"
        headers = {
            'User-Agent': random.choice(USER_AGENT_M),
            'Accept': 'application/json, text/plain, */*',
            'MWeibo-Pwa': '1',
            'X-Requested-With': 'XMLHttpRequest',
            'Referer': f'https://m.weibo.cn/detail/{self.numeric_id}'
        }
        try:
            resp = self.session.get(url, headers=headers, timeout=10)
            if resp.status_code == 200:
                data = resp.json()
                if data.get('ok') == 1:
                    return data.get('data', {})
        except Exception:
            pass

        return self._fallback_fetch_ajax()

    @staticmethod
    def _parse_jsonp(text):
        try:
            return json.loads(text[text.index("(") + 1:text.rindex(")")])
        except (ValueError, json.JSONDecodeError):
            return {}

    def _initialize_visitor_session(self):
        """初始化微博公开页所需的临时访客会话。"""
        fingerprint = {
            "os": "1",
            "browser": "Chrome",
            "fonts": "undefined",
            "screenInfo": "1440*900*24",
            "plugins": "",
            "ls": "undefined",
            "wh": "",
            "version": "1.0.0",
            "vendor": "Google Inc.",
            "ua": "Mozilla/5.0",
        }
        headers = {**self.headers, "Referer": "https://weibo.com/"}
        try:
            response = self.session.get(
                "https://passport.weibo.com/visitor/genvisitor",
                params={"cb": "parser_callback", "fp": json.dumps(fingerprint, separators=(",", ":"))},
                headers=headers,
                timeout=10,
            )
            tid = self._parse_jsonp(response.text).get("data", {}).get("tid")
            if not tid:
                return False
            response = self.session.get(
                "https://passport.weibo.com/visitor/visitor",
                params={
                    "a": "incarnate", "t": tid, "w": "2", "c": "095", "gc": "",
                    "cb": "parser_callback", "from": "weibo", "_rand": str(random.random()),
                },
                headers=headers,
                timeout=10,
            )
            return self._parse_jsonp(response.text).get("retcode") == 20000000
        except Exception:
            return False

    def _fetch_video_page_data(self):
        if not self._initialize_visitor_session():
            return {}

        path = urlparse(self.real_url).path
        headers = {
            **self.headers,
            "Referer": self.real_url,
            "PAGE-REFERER": path,
            "Content-Type": "application/x-www-form-urlencoded",
        }
        payload = {"Component_Play_Playinfo": {"oid": self.video_oid}}
        try:
            response = self.session.post(
                "https://weibo.com/tv/api/component",
                data={"data": json.dumps(payload, separators=(",", ":"))},
                headers=headers,
                timeout=10,
            )
            data = response.json()
            if data.get("code") == "100000":
                play_info = data.get("data", {}).get("Component_Play_Playinfo")
                if play_info:
                    return play_info
        except Exception:
            pass

        if self.video_oid and self.video_oid.startswith("1022:"):
            try:
                response = self.session.get(
                    "https://weibo.com/l/!/2/wblive/room/show_pc_live.json",
                    params={"live_id": self.video_oid},
                    headers={**self.headers, "Referer": self.real_url},
                    timeout=10,
                )
                data = response.json()
                if data.get("code") == 100000 and data.get("data"):
                    return data.get("data")
            except Exception:
                pass

        return {}

    def _fallback_fetch_ajax(self):
        url = f"https://m.weibo.cn/detail/{self.numeric_id}"
        headers = {
             'User-Agent': random.choice(USER_AGENT_M),
             'Accept': 'text/html,application/xhtml+xml,application/xml;'
        }
        try:
            resp = self.session.get(url, headers=headers, timeout=10)
            match = re.search(r'\$render_data\s*=\s*\[(.*?)\]\[0\]\s*\|\|', resp.text, re.DOTALL)
            if match:
                data = match.group(1)
                j = json.loads(data)
                return j.get('status', {})
        except Exception:
            pass

        # Fallback to PC Ajax API
        url_pc = f"https://weibo.com/ajax/statuses/show?id={self.numeric_id}"
        headers_pc = {
            'User-Agent': random.choice(USER_AGENT_PC),
            'Referer': 'https://weibo.com/',
        }
        try:
            resp = self.session.get(url_pc, headers=headers_pc, timeout=10)
            if resp.status_code == 200:
                return resp.json()
        except Exception:
            pass

        return {}

    def get_real_video_url(self):
        item = self.post_data
        for key in ("replay_origin_url", "live_origin_hls_url", "live_origin_flv_url"):
            if url := item.get(key):
                return "https:" + url if url.startswith("//") else url
        for url in (item.get("urls") or {}).values():
            if url:
                return "https:" + url if url.startswith("//") else url
        info = (item.get("page_info") or {}).get("media_info") or {}
        for key in ("mp4_hd_url", "mp4_sd_url", "stream_url_hd", "stream_url"):
            if url := info.get(key):
                return url
        for entry in info.get("playback_list") or []:
            if url := (entry.get("play_info") or {}).get("url"):
                return url

    def get_title_content(self):
        return self.post_data.get("title") or None

    def get_description(self):
        for field in ("text_raw", "text", "content", "title"):
            if value := self.post_data.get(field):
                return re.sub(r"<[^>]+>", "", value) or None

    @staticmethod
    def _strip_watermark_url(url):
        if not url or not isinstance(url, str):
            return url
        if url.startswith("//"):
            url = f"https:{url}"
        return re.sub(r'(sinaimg\.cn/)(?:mw\d+|large|bmiddle|thumbnail|thumb\d+|woriginal|orj\d+|wap\d+)(/)', r'\1osj1080\2', url)

    def get_cover_photo_url(self):
        cover = self.post_data.get("cover") or self.post_data.get("cover_image")
        page = self.post_data.get("page_info") or {}
        if not cover and page.get("type") not in ("topic", "search", "place"):
            cover = (page.get("page_pic") or {}).get("url")
        return self._strip_watermark_url(cover)

    def get_image_list(self):
        pics = self.post_data.get("pics") or []
        clips = self.post_data.get("live_photo") or []
        live = clips or any(p.get("type") == "livephoto" or p.get("videoSrc") for p in pics)
        images = []
        for index, pic in enumerate(pics):
            url = self._strip_watermark_url((pic.get("large") or {}).get("url") or pic.get("url"))
            if not url:
                continue
            if live:
                clip = pic.get("videoSrc") or (clips[index] if index < len(clips) else None)
                images.append({"url": url, "live_photo_url": clip or None})
            else:
                images.append(url)
        return images or [
            f"https://wx1.sinaimg.cn/osj1080/{pid}.jpg" for pid in self.post_data.get("pic_ids") or []
        ]

    def get_author_info(self):
        user = self.post_data.get("user") or {}
        return user.get("screen_name") or user.get("screenName") or self.post_data.get("author")
