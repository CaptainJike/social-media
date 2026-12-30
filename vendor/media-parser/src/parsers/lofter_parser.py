import re
from utils.page import document, attr, meta
from configs.general_constants import USER_AGENT_M
from src.parsers.base_parser import TextTitleParser, page_value


class LofterParser(TextTitleParser):
    """网易 LOFTER (乐乎) 社区解析器，支持二次元/同人/摄影等原画图集与短视频提取。"""

    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = self.html_headers(USER_AGENT_M[0], "https://www.lofter.com/")
        self.title = ""
        self._parse()

    def _parse(self):
        if not self.real_url:
            return
        html = self.fetch_html_content()
        if not html:
            return

        try:
            parsed_data = page_value(html, "__initialize_data__")
            if parsed_data:
                self._parse_from_init_data(parsed_data)
            else:
                self._fallback_html_parse(html)
        except Exception:
            self._fallback_html_parse(html)

        if self.title:
            self.title = re.sub(r'<[^>]+>', '', self.title).strip()

    def _parse_from_init_data(self, data):
        def images(items, primary, alternate):
            self.image_list.extend(url for item in items if isinstance(item, dict)
                                   and (url := item.get(primary) or item.get(alternate)))

        answer = "answerDetailData" in data
        bundle = (data.get("answerDetailData") if answer else data.get("postData", {}).get("data")) or {}
        blog = bundle.get("blogInfo") or {}
        self.author = blog.get("blogNickName") or blog.get("blogName")
        if answer:
            self.title = bundle.get("barrage") or bundle.get("answer") or ""
            images(bundle.get("images") or [], "orign", "raw")
            return

        post = bundle.get("postData", {}).get("postView") or {}
        self.title = (post.get("title") or post.get("digest") or "").strip()
        video, photo = post.get("videoPostView"), post.get("photoPostView")
        caption = ""
        if isinstance(video, dict):
            info = video.get("videoInfo") or {}
            self.video_url = info.get("originUrl") or info.get("flashurl")
            self.cover_url = info.get("video_img_url") or info.get("video_first_img")
            caption = video.get("caption") or ""
        if photo and isinstance(photo, dict):
            images(photo.get("photoLinks") or [], "raw", "orign")
            first = photo.get("firstImage") or post.get("firstImage")
            if isinstance(first, dict):
                self.cover_url = first.get("raw") or first.get("orign")
            caption = caption or photo.get("caption") or ""
        self.description = re.sub(r'<[^>]+>', '', caption).strip() or None

    def _fallback_html_parse(self, html):
        """备用 HTML 解析（针对老版或未渲染出初始化数据的页面）"""
        page = document(html)
        self.title = (meta(page, "og:title") or page.findtext(".//title", "")).strip()
        self.cover_url = (meta(page, "og:image") or "").strip() or None
        self.video_url = (attr(page.find(".//video"), "src") or "").strip() or None
        if not self.image_list:
            for img in page.iter("img"):
                src = img.get("src") or img.get("data-src")
                if src and "lf127.net" in src and "ava" not in src:
                    self.image_list.append(src)
