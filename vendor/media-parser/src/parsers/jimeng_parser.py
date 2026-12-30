import re
from urllib.parse import parse_qs, urlparse

from src.parsers.base_parser import BaseParser


class JimengParser(BaseParser):
    """解析即梦 AI 视频分享。"""

    API_URL = "https://jimeng.jianying.com/mweb/v1/get_item_info"
    CAMPAIGN_API_URL = (
        "https://jimeng.jianying.com/luckycat/cn/jianying/campaign/v1/dreamina/share/landing_page"
    )
    USER_AGENT = (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/123.0.0.0 Safari/537.36"
    )

    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = self.json_headers()

        self._parse_once()

    def _parse_once(self):
        try:
            target_url = self.real_url
            item_id = self._extract_item_id(target_url)

            # 若为短链或尚未提取到 ID，跟随重定向获取真实落地页长链与页面内容
            if not item_id or "/s/" in target_url:
                response = self.session.get(
                    target_url,
                    headers={"User-Agent": self.USER_AGENT},
                    allow_redirects=True,
                    timeout=15,
                )
                response.raise_for_status()
                target_url = str(response.url) if hasattr(response, "url") and isinstance(response.url, str) else target_url
                if not item_id:
                    item_id = self._extract_item_id(target_url)
                if not item_id and response.text:
                    item_id = self._extract_item_id_from_html(response.text)

            # 1. 若有 item_id，优先请求官方 mweb get_item_info 接口 (信息最全且带多清晰度原画流)
            if item_id:
                try:
                    payload = self.post_json(self.API_URL, {"published_item_id": item_id})
                    if str(payload.get("ret")) == "0":
                        detail = payload.get("data") or {}
                        self.set_media(self._format_data(detail))
                        return

                    # 若提示 itemId 不存在或非社区公开作品，自动降级至 campaign landing_page 接口
                    errmsg = str(payload.get("errmsg") or "")
                    if "itemId not exist" in errmsg or str(payload.get("ret")) in ("2032", "1000"):
                        if self._try_parse_campaign_api(target_url, item_id):
                            return
                except Exception:
                    pass

            # 2. 针对同款/回流/未发布草稿链接尝试调用官方 campaign landing_page 接口
            if any(key in target_url for key in ("reflux", "mproject", "share_token")):
                self._try_parse_campaign_api(target_url, item_id)
        except Exception:
            pass

    def _try_parse_campaign_api(self, url, item_id):
        try:
            parsed = urlparse(url)
            qs = parse_qs(parsed.query)
            query_params = {k: v[0] for k, v in qs.items() if v}
            sec_uid = query_params.get("share_sec_uid") or query_params.get("author_id")

            headers = {**self.headers, "appid": "581595"}
            payload = {
                "query_params": query_params,
            }
            if item_id:
                payload["item_id"] = str(item_id)
            if sec_uid:
                payload["sec_uid"] = str(sec_uid)

            res_json = self.post_json(self.CAMPAIGN_API_URL, payload, headers=headers)
            if res_json.get("err_no") != 0 or not res_json.get("data"):
                if item_id and query_params:
                    payload.pop("item_id")
                    res_json = self.post_json(self.CAMPAIGN_API_URL, payload, headers=headers)

            if res_json.get("err_no") == 0 and res_json.get("data"):
                formatted = self._format_campaign_data(res_json["data"])
                if formatted.get("video_url") or formatted.get("image_list"):
                    self.set_media(formatted)
                    return True
        except Exception:
            pass
        return False

    @classmethod
    def _format_data(cls, detail):
        common = detail.get("common_attr") or {}
        author = detail.get("author") or {}
        video = detail.get("video") or {}
        origin_video = video.get("origin_video") or {}
        transcoded = video.get("transcoded_video") or {}

        source = transcoded.get("origin")
        primary_video = source.get("video_url") if isinstance(source, dict) else None
        primary_video = primary_video or origin_video.get("video_url") or cls._best_transcoded_url(transcoded)
        cover_url = (
            _preferred(common.get("cover_url_map"), ("4096", "2400", "1080", "720", "480", "360", "original"))
            or common.get("cover_url") or video.get("cover_url")
        )
        images = detail.get("image_infos") or detail.get("image_list") or detail.get("images")
        image_list = _images(images, None if primary_video else cover_url, variants=True)
        primary_video = cls._sanitize_video_url(primary_video)
        video_list = []
        if primary_video:
            video_list.append(primary_video)
        if isinstance(transcoded, dict):
            for item in transcoded.values():
                if isinstance(item, dict) and item.get("video_url"):
                    u = cls._sanitize_video_url(item["video_url"])
                    if u and u not in video_list:
                        video_list.append(u)

        return {
            "title": common.get("title") or None,
            "desc": common.get("description") or None,
            "video_url": primary_video,
            "video_list": video_list,
            "cover_url": cover_url,
            "author": author.get("name") or "",
            "image_list": image_list,
        }

    @classmethod
    def _format_campaign_data(cls, data):
        page_info = data.get("page_info") or {}
        creation = page_info.get("creation") or {}
        meta = creation.get("metadata") or {}
        user_info = page_info.get("user_info") or creation.get("author") or {}

        raw_video = meta.get("video_url") or creation.get("video_url")
        download_info = meta.get("download_info")
        if not isinstance(download_info, dict):
            download_info = {}
        candidates = (download_info.get("watermark_ending_url"), raw_video, download_info.get("url"))
        video_list = list(dict.fromkeys(
            cls._sanitize_video_url(url) for url in candidates if isinstance(url, str) and url.startswith("http")
        ))
        primary_video = next(iter(video_list), None)
        cover_url = meta.get("cover_url") or creation.get("cover_url") or page_info.get("cover_url")
        images = creation.get("image_list") or meta.get("image_list") or creation.get("images")
        image_list = _images(images, None if primary_video else cover_url)
        title = meta.get("title") or creation.get("prompt") or page_info.get("title") or None
        desc = meta.get("description") or creation.get("desc") or page_info.get("desc") or None

        author_name = user_info.get("name") or user_info.get("nickname") or ""

        return {
            "title": title,
            "desc": desc,
            "video_url": primary_video,
            "video_list": video_list,
            "cover_url": cover_url,
            "author": author_name,
            "image_list": image_list,
        }

    @staticmethod
    def _sanitize_video_url(url):
        if not url or not isinstance(url, str):
            return url
        # 彻底移除各类 lr 水印参数
        url = re.sub(r'&lr=[^&]+', '', url)
        url = re.sub(r'\?lr=[^&]+&', '?', url)
        url = re.sub(r'\?lr=[^&]+$', '', url)
        # 将各类 cd 控制参数中的水印位(第三位) 由 1 强制置为 0 (如 cd=0|0|1|0 -> cd=0|0|0|0 或 cd=0%7C0%7C1%7C3 -> cd=0%7C0%7C0%7C3)
        url = re.sub(r'cd=0(%7C|\|)0(%7C|\|)1(%7C|\|)(\d+)', r'cd=0\g<1>0\g<2>0\g<3>\g<4>', url)
        return url

    @staticmethod
    def _best_transcoded_url(transcoded):
        if not isinstance(transcoded, dict):
            return None
        candidates = []
        for item in transcoded.values():
            if not isinstance(item, dict) or not item.get("video_url"):
                continue
            score = (
                int(item.get("width") or 0) * int(item.get("height") or 0),
                int(item.get("br") or item.get("bitrate") or 0),
            )
            candidates.append((score, item["video_url"]))
        return max(candidates, default=(None, None))[1]

    @staticmethod
    def _extract_item_id(url):
        if not url or not isinstance(url, str):
            return None
        parsed = urlparse(url)
        query = parse_qs(parsed.query)
        for key in ("published_item_id", "item_id", "id", "work_id", "feed_id", "projectId"):
            value = query.get(key, [None])[0]
            if value and value.isdigit():
                return value

        path_parts = [part for part in parsed.path.split("/") if part]
        for part in reversed(path_parts):
            if part.isdigit() and len(part) >= 10:
                return part
        return None

    @staticmethod
    def _extract_item_id_from_html(html_text):
        if not html_text or not isinstance(html_text, str):
            return None
        for key in ("published_item_id", "item_id", "itemId", "work_id", "feed_id", "id"):
            digits = r"(\d{15,25})" if key == "id" else r"(\d{10,25})"
            match = re.search(rf"""["']{key}["']\s*:\s*["']?""" + digits, html_text)
            if match:
                return match.group(1)
        return None


def _preferred(urls, order):
    if isinstance(urls, dict):
        for quality in order:
            if urls.get(quality):
                return urls[quality]
        return next((u for u in urls.values() if u), None)


def _images(items, fallback, *, variants=False):
    images = {}
    for item in items if isinstance(items, list) else ():
        if isinstance(item, str) and item.startswith("http"):
            url = item
        elif isinstance(item, dict):
            url = None
            if variants:
                choices = item.get("image_url_map") or item.get("cover_url_map")
                url = _preferred(choices, ("original", "4096", "2400", "1080", "720"))
            url = url or item.get("image_url") or item.get("url") or item.get("origin_url")
            if variants and not url:
                url = item.get("main_url")
        else:
            continue
        if url:
            images[url] = None
    if not images and fallback:
        return [fallback]
    return list(images)
