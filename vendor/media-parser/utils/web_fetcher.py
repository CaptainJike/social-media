import re
import random
from src.utils.parser_transport import ParserSession
from urllib.parse import urljoin, urlparse, parse_qs, urlencode, quote
from configs.general_constants import USER_AGENT_PC, DOMAIN_TO_NAME


class WebFetcher:
    SHORT_LINK_DOMAINS = frozenset({
        "t.cn",
        "b23.tv",
        "bili2233.cn",
        "bili22.cn",
        "bili23.cn",
        "bili33.cn",
        "xhslink.cn",
        "xhslink.com",
        "hy.fan",
        "dw4.co",
        "yspapp.cn",
        "mapp.api.weibo.cn",
        "s.izuiyou.com",
        "adshare.toutiao.com",
    })
    headers = {
        "content-type": "application/json; charset=UTF-8",
        "User-Agent": random.choice(USER_AGENT_PC)
    }

    @staticmethod
    def _is_allowed_target(url):
        """仅允许向已支持的平台域名发起 HTTP(S) 请求。"""
        if not isinstance(url, str) or not url.strip():
            return False
        try:
            parsed = urlparse(url)
            if parsed.scheme not in {"http", "https"}:
                return False
            if not parsed.hostname or parsed.username is not None or parsed.password is not None:
                return False
            if parsed.port not in {None, 80, 443}:
                return False
        except ValueError:
            return False
        return UrlParser.get_platform(url) is not None

    @staticmethod
    def fetch_redirect_url(url, max_redirects=5):
        if not isinstance(url, str) or not url.strip() or max_redirects < 1:
            return None
        if not WebFetcher._is_allowed_target(url):
            return None
        # 知乎公开 API 可直接通过内容 ID 解析，访问网页常触发 403 风控。
        # 绿洲分享页会对通用桌面请求头返回 500，由解析器使用移动端请求头抓取。
        # 微博博文可通过 API 直接根据 ID 解析，直接访问网页端常触发访客系统重定向。
        domain = UrlParser.get_domain(url)
        if domain not in WebFetcher.SHORT_LINK_DOMAINS:
            if UrlParser.get_platform(url) in {"知乎", "绿洲", "新片场", "夸克AI", "通义千问", "微博", "小云雀AI", "哔哩哔哩", "快影", "微信公众号", "海螺AI", "网易LOFTER", "得物", "央视"}:
                return UrlParser.extract_video_address(url)
        try:
            current_url = url
            for _ in range(max_redirects):
                with ParserSession() as session:
                    resp = session.get(current_url, headers=WebFetcher.headers, allow_redirects=False, timeout=5)
                resp.raise_for_status()
                redirect_url = resp.headers.get("location")
                if not redirect_url and resp.status_code == 200 and isinstance(getattr(resp, "text", None), str):
                    meta_match = re.search(r'<meta[^>]*http-equiv=["\']?refresh["\']?[^>]*content=["\']?[^"\']*URL=[\'"]?([^\'" >]+)', resp.text, re.I)
                    if meta_match:
                        redirect_url = meta_match.group(1).strip("'\"")
                if redirect_url:
                    redirect_url = urljoin(current_url, redirect_url)
                    # 如果重定向到了登录页、404拦截页、验证码校验页或错误页，不要更新 url，直接中断以保留原始有效 URL
                    if any(path in redirect_url for path in ["/login", "/404", "/captcha", "/verify", "/error", "/visitor"]):
                        break
                    if not WebFetcher._is_allowed_target(redirect_url):
                        return None
                    current_url = redirect_url
                    if UrlParser.get_platform(current_url) and UrlParser.get_domain(current_url) not in WebFetcher.SHORT_LINK_DOMAINS:
                        break
                else:
                    break

            else:
                return None

            if not UrlParser.get_platform(current_url):
                return None

            return UrlParser.extract_video_address(current_url)
        except Exception:
            return None


# Preserve the first value of each field in platform order.
QUERY_FIELDS = {
    "好看视频": "vid id context pd src nid sign word oword atn frsrcid",
    "小红书": "xsec_token xsec_source source xhsshare app_platform",
    "闲鱼": "id itemId item_id price tk shareurl short_name sp_tk",
    "酷狗音乐": "hash sruserid kgsscty1 chain chl",
    "抖音": "modal_id ep_id album_id episode_id playlet_id series_id",
    "豆包": "share_id source_type video_id share_scene vid",
    "即梦AI": (
        "item_id id published_item_id search_keyword share_token share_sec_uid "
        "share_sec_did share_campaign_key share_category share_from ct ab_vid scene "
        "reward_type is_self_create_apperance author_id template_type_id "
        "workDetailType itemType act_key"
    ),
    "夸克AI": "shareId share_id authorId author_id channel_from biz_id qwcontainer url env",
    "可灵AI": "creative_id work_id creative_type",
    "Soul": "postIdEcpt sign signVersion",
    "汽水音乐": "track_id ugc_video_id",
    "QQ音乐": "vid songid songId songmid songMid id __",
    "网易云音乐": "id uid userid type eventId songId",
    "松果时刻": (
        "sharer_id author_id channel version style_id share_id project_id story_type "
        "story_id item_type item_id"
    ),
    "剪映": "template_id item_type",
    "快影": "id templateId template_id userId app_name page_name",
    "微信公众号": (
        "__biz mid idx sn chksm t vid vidsn voice_id item_show_type scene subscene "
        "clicktime enterid sharer_shareinfo sharer_shareinfo_first"
    ),
    "通义千问": (
        "shareId share_id authorId author_id bizId biz_id enter_from fp_from "
        "channel_from image_index qwcontainer env"
    ),
    "拼多多": (
        "goods_id feed_id review_id ps _oak_share_url _t_timestamp share_uin "
        "refer_share_uin refer_share_id channel page_from"
    ),
    "得物": "trendId shareId source shareType shareChannel isScreenShot",
    "网易LOFTER": "incantation permalink postId blogId",
    "星绘AI": "share_code share_id entity_type is_mine resource_count share_token",
    "央视": "item_id articleId pid guid",
    "央视频": "vid cid type serverFrom articleid articleId id",
    "微博": "fid",
    "腾讯频道": "b",
    "视频号": "id",
    "绿洲": "sid",
    "腾讯元宝": "userId",
}
RAW_FIELD = {"微视": "id", "全民K歌": "s", "最右": "pid"}


