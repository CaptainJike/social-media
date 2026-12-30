"""小云雀AI (xiaoyunque.jianying.com) 分享解析器。"""

from urllib.parse import parse_qs, urlparse

from src.parsers.base_parser import BaseParser


class XiaoyunqueParser(BaseParser):
    """通过小云雀官方接口解析 xiaoyunque.jianying.com 分享链接。"""

    API_URL = "https://xiaoyunque.jianying.com/luckycat/cn/jianying/campaign/v1/pippit/share/landing_page"

    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = self.json_headers()
        self._parse_once()

    def _parse_once(self):
        try:
            url = self.real_url
            parsed = urlparse(url)
            qdict = {k: v[0] for k, v in parse_qs(parsed.query).items()}

            if not qdict and "/s/" in parsed.path:
                target_fetch_url = url if url.endswith('/') else f"{url}/"
                response = self.session.get(
                    target_fetch_url,
                    headers={"User-Agent": self.USER_AGENT},
                    allow_redirects=True,
                    timeout=15,
                )
                response.raise_for_status()
                parsed = urlparse(response.url)
                qdict = {k: v[0] for k, v in parse_qs(parsed.query).items()}

            if not qdict:
                return

            # 公开免登录 H5 landing_page 接口
            payload = self.post_json(self.API_URL, {"query_params": qdict})
            if payload.get("err_no") != 0:
                raise ValueError(payload.get("err_tips") or "小云雀接口返回解析失败")

            self.set_media(self._format_data(payload.get("data") or {}))
        except Exception:
            pass

    @staticmethod
    def _format_data(data):
        page_info = data.get("page_info") or {}

        # 寻找命中的有效页面节点（兼容 generate_page, inspiration_page, template_page, gugu_page 等）
        target_page = {}
        for key in ("generate_page", "inspiration_page", "template_page", "share_page", "gugu_page"):
            if isinstance(page_info.get(key), dict):
                target_page = page_info[key]
                break
        if not target_page:
            for val in page_info.values():
                if isinstance(val, dict) and ("item_info" in val or "user_info" in val or "item_list" in val):
                    target_page = val
                    break

        item_list = target_page.get("item_list")
        if isinstance(item_list, list) and item_list:
            curr_idx = target_page.get("current_index")
            if not isinstance(curr_idx, int) or curr_idx < 0 or curr_idx >= len(item_list):
                curr_idx = 0
            item_info = item_list[curr_idx]
            user_info = item_info.get("author_info") or item_info.get("user_info") or target_page.get("user_info") or {}
        else:
            user_info = target_page.get("user_info") or target_page.get("author_info") or {}
            item_info = target_page.get("item_info") or {}

        images = item_info.get("image_info") or item_info.get("images")
        image_list = _urls(images, ("image_url", "url"))

        videos = item_info.get("video_info") or item_info.get("video")
        # 单条对象和列表的推荐播放地址优先级不同。
        keys = ("main_url", "video_url", "url") if isinstance(videos, dict) else ("video_url", "main_url", "url")
        video_list = list(dict.fromkeys(_urls(videos, keys)))
        raw = item_info.get("video_url") or item_info.get("video_play_url")
        if raw and raw not in video_list:
            video_list.insert(0, raw)

        cover_url = _cover(item_info)
        if not cover_url:
            for video in _items(videos):
                if isinstance(video, dict) and (cover_url := _cover(video)):
                    break
        author = user_info.get("nick_name") or user_info.get("nickname") or ""

        return {
            "title": item_info.get("title") or None,
            "desc": item_info.get("desc") or None,
            "video_url": next(iter(video_list), None),
            "video_list": video_list,
            "cover_url": cover_url,
            "author": author,
            "image_list": image_list,
        }


def _items(value):
    if isinstance(value, dict):
        return [value]
    return value if isinstance(value, list) else []


def _urls(value, keys):
    urls = []
    for item in _items(value):
        if isinstance(item, str):
            urls.append(item)
        elif isinstance(item, dict):
            for key in keys:
                if item.get(key):
                    urls.append(item[key])
                    break
    return urls


def _cover(item):
    return item.get("cover_url") or item.get("poster") or item.get("cover")
