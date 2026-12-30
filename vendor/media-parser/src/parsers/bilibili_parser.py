import re

import requests

from src.parsers.base_parser import BaseParser


class BilibiliParser(BaseParser):
    """通过 B 站官方 API 获取可直接播放的单文件 MP4 地址及动态内容。"""

    API_VIEW = "https://api.bilibili.com/x/web-interface/view"
    API_PLAYURL = "https://api.bilibili.com/x/player/playurl"
    API_PGC_PLAYURL = "https://api.bilibili.com/pgc/player/web/playurl"
    API_DYNAMIC_DETAIL = "https://api.bilibili.com/x/polymer/web-dynamic/v1/detail"
    API_SEASON_VIEW = "https://api.bilibili.com/pgc/view/web/season"

    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = self.desktop_headers('https://www.bilibili.com/')
        # B站 web-interface/view 接口对浏览器标识在特定网络环境下会返回 412，单独使用客户端标识
        self.view_headers = {
            "User-Agent": "okhttp/4.9.3",
            "Referer": "https://www.bilibili.com/",
        }

        def match(pattern, flags=0):
            found = re.search(pattern, real_url or "", flags)
            return found.group(1) if found else None

        short = r"(?:b23\.tv|bili2233\.cn|bili22\.cn|bili23\.cn|bili33\.cn)"
        self.bvid = match(r"(BV[a-zA-Z0-9]+)")
        self.aid = None if self.bvid else match(rf"(?:/video/av|{short}/av|aid=)(\d+)", re.I)
        self.ep_id = match(rf"(?:bangumi/play/ep|{short}/ep|ep_id=)(\d+)")
        self.season_id = None if self.ep_id else match(rf"(?:bangumi/play/ss|{short}/ss|season_id=)(\d+)")
        self.dynamic_id = None
        if not any((self.bvid, self.aid, self.ep_id, self.season_id)):
            self.dynamic_id = match(r"(?:t\.bilibili\.com/|opus/|dynamic_id=)(\d{17,20})")
        self.dynamic_info = {}
        self.season_info = {}
        self.bangumi_ep_info = {}

        if self.ep_id or self.season_id:
            params = {"ep_id": self.ep_id} if self.ep_id else {"season_id": self.season_id}
            self.season_info = self._api(self.API_SEASON_VIEW, params, field="result")
            if self.season_info:
                all_eps = list(self.season_info.get("episodes", []))
                for sec in self.season_info.get("section", []):
                    all_eps.extend(sec.get("episodes", []))
                if self.ep_id:
                    self.bangumi_ep_info = next((e for e in all_eps if str(e.get("id")) == str(self.ep_id)), {})
                if not self.bangumi_ep_info and all_eps:
                    self.bangumi_ep_info = all_eps[0]
                if self.bangumi_ep_info.get("bvid"):
                    self.bvid = self.bangumi_ep_info.get("bvid")

        if not self.bvid and self.dynamic_id:
            self.dynamic_info = self._fetch_dynamic_info(self.dynamic_id)

        def section(obj, key):
            value = obj.get(key) if isinstance(obj, dict) else None
            return value if isinstance(value, dict) else {}

        self.modules = section(self.dynamic_info, "modules")
        self.dynamic = section(self.modules, "module_dynamic")
        self.major = section(self.dynamic, "major")
        if self.major.get("type") == "MAJOR_TYPE_ARCHIVE":
            self.bvid = section(self.major, "archive").get("bvid") or self.bvid

        self.video_info = self._fetch_video_info() if (self.bvid or self.aid) else {}
        self._play_info_by_cid = {}

    def _api(self, url, params, headers=None, field="data"):
        try:
            result = self.get(url, params=params, headers=headers).json()
            if result.get("code") == 0:
                data = result.get(field)
                if url == self.API_PGC_PLAYURL and not data:
                    data = result.get("data")
                return data if isinstance(data, dict) else {}
        except (requests.RequestException, ValueError, AttributeError):
            pass
        return {}

    def _fetch_dynamic_info(self, dynamic_id):
        headers = {
            "User-Agent": self.USER_AGENT,
            "Referer": "https://t.bilibili.com/",
        }
        return self._api(self.API_DYNAMIC_DETAIL, {"id": dynamic_id}, headers).get("item") or {}

    def _fetch_video_info(self):
        params = {"bvid": self.bvid} if self.bvid else {"aid": self.aid}
        data = self._api(self.API_VIEW, params, self.view_headers)
        if not self.bvid and data.get("bvid"):
            self.bvid = data["bvid"]
        return data

    def _fetch_play_info(self, cid):
        """获取包含音视频的 durl 单文件流，不下载或转封装媒体。"""
        if not cid:
            return {}
        if cid in self._play_info_by_cid:
            return self._play_info_by_cid[cid]

        # 番剧优先使用 PGC，缺少单文件流时仍尝试常规视频接口。
        info = {}
        if self.bangumi_ep_info or self.season_info:
            params = {"otype": "json", "qn": 80, "fnval": 1, "cid": cid}
            if ep_id := self.bangumi_ep_info.get("id") or self.ep_id:
                params["ep_id"] = ep_id
            if self.bvid:
                params["bvid"] = self.bvid
            info = self._api(self.API_PGC_PLAYURL, params, field="result")
        if not info.get("durl"):
            if not self.bvid:
                return {}
            info = self._api(self.API_PLAYURL, {
                "otype": "json", "fnver": 0, "fnval": 3, "player": 3, "qn": 112,
                "bvid": self.bvid, "cid": cid, "platform": "html5", "high_quality": 1,
            })
        if info:
            self._play_info_by_cid[cid] = info
        return info

    def _part_url(self, page):
        parts = self._fetch_play_info(page.get("cid")).get("durl")
        return parts[0].get("url") if parts else None

    def get_image_list(self):
        if opus := self.major.get("opus"):
            items, field = opus.get("pics"), "url"
        else:
            items, field = (self.major.get("draw") or {}).get("items"), "src"
        return [item[field] for item in items or [] if item.get(field)]

    def get_title_content(self):
        episode = self.bangumi_ep_info
        if episode and self.season_info:
            title = " ".join((self.season_info.get("title", ""), episode.get("title", ""),
                              episode.get("long_title", ""))).strip()
            if title:
                return title
        item = self.video_info or self.major.get("opus") or {}
        return item.get("title") or None

    def get_description(self):
        season = self.season_info
        if season or self.video_info:
            return season.get("evaluate") or season.get("subtitle") or self.video_info.get("desc") or None
        summary = (self.major.get("opus") or {}).get("summary") or {}
        return summary.get("text") or (self.dynamic.get("desc") or {}).get("text") or None

    def get_cover_photo_url(self):
        if self.bangumi_ep_info:
            cover = self.bangumi_ep_info.get("cover") or self.season_info.get("cover")
            if cover:
                return cover
        if self.video_info:
            return self.video_info.get("pic", "")
        return next(iter(self.get_image_list()), "")

    def get_author_info(self):
        if up := self.season_info.get("up_info"):
            return up.get("uname")
        owner = self.video_info.get("owner") if self.video_info else self.modules.get("module_author")
        return (owner or {}).get("name")

    def get_real_video_url(self):
        pages = self.video_info.get("pages") or []
        if self.bangumi_ep_info.get("cid"):
            return self._part_url(self.bangumi_ep_info)
        return self._part_url(pages[0]) if pages else None

    def get_video_list(self):
        pages = self.video_info.get("pages") or []
        if len(pages) <= 1 or self.bangumi_ep_info.get("cid"):
            return []
        return [url for page in pages if (url := self._part_url(page))]
