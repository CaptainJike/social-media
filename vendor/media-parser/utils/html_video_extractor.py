import re
import json
from html import unescape
from utils.page import document, text

# JSON 字段按优先级匹配，媒体地址另做类型和格式检查。
FIELDS = {
    "title": ("title", "series_title", "video_title", "share_title", "name"),
    "video_url": ("play_url", "video_url", "video_play_url", "url", "mp4_url"),
    "cover_url": ("cover_url", "poster_url", "cover", "image_url", "og:image"),
    "author": ("author", "author_name", "user_name", "nick_name", "nickname"),
}
MEDIA_MARKERS = {
    "video_url": ("http://", "https://", ".mp4", "/tos-cn-"),
    "cover_url": ("http://", "https://"),
}


class HtmlVideoExtractor:
    @classmethod
    def parse_page(cls, html, page=None):
        result = dict.fromkeys(FIELDS)
        if not isinstance(html, str) or not html:
            return result
        cls._read_fields(cls._extract_router_json(html), result)
        if not all(result.get(key) for key in ("title", "cover_url", "video_url")):
            cls._extract_from_meta(page if page is not None else document(html), result)
        for key in MEDIA_MARKERS:
            if result[key]:
                result[key] = cls._clean_url(result[key])
        return result

    @classmethod
    def _read_fields(cls, obj, result):
        if isinstance(obj, dict):
            for field, aliases in FIELDS.items():
                if result[field]:
                    continue
                for name in aliases:
                    value = obj.get(name)
                    if not isinstance(value, str):
                        continue
                    if field in MEDIA_MARKERS:
                        if not any(marker in value for marker in MEDIA_MARKERS[field]):
                            continue
                    else:
                        value = value.strip()
                    if value:
                        result[field] = value
                        break
            obj = obj.values()
        elif not isinstance(obj, list):
            return
        for child in obj:
            if all(result.values()):
                break
            if isinstance(child, (dict, list)):
                cls._read_fields(child, result)

    @staticmethod
    def _extract_router_json(html):
        """从 script 标签提取 window._ROUTER_DATA 或 window._SSR_DATA 对象"""
        patterns = [
            r'window\._ROUTER_DATA\s*=\s*(\{.*?\});\s*</script>',
            r'window\._ROUTER_DATA\s*=\s*(\{.*?\});',
            r'window\._SSR_DATA\s*=\s*(\{.*?\});\s*</script>',
            r'window\._SSR_DATA\s*=\s*(\{.*?\});'
        ]
        for pattern in patterns:
            match = re.search(pattern, html, re.DOTALL)
            if match:
                try:
                    return json.loads(match.group(1))
                except Exception:
                    pass

        # 备选：查找 script 内包含 play_url 的 JSON 对象
        json_matches = re.findall(r'<script[^>]*>\s*(?:var\s+)?(?:window\.\w+\s*=\s*)?(\{.*?\})\s*;?\s*</script>', html, re.DOTALL)
        for jstr in json_matches:
            if 'play_url' in jstr or 'video_url' in jstr or 'series_data' in jstr:
                try:
                    return json.loads(jstr)
                except Exception:
                    continue

        return None

    @staticmethod
    def _extract_from_meta(page, result):
        for tag in page.iter("meta"):
            content = tag.get("content")
            if not content:
                continue
            name = (tag.get("property") or tag.get("name") or "").lower()
            if name in ("og:url", "twitter:player", "video:url"):
                if any(part in content for part in ("mime_type=video", ".mp4", "/tos-cn-", "play")):
                    result["video_url"] = result["video_url"] or content
            elif name in ("og:image", "twitter:image"):
                result["cover_url"] = result["cover_url"] or content
            elif name in ("og:description", "description", "og:title", "twitter:title"):
                result["title"] = result["title"] or content
        if not result["title"]:
            result["title"] = text(page.find(".//title")) or None
        if not result["video_url"]:
            for tag in page.iter("video"):
                if url := tag.get("src") or tag.get("data-src"):
                    result["video_url"] = url
                    break

    @staticmethod
    def _clean_url(url):
        cleaned = url.replace(r'\u002F', '/').replace('\\/', '/')
        cleaned = unescape(cleaned).strip()
        if cleaned.startswith('//'):
            cleaned = 'https:' + cleaned
        return cleaned
