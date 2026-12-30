import re
import json
import random
from src.parsers.base_parser import BaseParser
from configs.general_constants import USER_AGENT_PC


class AcfunParser(BaseParser):
    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = {
            'User-Agent': random.choice(USER_AGENT_PC),
        }
        self.post_data = self._fetch_post_data()

    def _fetch_post_data(self):
        try:
            resp = self.session.get(self.real_url, headers=self.headers, timeout=10)
            if resp.status_code == 200:
                # Find window.pageInfo
                match = re.search(r'window\.pageInfo\s*=\s*(?:window\.videoInfo\s*=\s*)?({.*?});', resp.text)
                if match:
                    json_data = json.loads(match.group(1))
                    return json_data
        except Exception:
            pass

        return {}

    def get_real_video_url(self):
        try:
            js_info = self.post_data.get('currentVideoInfo', {})
            ksPlayJson = js_info.get('ksPlayJson')
            if ksPlayJson:
                play_data = json.loads(ksPlayJson)
                adaptationSet = play_data.get('adaptationSet', [])
                if adaptationSet and isinstance(adaptationSet, list):
                     representation = adaptationSet[0].get('representation', [])
                     if representation and isinstance(representation, list):
                          # AcFun uses m3u8 for HLS streaming instead of direct MP4 sometimes,
                          # but `url` provides the manifest format which we can return.
                          url = representation[0].get('url')
                          return url
        except Exception:
            pass

        return None

    def get_title_content(self):
        return self.post_data.get('title', '')

    def get_cover_photo_url(self):
        return self.post_data.get('coverUrl', None)

    def get_author_info(self):
        try:
            author = self.post_data.get('user', {})
            if author:
                return {
                    "nickname": author.get('name', ''),
                    "author_id": str(author.get('id', '')),
                    "avatar": author.get('headUrl', '')
                }
        except:
             pass
        return None
