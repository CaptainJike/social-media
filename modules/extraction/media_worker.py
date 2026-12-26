"""One request per process. No browser credentials, persistent cookies or upstream web app."""

import contextlib
import ipaddress
import json
import logging
import os
import re
import sys
import time
from contextvars import ContextVar
from pathlib import Path
from urllib.parse import urljoin, urlsplit, urlunsplit

VENDOR = Path(__file__).resolve().parents[2] / "vendor/media-parser"
sys.path.insert(0, str(VENDOR))
os.environ["LOG_TO_FILE"] = "0"
logging.disable(logging.CRITICAL)

import requests
from bs4 import BeautifulSoup
from configs.general_constants import DOMAIN_TO_NAME, USER_AGENT_PC
from src.parser_factory import ParserFactory
from src.parsers.hailuo_parser import HailuoParser
from src.utils.cookie_manager import without_platform_cookies
from src.utils.parser_transport import Attempt, ParseFailure, attempt_context
from utils.html_video_extractor import HtmlVideoExtractor
from utils.web_fetcher import UrlParser, WebFetcher

MAX_PAGE = 8 * 1024 * 1024
MAX_VIDEO = 512 * 1024 * 1024


class HailuoShareParser(HailuoParser):
    # The international page may label the exact same URL as both a
    # regular download and a watermarked variant. Never infer "clean".
    watermark = "unknown"

    def _parse(self):
        # Retry a transient network failure or an incomplete 200 share page only once.
        # Explicit login, permission and missing-page responses are terminal.
        for n in range(2):
            try:
                self.html_content = None
                super()._parse()
                if self.video_url or self.html_content is None:
                    return
            except (requests.Timeout, requests.ConnectionError):
                if n:
                    raise
            if not n:
                time.sleep(0.2)

    def fetch_html_content(self):
        # The upstream helper swallows all request errors after five seconds.
        response = self.session.get(self.real_url, headers=self.headers, timeout=(5, 9))
        if response.status_code in (401, 403):
            self.cookie_required = True
            return None
        if response.status_code in (404, 410):
            return None
        response.raise_for_status()
        self.html_content = response.text
        return self.html_content

    def _apply_video_asset(self, asset):
        super()._apply_video_asset(asset)
        variants = asset.get("videoURLs") or {}
        general = variants.get("downloadURLWithWatermark")
        if not self.video_url and general:
            self.video_url = general
            self.video_list = [general]
        if not self.video_url:
            return
        # The generic watermarked URL can also point at the AI-label variant.
        if self.video_url == variants.get("downloadURLWithHailuoWatermark"):
            self.watermark = "platform"
        elif self.video_url == variants.get("downloadURLWithAIWatermark"):
            self.watermark = "ai"
        elif self.video_url == general:
            self.watermark = "platform"


class Blocked(Exception):
    pass


def public_address(host):
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address):
        ip = ip.ipv4_mapped or ip
        if ip.version == 6 and (
            ip.sixtofour or ip.teredo or ip in ipaddress.ip_network("64:ff9b::/96")
        ):
            return False
    return ip.is_global and not (
        ip.is_multicast or ip.is_reserved or ip.is_loopback or ip.is_link_local
    )


# On macOS a local TUN resolver may allocate synthetic 198.18/15 addresses.
# Allow these only for verified HTTPS, with a named, known platform or CDN.
tls_host = ContextVar("tls_host", default="")
fake_range = ipaddress.ip_network("198.18.0.0/15")
translated = ipaddress.ip_network("::ffff:0:0:0/96")
cdn_suffixes = (
    "hailuoai.com",
    "hailuoai.video",
    "minimax.chat",
    "minimaxi.com",
    "bilibili.com",
    "bilivideo.com",
    "bilivideo.cn",
    "hdslb.com",
    "douyinvod.com",
    "aweme.snssdk.com",
    "douyin.com",
    "xiaohongshu.com",
    "xhscdn.com",
    "kuaishou.com",
    "klingai.com",
)


def synthetic_route(ip, port):
    host = tls_host.get()
    if (
        port != 443
        or not host
        or not (
            host in DOMAIN_TO_NAME
            or any(host == root or host.endswith("." + root) for root in cdn_suffixes)
        )
    ):
        return False
    addr = ipaddress.ip_address(ip)
    if addr.version == 6 and addr in translated:
        addr = ipaddress.IPv4Address(int(addr) & 0xFFFFFFFF)
    return addr in fake_range


