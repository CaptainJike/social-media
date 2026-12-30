import json
from functools import cached_property
import random
import requests
from urllib.parse import urlparse
from utils.web_fetcher import UrlParser
from src.parsers.base_parser import BaseParser
from src.utils.parser_transport import report_cookie_required
from configs.general_constants import USER_AGENT_M, USER_AGENT_PC


class KuaishouParser(BaseParser):
    def __init__(self, real_url):
        super().__init__(real_url)
        # 独立请求原本不共享 Cookie，统一传输后继续保持此行为。
        self.session.isolate_cookies = True

        self.headers = {
            "content-type": "application/json; charset=UTF-8",
            'User-Agent': random.choice(USER_AGENT_PC),
            'referer': 'https://www.kuaishou.com/',
        }

        self.video_id = UrlParser.get_video_id(self.real_url)
        self.page_type = "UNKNOWN"
        self.structured_data = {}
        self.cookie_required = False

        # 快手不同公开路由的稳定性差异较大，命中风控时自动切换备用路由重试。
        self._load_page_with_fallbacks()

        self.client = self.structured_data.get("defaultClient", {}) if self.page_type == "VIDEO" else {}

    @staticmethod
    def _is_blocked_payload(html_content):
        if not html_content:
            return False
        try:
            payload = json.loads(html_content)
            result = payload.get("result") or payload.get("data", {}).get("result")
            if result in (2, 400002) or payload.get("bizName") == "ANTICRAWL_DEFAULT":
                return True
        except (TypeError, json.JSONDecodeError):
            return False
        return False

    def _candidate_urls(self):
        candidates = [self.real_url]
        if self.video_id:
            if not self._is_fw_photo_url(self.real_url):
                candidates.append(f"https://v.m.chenzhongtech.com/fw/photo/{self.video_id}")
            candidates.append(f"https://www.kuaishou.com/short-video/{self.video_id}")

        deduped = []
        for url in candidates:
            if url and url not in deduped:
                deduped.append(url)
        return deduped

    @staticmethod
    def _is_fw_photo_url(url):
        if not url:
            return False
        path = urlparse(url).path.rstrip("/")
        return path.startswith("/fw/photo/")

    def _build_mobile_headers(self):
        headers = {
            "User-Agent": random.choice(USER_AGENT_M),
            "referer": "https://v.m.chenzhongtech.com/",
            "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        }
        return headers

    def _fetch_html_with_headers(self, url, headers):
        try:
            resp = self.session.get(url, headers=headers, timeout=5)
            resp.raise_for_status()
            return resp.text
        except requests.RequestException:
            return None
        except Exception:
            return None

    def _is_valid_video_state(self, page_type, structured_data):
        if not structured_data:
            return False

        if page_type == "ATLAS":
            payload = self._find_nested_dict(structured_data, ("photo",))
            if not payload:
                return False
            photo = payload.get("photo", {})
            if not isinstance(photo, dict):
                return False
            return bool(
                photo.get("caption")
                or photo.get("coverUrls")
                or photo.get("webpCoverUrls")
                or photo.get("mainMvUrls")
                or photo.get("manifest")
                or payload.get("atlas")
            )

        if page_type != "VIDEO":
            return True

        default_client = structured_data.get("defaultClient", {})
        if not isinstance(default_client, dict):
            return False

        if default_client.get("VisionVideoSetRepresentation:1"):
            return True

        for key in default_client.keys():
            if "visionVideoDetail" in key or "VisionVideoDetailPhoto:" in key:
                return True

        return False

    def _try_parse_candidate(self, candidate_url, headers):
        self.real_url = candidate_url
        self.html_content = self._fetch_html_with_headers(candidate_url, headers)
        if self._is_blocked_payload(self.html_content):
            self.cookie_required = True
            report_cookie_required()
            return False

        page_type, structured_data = self._identify_and_parse_data()
        if page_type == "UNKNOWN" or not structured_data:
            return False
        if not self._is_valid_video_state(page_type, structured_data):
            return False

        self.page_type = page_type
        self.structured_data = structured_data
        return True

    def _try_graphql_api(self, video_id):
        if not video_id:
            return False
        graphql_url = "https://www.kuaishou.com/graphql"
        headers = dict(self.headers)
        headers["Referer"] = f"https://www.kuaishou.com/short-video/{video_id}"
        payload = {
            "operationName": "visionVideoDetail",
            "variables": {"photoId": video_id, "page": "detail"},
            "query": """query visionVideoDetail($photoId: String, $type: String, $page: String, $webPageArea: String) {
  visionVideoDetail(photoId: $photoId, type: $type, page: $page, webPageArea: $webPageArea) {
    status
    type
    author {
      id
      name
      headerUrl
    }
    photo {
      id
      caption
      coverUrl
      photoUrl
      mainMvUrls {
        url
      }
      manifest {
        adaptationSet {
          representation {
            url
            backupUrl
          }
        }
      }
      atlas {
        cdn
        cdnList
        list
      }
    }
  }
}"""
        }
        try:
            resp = self.session.post(graphql_url, json=payload, headers=headers, timeout=5)
            if resp.status_code == 200:
                if self._is_blocked_payload(resp.text):
                    self.cookie_required = True
                    report_cookie_required()
                    return False
                data = resp.json()
                detail = data.get("data", {}).get("visionVideoDetail")
                if isinstance(detail, dict) and detail.get("photo"):
                    self.page_type = "GRAPHQL"
                    self.structured_data = detail
                    return True
        except Exception:
            pass
        return False

    def _load_page_with_fallbacks(self):
        for candidate_url in self._candidate_urls():
            # 快手移动端页面优先返回完整的 INIT_STATE；桌面端页面仅作为兼容兜底。
            if self._try_parse_candidate(candidate_url, self._build_mobile_headers()):
                return
            if self._try_parse_candidate(candidate_url, self.headers):
                return

        if self.video_id and self._try_graphql_api(self.video_id):
            return

        self.page_type = "UNKNOWN"
        self.structured_data = {}

    def _find_nested_dict(self, data, required_keys):
        """在快手扁平状态里查找同时具备指定字段的节点。"""
        stack = [data]
        while stack:
            current = stack.pop()
            if isinstance(current, dict):
                if all(key in current for key in required_keys):
                    return current
                stack.extend(
                    value for value in current.values()
                    if isinstance(value, (dict, list))
                )
            elif isinstance(current, list):
                stack.extend(
                    item for item in current
                    if isinstance(item, (dict, list))
                )
        return {}

    @cached_property
    def _atlas_payload(self):
        if self.page_type not in ("ATLAS", "VIDEO"):
            return {}

        return (self._find_nested_dict(self.structured_data, ("atlas", "photo"))
                or self._find_nested_dict(self.structured_data, ("photo",)))

    @property
    def _photo(self):
        payload = self.structured_data if self.page_type == "GRAPHQL" else self._atlas_payload
        return payload.get("photo", {})

    @property
    def _detail(self):
        if self.page_type == "VIDEO":
            return self.client.get(f"VisionVideoDetailPhoto:{self.video_id}", {})
        return {}

    def _image_atlas(self):
        if self.page_type == "GRAPHQL":
            return self._photo.get("atlas") or {}
        ext = self._photo.get("ext_params", {}).get("atlas")
        variants = [a for a in (ext, self._atlas_payload.get("atlas")) if isinstance(a, dict)]
        for atlas in variants:
            if any(str(path).lower().endswith(".webp") for path in atlas.get("list") or []):
                return atlas
        return variants[0] if variants else {}

    @staticmethod
    def _normalize_url(url):
        if not url:
            return None
        url = str(url).replace("\\u002F", "/")
        if url.startswith("//"):
            return f"https:{url}"
        return url

    def _first_url(self, candidates):
        if isinstance(candidates, str):
            return self._normalize_url(candidates)
        if not isinstance(candidates, list):
            return None

        for item in candidates:
            if isinstance(item, str):
                return self._normalize_url(item)
            if isinstance(item, dict) and item.get("url"):
                return self._normalize_url(item.get("url"))
        return None

    @staticmethod
    def _first_cdn(atlas):
        cdn_list = atlas.get("cdn") or []
        if not cdn_list:
            cdn_list = [
                item.get("cdn") for item in atlas.get("cdnList", [])
                if isinstance(item, dict) and item.get("cdn")
            ]
        if isinstance(cdn_list, str):
            return cdn_list
        return cdn_list[0] if cdn_list else None

    def _build_resource_url(self, cdn, path):
        path = self._normalize_url(path)
        if not path:
            return None
        if path.startswith("http://") or path.startswith("https://"):
            return path
        if path.startswith("//"):
            return f"https:{path}"
        if not cdn:
            return path

        cdn = self._normalize_url(cdn).rstrip("/")
        if not cdn.startswith("http://") and not cdn.startswith("https://"):
            cdn = f"https://{cdn}"
        return f"{cdn}/{path.lstrip('/')}"

    def _identify_and_parse_data(self):
        """识别快手不同的数据载体（Apollo 或 InitState）"""
        if not self.html_content:
            return "UNKNOWN", {}

        # 只解码赋值后的首个对象，忽略后续脚本。移动端 JSON 允许未转义的控制字符。
        for marker, kind in (("window.__APOLLO_STATE__", "VIDEO"), ("window.INIT_STATE", "ATLAS")):
            start = self.html_content.find(marker)
            if start < 0:
                continue
            start = self.html_content.find("{", start + len(marker))
            if start >= 0:
                try:
                    data, _ = json.JSONDecoder(strict=kind == "VIDEO").raw_decode(self.html_content, start)
                    return kind, data
                except json.JSONDecodeError:
                    continue
        return "UNKNOWN", {}

    def get_real_video_url(self):
        if self.page_type == "VIDEO":
            stream = self.client.get("VisionVideoSetRepresentation:1", {})
            return stream.get("url") or self._detail.get("photoUrl") or None

        photo = self._photo
        graphql = self.page_type == "GRAPHQL"
        url = self._first_url(photo.get("mainMvUrls"))
        if not url:
            url = (self._normalize_url(photo.get("photoUrl")) if graphql
                   else self._first_url(photo.get("photoUrls")))
        if url:
            return url
        for group in photo.get("manifest", {}).get("adaptationSet", []):
            for stream in group.get("representation", []):
                if stream.get("backupUrl"):
                    return self._first_url(stream["backupUrl"])
                if graphql:
                    if stream.get("url"):
                        return self._normalize_url(stream["url"])
                else:
                    for line in (stream.get("m3u8Slice") or "").splitlines():
                        if line.strip().startswith(("http://", "https://")):
                            return line.strip()

    def get_description(self):
        return self._detail.get("caption") or self._photo.get("caption") or None

    def get_cover_photo_url(self):
        if self.page_type == "GRAPHQL":
            return self._normalize_url(self._photo.get("coverUrl")) or ""
        return (
            self._detail.get("coverUrl")
            or self._first_url(self._photo.get("coverUrls"))
            or self._first_url(self._photo.get("webpCoverUrls"))
            or self._first_url(self._images)
            or ""
        )

    def get_author_info(self):
        author = None
        if self.page_type == "GRAPHQL":
            author = self.structured_data.get("author")
            if not author:
                return None
        elif self.page_type == "VIDEO":
            # Apollo 数据里作者只保留引用 ID，详情可能位于带参数的缓存键下。
            ref = self._detail.get("author")
            if not ref:
                for key, value in self.client.items():
                    if f'photoId":"{self.video_id}"' in key:
                        ref = value.get("author")
                        break
            if ref:
                author = self.client.get(ref.get("id"))
        if author is not None:
            return {
                "nickname": author.get("name"),
                "unique_id": author.get("id"),
                "avatar": author.get("headerUrl"),
            }
        if photo := self._photo:
            uid = photo.get("kwaiId") or photo.get("userEid") or photo.get("userId") or photo.get("eid")
            return {
                "nickname": photo.get("userName") or photo.get("user_name", ""),
                "author_id": str(uid or ""),
                "unique_id": str(uid or ""),
                "avatar": self._first_url(photo.get("headUrls")) or photo.get("headUrl") or photo.get("headurl", ""),
            }
        for value in self.structured_data.values():
            if isinstance(value, dict) and "userProfile" in value:
                profile = value["userProfile"]["profile"]
                return {
                    "nickname": profile.get("user_name"),
                    "unique_id": profile.get("user_id"),
                    "avatar": profile.get("headurl"),
                }

    def get_audio_url(self):
        for key in ("soundTrack", "sound_track", "music"):
            track = self._photo.get(key)
            if isinstance(track, dict):
                url = self._first_url(track.get("audioUrls")) or self._normalize_url(track.get("url"))
                if url:
                    return url
        atlas = self._atlas_payload.get("atlas", {})
        return self._build_resource_url(
            self._first_cdn({"cdnList": atlas.get("musicCdnList", [])}), atlas.get("music")
        )

    @cached_property
    def _images(self):
        try:
            atlas = self._image_atlas()
            cdn = self._first_cdn(atlas)
            images = [
                url for path in atlas.get("list") or []
                if (url := self._build_resource_url(cdn, path))
            ]
            if images or self.page_type == "GRAPHQL":
                return images
            return [
                url for key in ("coverUrls", "webpCoverUrls")
                if (url := self._first_url(self._photo.get(key)))
            ]
        except (KeyError, TypeError, AttributeError):
            return []

    def get_image_list(self):
        return self._images
