import re
from urllib.parse import parse_qs, urlparse
from configs.general_constants import USER_AGENT_M
from src.parsers.base_parser import TextTitleParser


class ButterflyAIParser(TextTitleParser):
    """星绘 AI (ButterflyAI / 字节跳动豆包家族) 解析器，支持无水印原画图集与视频生成作品提取。"""

    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = {
            "User-Agent": USER_AGENT_M[0],
            "Referer": "https://www.butterflyai.cn/",
            "Accept": "application/json, text/plain, */*",
        }
        self.title = ""
        self._parse()

    def _parse(self):
        if not self.real_url:
            return

        def fields(url):
            query = parse_qs(urlparse(url).query)
            return ((query.get("share_code") or query.get("share_token") or [""])[0],
                    (query.get("share_id") or query.get("share_record_id") or [""])[0])

        token, record = fields(self.real_url)
        if not token and re.search(r"/s/[\w-]+", urlparse(self.real_url).path, re.ASCII):
            try:
                token, record = fields(self.fetch(self.real_url, allow_redirects=True, timeout=5).url)
            except Exception:
                pass
        if not token and not record:
            return

        api_url = "https://www.butterflyai.cn/butterfly/community/v1/share/record/get?aid=564650"
        try:
            data = self.post_json(api_url, {
                "share_record_id": record, "from_h5": True, "share_token": token,
                "extra_params": {"aid": "564650", "app_name": "星绘"},
            }, timeout=5)
        except Exception:
            return

        status_info = data.get("status_info") or {}
        status_code = status_info.get("status_code", data.get("status_code", 0))
        if status_code != 0:
            return

        share_record = data.get("share_record") or {}
        artwork = share_record.get("artwork") or {}
        creator = share_record.get("creator") or {}

        # 提取标题与生成 Prompt
        self.title = (artwork.get("title") or share_record.get("show_info", {}).get("effect_title") or "").strip()
        self.description = (artwork.get("description") or share_record.get("prompt") or "").strip() or None
        if not self.title and share_record.get("effect_list"):
            first_eff = share_record["effect_list"][0]
            self.title = (
                first_eff.get("name")
                or first_eff.get("show_info", {}).get("effect_title")
                or ""
            ).strip()

        self.author = creator.get("screen_name") or creator.get("nickname") or creator.get("name")
        video = share_record.get("rendering_video") or {}
        self.cover_url = artwork.get("cover_image_url") or artwork.get("cover_url") or video.get("cover_image_url")
        videos = [video]
        images = []
        for item in artwork.get("resource_list") or []:
            if isinstance(item, dict):
                videos.extend((item.get("video_resource") or {}).get("rendering_videos") or [])
                images.extend((item.get("image_resource") or {}).get("rendering_images") or [])
        images.extend(share_record.get("rendering_images") or [])
        for item in videos:
            if isinstance(item, dict):
                self.video_url = item.get("video_url") or item.get("download_url")
                if self.video_url:
                    break
        self.image_list = self._unique(
            img.get("no_wm_download_url") or img.get("download_url") or img.get("image_url")
            for img in images if isinstance(img, dict)
        )