def audit(event, args):
    # Check the actual post-DNS address on every outbound connection, including redirects.
    if event == "socket.connect":
        address = args[1]
        if (
            not isinstance(address, tuple)
            or address[1] not in (80, 443)
            or not (public_address(address[0]) or synthetic_route(*address[:2]))
        ):
            raise Blocked()


def web_url(value):
    if not isinstance(value, str) or not value or len(value) > 8192:
        return None
    if value.startswith("//"):
        value = "https:" + value
    if re.search(r"[\s\\\x00-\x1f\x7f]", value):
        return None
    try:
        u = urlsplit(value)
        host = (u.hostname or "").rstrip(".").lower()
        if (
            u.scheme not in ("https", "http")
            or u.username is not None
            or u.password is not None
            or not host
            or u.port not in (None, 443 if u.scheme == "https" else 80)
            or "." not in host
            or host.endswith((".localhost", ".local", ".internal"))
            or not re.fullmatch(r"[a-z0-9.-]+", host)
        ):
            return None
        if host.rsplit(".", 1)[-1].isdigit() and not public_address(host):
            return None
        return urlunsplit((u.scheme, host, u.path, u.query, ""))
    except ValueError:
        return None


def limit_network(downloading):
    sys.addaudithook(audit)
    send = requests.adapters.HTTPAdapter.send

    def bounded_send(self, request, **opts):
        if not web_url(request.url) or request.method not in ("GET", "POST", "HEAD"):
            raise Blocked()
        opts.update(proxies={}, verify=True)
        dest = urlsplit(request.url)
        token = tls_host.set(dest.hostname if dest.scheme == "https" else "")
        try:
            response = send(self, request, **opts)
        finally:
            tls_host.reset(token)
        if downloading and not response.is_redirect:
            return response
        with response:
            buf = bytearray()
            for chunk in response.iter_content(65536):
                if len(buf) + len(chunk) > MAX_PAGE:
                    raise Blocked()
                buf.extend(chunk)
            response._content = bytes(buf)
            response._content_consumed = True
        return response

    requests.adapters.HTTPAdapter.send = bounded_send


def error(code):
    return {"error": code}


def hailuo_file(url):
    u = urlsplit(url)
    return (
        u.scheme == "https"
        and u.hostname in ("cdn.hailuoai.com", "cdn.hailuoai.video")
        and re.fullmatch(r"/prod/(?:[A-Za-z0-9_-]+/)+[A-Za-z0-9_-]+[.]mp4", u.path)
        is not None
    )


def identify(text):
    if not isinstance(text, str) or len(text) > 4096:
        return None
    text = text.replace(r"https\://", "https://")
    match = re.search(r"""https?://[^\s<>“”‘’"'，。！？、；]+""", text)
    if not match:
        return None
    token = match.group().rstrip(".,);!】）]")
    url = web_url(UrlParser.get_url(token) or token)
    if not url or not (hailuo_file(url) or WebFetcher._is_allowed_target(url)):
        return None
    return url


def urls(items):
    out = []
    for item in items:
        if isinstance(item, dict):
            item = item.get("url") or item.get("video_url") or item.get("src")
        url = web_url(item)
        if url and url not in out:
            out.append(url)
        if len(out) >= 30:
            break
    return out


def plain(value, n=512):
    return value.strip()[:n] if isinstance(value, str) else ""


def douyin_id(url):
    if UrlParser.get_platform(url) == "抖音":
        match = re.fullmatch(r"/(?:share/)?video/([0-9]{10,24})/?", urlsplit(url).path)
        if match:
            return match.group(1)
    return None


