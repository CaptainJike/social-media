"""QQ 音乐歌曲与 MV 分享解析器。"""

import base64
import json
import re
from urllib.parse import parse_qs, urlparse

from src.parsers.base_parser import BaseParser, parse_lyrics


class QQMusicParser(BaseParser):
    """解析 QQ 音乐公开歌曲与 MV 页面，返回音频流、歌词或多清晰度视频。"""

    API_URL = "https://u.y.qq.com/cgi-bin/musicu.fcg"
    DESKTOP_UA = (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    )

    def __init__(self, real_url):
        super().__init__(real_url)
        self.headers = {
            "User-Agent": self.MOBILE_UA,
            "Referer": "https://y.qq.com/",
        }
        self.title = ""

        self.media_type, self.vid, self.songmid, self.songid = self._detect_media(real_url)
        self._parse_page()
        if self.media_type == "song" or self.songmid or self.songid:
            self._fetch_song_data()
        elif self.media_type == "mv" or self.vid:
            self._fetch_mv_data()

    @staticmethod
    def _detect_media(url):
        parsed = urlparse(url or "")
        params = parse_qs(parsed.query)
        path = parsed.path

        # 检查 MV
        if vid := (params.get("vid") or [None])[0]:
            return "mv", vid, None, None
        if match := re.search(r"/(?:mv|mvDetail)/([A-Za-z0-9]+)(?:/|$)", path):
            return "mv", match.group(1), None, None

        # 检查歌曲
        songmid = (params.get("songmid") or params.get("songMid") or [None])[0]
        songid = (params.get("songid") or params.get("songId") or params.get("id") or [None])[0]
        if songmid or songid:
            return "song", None, songmid, songid

        if match := re.search(r"/(?:songDetail|song)/([A-Za-z0-9]+)(?:/|$)", path):
            return "song", None, match.group(1), None

        if "playsong" in path:
            return "song", None, songmid, songid

        return None, None, None, None

    def _parse_page(self):
        """抓取页面 HTML 并尝试解析 SSR 数据，用于补充元数据或识别短链。"""
        try:
            response = self.session.get(
                self.real_url,
                headers=self.headers,
                allow_redirects=True,
                timeout=10,
            )
            response.raise_for_status()
            self.html_content = response.text
            final_url = response.url or self.real_url
        except Exception:
            return

        # 如果初始未检测到媒体类型，从重定向后的 URL 再次检测
        if not self.media_type and not self.vid and not self.songmid and not self.songid:
            self.media_type, self.vid, self.songmid, self.songid = self._detect_media(final_url)

        match = re.search(
            r"window\.__ssrFirstPageData__\s*=\s*(\"(?:\\.|[^\"\\])*\")",
            self.html_content or "",
            re.DOTALL,
        )
        if not match:
            return

        try:
            encoded_payload = json.loads(match.group(1))
            payload = json.loads(encoded_payload)
            data = payload.get("data") or payload

            # MV 页面 SSR 结构
            video = data.get("video")
            if video and isinstance(video, dict):
                self.media_type = self.media_type or "mv"
                self._apply_mv_metadata(video)
                creators = data.get("creator") or []
                if creators and isinstance(creators[0], dict):
                    creator = creators[0]
                    self.author = creator.get("nick") or creator.get("name") or ""

            # 歌曲页面 SSR 结构
            song = data.get("song")
            if song and isinstance(song, dict):
                self.media_type = self.media_type or "song"
                self.songmid = self.songmid or song.get("mid")
                self.songid = self.songid or (str(song.get("id")) if song.get("id") else None)
                self._apply_song_metadata(song)
        except (json.JSONDecodeError, TypeError):
            pass

    def _request(self, payload, agent):
        headers = {**self.headers, "User-Agent": agent, "Content-Type": "application/json"}
        try:
            return self.post_json(self.API_URL, payload, headers=headers, timeout=10)
        except Exception:
            return None

    def _fetch_song_data(self):
        """调用 QQ 音乐 PC Web 协议接口获取歌曲信息、音频播放地址及歌词。"""
        numeric_id = 0
        if self.songid:
            try:
                numeric_id = int(self.songid)
            except (ValueError, TypeError):
                numeric_id = 0

        payload = {
            "comm": {
                "cv": 4747474,
                "ct": 24,
                "format": "json",
                "inCharset": "utf-8",
                "outCharset": "utf-8",
                "notice": 0,
                "platform": "yqq.json",
                "needNewCode": 1,
                "uin": 0,
            },
            "songinfo": {
                "module": "music.pf_song_detail_svr",
                "method": "get_song_detail_yqq",
                "param": {
                    "song_mid": self.songmid or "",
                    "song_id": numeric_id,
                },
            },
            "playUrl": {
                "module": "vkey.GetVkeyServer",
                "method": "CgiGetVkey",
                "param": {
                    "guid": "2333333333",
                    "songmid": [self.songmid] if self.songmid else [],
                    "songtype": [0],
                    "uin": "0",
                    "loginflag": 1,
                    "platform": "20",
                },
            },
            "lyric": {
                "module": "music.musichallSong.PlayLyricInfo",
                "method": "GetPlayLyricInfo",
                "param": {
                    "songMID": self.songmid or "",
                    "songID": numeric_id,
                },
            },
        }

        result = self._request(payload, self.DESKTOP_UA)
        if not result:
            return

        # 1. 歌曲元数据
        track_info = ((result.get("songinfo") or {}).get("data") or {}).get("track_info") or {}
        if track_info:
            self._apply_song_metadata(track_info)

        # 2. 音频直链
        play_data = (result.get("playUrl") or {}).get("data") or {}
        sips = play_data.get("sip") or []
        midurlinfo = play_data.get("midurlinfo") or []
        if midurlinfo and isinstance(midurlinfo[0], dict):
            purl = midurlinfo[0].get("purl")
            if purl and sips:
                sip = next((s for s in sips if s.startswith("http")), sips[0])
                self.audio_url = f"{sip}{purl}"

        # 3. 歌词解析
        lyric_b64 = ((result.get("lyric") or {}).get("data") or {}).get("lyric")
        if lyric_b64 and isinstance(lyric_b64, str):
            try:
                decoded = base64.b64decode(lyric_b64).decode("utf-8", errors="ignore")
                self.subtitles = parse_lyrics(decoded)
            except Exception:
                pass

    def _apply_singer(self, singers):
        if singers and isinstance(singers[0], dict) and not self.author:
            self.author = singers[0].get("name") or singers[0].get("title") or ""

    def _apply_song_metadata(self, track):
        if not isinstance(track, dict):
            return
        self.title = self.title or track.get("name") or track.get("title") or ""
        album = track.get("album") or {}
        album_mid = album.get("mid") or (album.get("pmid", "").rstrip("_1") if isinstance(album.get("pmid"), str) else None)
        if album_mid and not self.cover_url:
            self.cover_url = f"https://y.qq.com/music/photo_new/T002R800x800M000{album_mid}.jpg"

        self._apply_singer(track.get("singer") or track.get("singers") or [])

    def _fetch_mv_data(self):
        if not self.vid:
            return
        payload = {
            "comm": {"ct": 24, "cv": 0},
            "mvInfo": {
                "module": "video.VideoDataServer",
                "method": "get_video_info_batch",
                "param": {
                    "vidlist": [self.vid],
                    "required": [
                        "vid",
                        "type",
                        "sid",
                        "cover_pic",
                        "duration",
                        "singers",
                        "video_pay",
                        "hint",
                        "code",
                        "msg",
                        "name",
                        "desc",
                        "playcnt",
                        "pubdate",
                        "isfav",
                        "gmid",
                    ],
                },
            },
            "mvUrl": {
                "module": "gosrf.Stream.MvUrlProxy",
                "method": "GetMvUrls",
                "param": {"vids": [self.vid], "request_typet": 10001},
            },
        }
        result = self._request(payload, self.MOBILE_UA)
        if not result:
            return

        metadata = (((result.get("mvInfo") or {}).get("data") or {}).get(self.vid) or {})
        self._apply_mv_metadata(metadata)
        stream_data = (((result.get("mvUrl") or {}).get("data") or {}).get(self.vid) or {})
        self.video_list = self._extract_streams(stream_data)

    def _apply_mv_metadata(self, video):
        if not isinstance(video, dict):
            return
        self.title = self.title or video.get("name") or video.get("raw_name") or ""
        self.cover_url = self.cover_url or video.get("cover_pic") or video.get("first_frame_pic")

        self._apply_singer(video.get("singers") or video.get("related_singers") or [])

        if not self.author and video.get("uploader_nick"):
            self.author = video.get("uploader_nick") or ""

    @staticmethod
    def _extract_streams(stream_data):
        streams = []
        for kind in ("mp4", "hls"):
            for item in stream_data.get(kind) or []:
                if not isinstance(item, dict) or item.get("code") not in (None, 0):
                    continue
                candidates = item.get("url") or item.get("freeflow_url") or item.get("comm_url") or []
                if isinstance(candidates, str):
                    candidates = [candidates]
                url = next(
                    (value for value in candidates if isinstance(value, str) and value.startswith(("http://", "https://"))),
                    None,
                )
                if not url and isinstance(item.get("m3u8"), str) and item["m3u8"].startswith(("http://", "https://")):
                    url = item["m3u8"]
                if url:
                    quality = item.get("filetype") or item.get("newFileType") or item.get("fileSize") or 0
                    streams.append((quality, url))

        streams.sort(key=lambda value: value[0], reverse=True)
        return list(dict.fromkeys(url for _, url in streams))