class UrlParser:
    @staticmethod
    def get_url(text):
        if not isinstance(text, str):
            return None
        url_pattern = re.compile(r'https?:\/\/(?:www\.|[-a-zA-Z0-9.@:%_+~#=]{1,256}\.[a-zA-Z0-9()]{1,24})\b(?:[-a-zA-Z0-9()@:%_+.~#?&//=]*?)(?=(?:https?:\/\/|$|\s))')
        match = url_pattern.search(text)
        if not match:
            return None
        raw_url = match.group()
        # 去掉口令末尾的数字后缀。
        short = re.match(r'^(https?://v\.(?:douyin|kuaishou)\.com/[a-zA-Z0-9_-]+)/\d+(?:\.\d+)?/?$', raw_url)
        return short.group(1) + '/' if short else raw_url

    @staticmethod
    def get_domain(url):
        if not isinstance(url, str):
            return ''
        parsed_url = urlparse(url)
        return (parsed_url.hostname or '').lower().rstrip('.')

    @staticmethod
    def get_platform(url):
        """识别链接所属平台，并兼容快手生成的随机移动端子域名。"""
        domain = UrlParser.get_domain(url)
        path = urlparse(url).path
        if domain in {"www.iesdouyin.com", "iesdouyin.com"} and path.startswith("/xg/"):
            return "西瓜视频"
        platform = DOMAIN_TO_NAME.get(domain)
        if platform:
            return platform

        if domain.endswith('.m.chenzhongtech.com'):
            return '快手'

        if domain == 'lofter.com' or domain.endswith('.lofter.com'):
            return '网易LOFTER'

        if domain.endswith('.dewu.com') or domain.endswith('.poizon.com'):
            return '得物'

        if domain == 'butterflyai.cn' or domain.endswith('.butterflyai.cn'):
            return '星绘AI'

        if domain in {'cctv.com', 'cctv.cn'} or domain.endswith('.cctv.com') or domain.endswith('.cctv.cn'):
            return '央视'

        if domain in {'yangshipin.cn', 'yspapp.cn'} or domain.endswith('.yangshipin.cn') or domain.endswith('.yspapp.cn'):
            return '央视频'

        return None

    @staticmethod
    def extract_video_address(url):
        if not isinstance(url, str) or not url:
            return None
        parsed = urlparse(url)
        host = f"{parsed.scheme}://{UrlParser.get_domain(url)}"
        address = (host + parsed.path).removesuffix("/")
        platform = UrlParser.get_platform(url)
        query = parsed.query
        if platform == "快手":
            return address.replace("http://", "https://")
        if platform in ("红果短剧", "番茄小说", "红果漫剧", "小云雀AI"):
            return address + ("?" + query if query else "")
        fragment = ""
        if platform == "Soul":
            path, _, query = parsed.fragment.partition("?")
            fragment = "#" + path
        elif platform == "网易云音乐":
            path, sep, params = parsed.fragment.lstrip("/").partition("?")
            if sep and path in {"song", "mv", "event"}:
                address, query = host + "/" + path, params

        fields = parse_qs(query)
        if platform in RAW_FIELD:
            key = RAW_FIELD[platform]
            return f"{address}?{key}={fields[key][0]}" if key in fields else address
        keep = [
            (key, fields[key][0]) for key in QUERY_FIELDS.get(platform, "").split()
            if key in fields and not (platform == "网易云音乐" and fields[key][0] == "null")
        ]
        if not keep:
            return address
        if platform == "好看视频":
            return address + "?" + urlencode(keep, quote_via=quote)
        safe = "=/" if platform == "微信公众号" else ""
        return address + fragment + "?" + urlencode(keep, safe=safe)

    @staticmethod
    def get_video_id(url):
        try:
            parsed = urlparse(url)
            match_vid = re.search(r'(?:["%22]|%22)?(?:vid|video_id|content_id|material_id)(?:["%22]|%22)?\s*(?:[:=]|%3A)\s*(?:["%22]|%22)?(\d{15,22})', url)
            if match_vid:
                return match_vid.group(1)
            fields = parse_qs(parsed.query)
            # A Soul fragment has priority over music and template IDs.
            for key in (
                "trendId shareId vid songid songId songmid songMid hash itemId item_id id "
                "modal_id ep_id episode_id album_id playlet_id series_id v s pid video_id "
                "creative_id work_id #postIdEcpt track_id ugc_video_id template_id feed_id "
                "goods_id review_id ps share_code articleId articleid guid"
            ).split():
                if key == "#postIdEcpt":
                    fragment = parse_qs(parsed.fragment.partition("?")[2])
                    if "postIdEcpt" in fragment:
                        return fragment["postIdEcpt"][0]
                elif key in fields:
                    return fields[key][0]
            last = parsed.path.strip("/").rsplit("/", 1)[-1]
            video_id = re.sub(r"\.s?html$", "", last)
            desktop_mv = re.fullmatch(r"mv_([0-9a-fA-F]{32})", video_id)
            return desktop_mv.group(1) if desktop_mv else video_id
        except (AttributeError, TypeError, ValueError):
            return None