def douyin_share(vid):
    """Read the public player data only. Do not execute JS or change the playback URL."""
    page = requests.get(
        f"https://www.iesdouyin.com/share/video/{vid}",
        headers={
            "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) "
            "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
        },
        timeout=(5, 9),
    )
    if page.status_code in (401, 403):
        return {}, True
    page.raise_for_status()
    if douyin_id(page.url) != vid:
        return {}, False
    html = page.content.decode("utf-8", errors="replace")
    marker = re.search(r"window\._ROUTER_DATA\s*=\s*", html)
    if not marker:
        return {}, False
    try:
        state, _ = json.JSONDecoder().raw_decode(html, marker.end())
        route = state["loaderData"]["video_(id)/page"]["videoInfoRes"]
        item = route["item_list"][0]
        if str(item["aweme_id"]) != vid:
            return {}, False
        video = item.get("video") or {}
        candidates = urls((video.get("play_addr") or {}).get("url_list") or [])
        streams = [
            u
            for u in candidates
            if u.startswith("https://")
            and (
                urlsplit(u).hostname == "aweme.snssdk.com"
                or urlsplit(u).hostname.endswith((".douyinvod.com", ".douyin.com"))
            )
        ]
        desc = plain(item.get("desc"), 5000)
        length = video.get("duration")
        return {
            "title": plain(item.get("caption"))
            or re.split(r"\n|#|\s+", desc, maxsplit=1)[0][:80],
            "duration": length / 1000
            if isinstance(length, int) and length > 0
            else None,
            "desc": desc,
            "author": item.get("author"),
            "video_url": streams[0] if streams else None,
        }, False
    except (KeyError, IndexError, AttributeError, TypeError, ValueError):
        return {}, False


def public_metadata(url):
    # For platforms without a standalone public parser, use only visible share-page metadata.
    r = requests.get(url, headers={"User-Agent": USER_AGENT_PC[0]}, timeout=7)
    r.raise_for_status()
    if not WebFetcher._is_allowed_target(r.url):
        return {}
    html = r.content.decode("utf-8", errors="replace")
    obj = HtmlVideoExtractor.parse_page(html)
    soup = BeautifulSoup(html, "lxml")

    def prop(name):
        el = soup.find("meta", property=name)
        return el.get("content") if el else None

    src = (
        prop("og:video:secure_url")
        or prop("og:video:url")
        or prop("og:video")
        or obj.get("video_url")
    )
    return {
        **obj,
        "title": prop("og:title") or obj.get("title"),
        "desc": prop("og:description"),
        "video_url": urljoin(r.url, src) if src else None,
    }


def fields(parser):
    result = {}
    for key, fn in {
        "title": "get_title_content",
        "desc": "get_description",
        "video_url": "get_real_video_url",
        "video_list": "get_video_list",
        "audio_url": "get_audio_url",
        "cover_url": "get_cover_photo_url",
        "image_list": "get_image_list",
        "author": "get_author_info",
        "subtitles": "get_subtitles",
    }.items():
        try:
            result[key] = getattr(parser, fn)()
        except NotImplementedError:
            continue
        except (KeyError, IndexError, ValueError, TypeError, AttributeError):
            # Incomplete metadata is common on public share pages.
            result[key] = None
    result["is_preview"] = getattr(parser, "is_preview", False) is True
    return result


