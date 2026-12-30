import re
import json
from html import unescape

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
    def parse_page(cls, html):
        result = dict.fromkeys(FIELDS)
        if not isinstance(html, str) or not html:
            return result
        cls._read_fields(cls._extract_router_json(html), result)
        if not all(result.get(key) for key in ("title", "cover_url", "video_url")):
            cls._extract_from_meta(html, result)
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
    def _extract_from_meta(html, result):
        # 匹配 <meta property="..." content="..."> 或 <meta name="..." content="...">
        meta_matches = re.findall(r'<meta\s+[^>]*?(?:name|property)\s*=\s*["\']([^"\']+)["\'][^>]*?content\s*=\s*["\']([^"\']+)["\']', html, re.IGNORECASE)
        meta_matches += [
            (name, content)
            for content, name in re.findall(r'<meta\s+[^>]*?content\s*=\s*["\']([^"\']+)["\'][^>]*?(?:name|property)\s*=\s*["\']([^"\']+)["\']', html, re.IGNORECASE)
        ]

        for name, content in meta_matches:
            name_lower = name.lower()
            content = unescape(content)

            if name_lower in ('og:url', 'twitter:player', 'video:url') and ('mime_type=video' in content or '.mp4' in content or '/tos-cn-' in content or 'play' in content):
                if not result['video_url']:
                    result['video_url'] = content
            elif name_lower in ('og:image', 'twitter:image'):
                if not result['cover_url']:
                    result['cover_url'] = content
            elif name_lower in ('og:description', 'description', 'og:title', 'twitter:title'):
                if not result['title']:
                    result['title'] = content

        # 标签兜底
        if not result['title']:
            title_match = re.search(r'<title>(.*?)</title>', html, re.IGNORECASE | re.DOTALL)
            if title_match:
                result['title'] = unescape(title_match.group(1)).strip()

        # HTML5 <video src="..."> 兜底
        if not result['video_url']:
            video_match = re.search(r'<video[^>]+src=["\']([^"\']+)["\']', html, re.IGNORECASE)
            if video_match:
                result['video_url'] = unescape(video_match.group(1))

    @staticmethod
    def _clean_url(url):
        cleaned = url.replace(r'\u002F', '/').replace('\\/', '/')
        cleaned = unescape(cleaned).strip()
        if cleaned.startswith('//'):
            cleaned = 'https:' + cleaned
        return cleaned
