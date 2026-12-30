from src.parsers.base_parser import BaseParser, page_value


class WeishiParser(BaseParser):
    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = self.desktop_headers('https://isee.weishi.qq.com', json_type=True)
        data = page_value(self.fetch_html_content(), "Vise.initState", javascript=True)
        try:
            feed = data["feedsList"][0]
        except (KeyError, IndexError, TypeError):
            return
        if not isinstance(feed, dict):
            return
        self.video_url = feed.get("videoUrl")
        self.title = feed.get("feedDesc")
        self.cover_url = feed.get("videoCover")
        poster = feed.get("poster", {})
        if isinstance(poster, dict):
            self.author = poster.get("nick", "未知用户")