def parse(text):
    url = identify(text)
    if not url:
        return error("UNSUPPORTED_LINK")
    if hailuo_file(url):
        # Direct files have no share-page metadata. Validate the stream on import.
        return {
            "platform": "海螺AI",
            "mode": "direct",
            "source": url.split("?", 1)[0],
            "watermark": "unknown",
            "video_id": None,
            "title": "海螺AI · MP4",
            "desc": "",
            "author": "",
            "video_url": url,
            "video_list": [url],
            "image_list": [],
            "audio_url": None,
            "cover_url": None,
            "subtitles": None,
            "is_preview": False,
        }
    if UrlParser.get_platform(url) == "海螺AI" and not re.fullmatch(
        r"(?:/[a-zA-Z-]+)?/share/ai-video/[a-zA-Z0-9_-]+/?", urlsplit(url).path
    ):
        return error("SHARE_REQUIRED")
    attempt = Attempt(time.monotonic() + 22)
    with without_platform_cookies(), attempt_context(attempt):
        real = url if douyin_id(url) else WebFetcher.fetch_redirect_url(url)
        if not real or not WebFetcher._is_allowed_target(real):
            return error(
                "LOGIN_REQUIRED" if attempt.cookie_required else "REDIRECT_FAILED"
            )
        platform = UrlParser.get_platform(real)
        cls = ParserFactory.get_parser_class(platform)
        watermark = "unknown"
        share_id = douyin_id(real)
        if share_id:
            data, protected = douyin_share(share_id)
            real = f"https://www.douyin.com/video/{share_id}"
        elif cls:
            parser = HailuoShareParser(real) if cls is HailuoParser else cls(real)
            if isinstance(parser, HailuoShareParser):
                watermark = parser.watermark
            data = fields(parser)
            protected = attempt.cookie_required or bool(
                getattr(parser, "cookie_required", False)
            )
        else:
            data = public_metadata(real)
            protected = False
        videos = urls([data.get("video_url"), *(data.get("video_list") or [])])
        images = urls(data.get("image_list") or [])
        audio = web_url(data.get("audio_url"))
        if not (videos or images or audio):
            if protected:
                return error("LOGIN_REQUIRED")
            if not data.get("title") and not data.get("desc"):
                return error("NO_MEDIA")
        author = data.get("author")
        if isinstance(author, dict):
            author = author.get("nickname") or author.get("name")
        source = urlsplit(real)
        vid = UrlParser.get_video_id(real)
        if platform == "海螺AI":
            vid = source.path.rstrip("/").rsplit("/", 1)[-1]
        return {
            "platform": platform,
            "watermark": watermark,
            "mode": "parser" if cls else "public_html",
            "source": urlunsplit((source.scheme, source.netloc, source.path, "", "")),
            "video_id": str(vid)[:150] if vid else None,
            "duration": data.get("duration") if share_id else None,
            "title": plain(data.get("title")) or plain(data.get("desc"), 160),
            "desc": plain(data.get("desc"), 5000),
            "author": plain(author, 120),
            "video_url": videos[0] if videos else None,
            "video_list": videos,
            "image_list": images,
            "audio_url": audio,
            "cover_url": web_url(data.get("cover_url")),
            "subtitles": data.get("subtitles") or None,
            "is_preview": data.get("is_preview", False),
        }


def download(url, dest, source):
    if not web_url(url):
        return error("UNSUPPORTED_LINK")
    h = {"User-Agent": USER_AGENT_PC[0], "Accept-Encoding": "identity"}
    if web_url(source):
        h["Referer"] = source
    with requests.get(url, headers=h, timeout=(7, 15), stream=True) as r:
        if r.status_code != 200:
            return error("VIDEO_UNAVAILABLE")
        if (
            r.headers.get("Content-Type", "")
            .lower()
            .startswith(("text/", "application/json", "image/"))
        ):
            return error("NOT_VIDEO")
        expected = int(r.headers.get("Content-Length") or 0)
        if expected > MAX_VIDEO:
            return error("TOO_LARGE")
        total = 0
        with open(dest, "xb") as f:
            for chunk in r.iter_content(128 * 1024):
                total += len(chunk)
                if total > MAX_VIDEO:
                    return error("TOO_LARGE")
                f.write(chunk)
        if not total or (
            expected and total != expected and not r.headers.get("Content-Encoding")
        ):
            return error("VIDEO_UNAVAILABLE")
        return {"size": total}


def dispatch(job):
    op = job["op"]
    limit_network(op == "download")
    if op == "platforms":
        platforms = set(DOMAIN_TO_NAME.values())
        return {
            "revision": (VENDOR / "REVISION").read_text().strip(),
            "parsers": sorted(
                p for p in platforms if ParserFactory.get_parser_class(p)
            ),
            "public_html": sorted(
                p for p in platforms if not ParserFactory.get_parser_class(p)
            ),
        }
    if op == "parse":
        return parse(job["text"])
    if op == "download":
        return download(job["url"], job["dest"], job["source"])
    return error("INVALID_REQUEST")


if __name__ == "__main__":
    try:
        with contextlib.redirect_stdout(sys.stderr):
            result = dispatch(json.load(sys.stdin))
        print(json.dumps(result, ensure_ascii=False, allow_nan=False))
    except Blocked:
        print('{"error":"BLOCKED_TARGET"}')
    except (requests.Timeout, ParseFailure):
        print('{"error":"TIMEOUT"}')
    except (requests.RequestException, OSError, ValueError):
        print('{"error":"UNAVAILABLE"}')
