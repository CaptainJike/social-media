from requests import RequestException
import re
import json
import random
from src.parsers.base_parser import BaseParser
from configs.general_constants import USER_AGENT_PC


class AcfunParser(BaseParser):
    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = {"User-Agent": random.choice(USER_AGENT_PC)}
        try:
            resp = self.session.get(real_url, headers=self.headers, timeout=10)
            if resp.status_code != 200:
                return
            match = re.search(r'window\.pageInfo\s*=\s*(?:window\.videoInfo\s*=\s*)?({.*?});', resp.text)
            if not match:
                return
            data = json.loads(match[1])
            self.title = data.get("title")
            self.cover_url = data.get("coverUrl")
            if isinstance(data.get("user"), dict):
                self.author = data["user"].get("name")
            stream = json.loads(data["currentVideoInfo"]["ksPlayJson"])
            self.video_url = stream["adaptationSet"][0]["representation"][0].get("url")
        except (ValueError, KeyError, IndexError, TypeError, AttributeError, RequestException):
            return
