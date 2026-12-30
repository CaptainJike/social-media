"""Synthetic responses only. No account, public link or live CDN required."""

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "modules/extraction"))
import media_worker as m

SHARE = "https://hailuoai.video/zh-Intl/share/ai-video/clipABC"
CDN = "https://cdn.hailuoai.video/demo.mp4"


def flight(asset):
    payload = "12:" + json.dumps({"video": {"videoAsset": asset}})
    return Mock(
        status_code=200,
        text="<script>self.__next_f.push([1," + json.dumps(payload) + "])</script>",
    )


class MediaWorkerTest(unittest.TestCase):
    def test_share_metadata(self):
        from src.parsers.base_parser import BaseParser
        from src.parsers.soul_parser import SoulParser
        from src.parsers.kling_parser import KlingParser

        video = {"type": "VIDEO", "fileUrl": CDN, "ext": '{"videoCoverUrl":"cover"}'}
        post = {"title": "sample", "attachments": [video, {"imageUrl": "image"}]}
        with patch.object(BaseParser, "get") as get:
            get.return_value.json.return_value = {"success": True, "data": {"post": post}}
            item = SoulParser("https://example.test/?postIdEcpt=a&sign=b&signVersion=1")
            self.assertEqual((item.get_real_video_url(), item.get_cover_photo_url()), (CDN, "cover"))
            self.assertEqual(item.get_image_list(), ["image"])
            get.return_value.json.return_value = {"status": 200, "result": 1,
                                                  "data": {"resource": {"resource": CDN}}}
            self.assertEqual(KlingParser("3").get_real_video_url(), CDN)
            get.side_effect = TimeoutError()
            self.assertIsNone(KlingParser("3").get_real_video_url())

    def test_mixed_photos(self):
        from src.parsers.zuiyou_parser import ZuiyouParser

        images = [{"id": i, "url": str(i)} for i in range(3)]
        videos = {"0": {"dur": 3, "url": "clip"}, "1": {"dur": 15, "url": CDN}}
        with patch.object(ZuiyouParser, "post_json", return_value={"data": {"post": {"imgs": images, "videos": videos}}}):
            item = ZuiyouParser("https://example.test/?pid=1")
        self.assertEqual(item.get_real_video_url(), CDN)
        self.assertEqual(item.get_image_list(), [{"url": "0", "live_photo_url": "clip"}, "2"])

    def test_nested_media(self):
        from src.parsers.netease_music_parser import NeteaseMusicParser
        from src.parsers.qianwen_parser import QianwenParser

        data = {"session": {"record_list": [{"query": {"text": "demo"}}]},
                "images": ["https://example.test/demo.png"],
                "items": [{"url": CDN}, {"downloadUrl": CDN}, {"url": "https://example.test/other.jpg"}]}
        parser = QianwenParser("")
        parser._extract_from_data(data)
        self.assertEqual(parser.title, "demo")
        self.assertEqual(parser.image_list, data["images"])
        self.assertEqual(parser.video_list, [CDN])
        self.assertEqual(NeteaseMusicParser._extract_nested_video_urls(data), [CDN])

    def test_assigned_data(self):
        from src.parsers.base_parser import page_value

        script = 'window.state = {"title":"undefined }", "more":new Map(), "a":undefined}; extra()'
        self.assertIsNone(page_value(script, "state"))
        self.assertEqual(page_value(script, "state", javascript=True), {"title": "undefined }", "more": {}, "a": None})
        self.assertIsNone(page_value("window.state = run()", "state"))
        self.assertEqual(page_value('window.Vise.initState={"x":[1]};window.y={}', "Vise.initState"), {"x": [1]})

    def test_multipart(self):
        from src.parsers.bilibili_parser import BilibiliParser

        parts = [CDN, CDN + "?part=2"]
        results = [{"pages": [{"cid": 1}, {"cid": 2}]}] + [{"durl": [{"url": url}]} for url in parts]
        with patch.object(BilibiliParser, "_api", side_effect=results) as api:
            data = m.fields(BilibiliParser("https://example.test/video/BVdemo"))
        self.assertEqual((data["video_url"], data["video_list"]), (CDN, parts))
        self.assertEqual(api.call_count, 3)

    def test_article_media(self):
        from src.parsers.wechat_mp_parser import WechatMpParser, videos

        cdn = "https://mpvideo.qpic.cn/"
        variants = (f"{{url:'{cdn}a.low',width:640,height:360}},"
                    f"{{url:'{cdn}b',width:800,height:400}},"
                    f"{{url:'{cdn}a.hd',width:1280,height:720}}")
        page = f"""<meta property="og:title" content="A&amp;B"><a id="js_name">昵称</a>
            <div id="js_content">正文<script>video_page_infos=[{variants}]</script>
            <img data-src="https://cdn.qpic.cn/a/640?x"><mpvoice voice_encode_fileid="demo"></mpvoice></div>"""
        with patch("requests.Session.get", return_value=Mock(text=page)):
            data = m.fields(WechatMpParser("https://mp.weixin.qq.com/s/demo"))
        self.assertEqual((data["title"], data["author"], data["desc"]), ("A&B", "昵称", "正文"))
        self.assertEqual(data["image_list"], ["https://cdn.qpic.cn/a/0?x"])
        self.assertTrue(data["audio_url"].endswith("mediaid=demo"))
        self.assertEqual(data["video_list"], [cdn + "a.hd", cdn + "b"])
        self.assertEqual(videos("video_page_info=" + variants), [cdn + "a.hd"])

    def test_lyrics(self):
        from src.parsers.base_parser import parse_lyrics

        source = "[ti:样例]\n[01:02.33] 第一行\n[1:03]\n第二行"
        timed = [{"start": 62.33, "text": "第一行"}]
        self.assertEqual(parse_lyrics(source), timed)
        self.assertEqual(parse_lyrics(source, keep_plain=True), timed + [{"text": "第二行"}])

    def test_share_link_rules(self):
        clean = m.UrlParser.extract_video_address
        url = "https://haokan.baidu.com/v"
        self.assertEqual(clean(url + "?word=a+b&vid=2&vid=3&extra=1"), url + "?vid=2&word=a%20b")
        self.assertEqual(clean("https://music.163.com/#/song?id=7&uid=null"), "https://music.163.com/song?id=7")
        soul = "https://w13.soulsmile.cn/p#post?postIdEcpt=demo&sign=v"
        self.assertEqual(clean(soul), soul)
        self.assertEqual(m.UrlParser.get_video_id(soul), "demo")
        self.assertEqual(m.UrlParser.get_url("https://v.kuaishou.com/demo/1.23"), "https://v.kuaishou.com/demo/")

    def test_anonymous_feed_and_deadline(self):
        from src.utils.parser_transport import ParserSession

        feed = {"feedInfo": {"title": "标题", "h264VideoInfo": {"videoUrl": CDN}}}
        res = Mock(url="https://channels.weixin.qq.com/", headers={}, status_code=200)
        res.json.return_value = {"data": feed}
        cls = m.ParserFactory.get_parser_class("视频号")
        with (
            patch.dict("os.environ", {"YUANBAO_COOKIE": "demo"}),
            patch("requests.Session.send", return_value=res) as send,
            m.attempt_context(m.Attempt(m.time.monotonic() + 10)),
        ):
            result = m.fields(cls(res.url + "sph/demo"))
            self.assertEqual((result["title"], result["video_list"]), ("标题", [CDN]))
            send.assert_called_once()
            self.assertNotIn("Cookie", send.call_args.args[0].headers)
            self.assertEqual(send.call_args.kwargs["proxies"], {})
            self.assertFalse(ParserSession().trust_env)
        with m.attempt_context(m.Attempt(0)), self.assertRaises(m.ParseFailure):
            ParserSession().get(SHARE)

    def test_share_qualities_and_legacy_metadata(self):
        cls = m.ParserFactory.get_parser_class("好看视频")
        streams = [{"rank": 1, "url": "low.mp4"}, {"rank": 3, "url": CDN}]
        for key, payload in [
            ("jsonData", {"data": {"videoInfo": {"clarityArr": streams}}}),
            ("__PRELOADED_STATE__", {"curVideoMeta": {"clarityUrl": streams}}),
        ]:
            html = "<script>window." + key + " = " + json.dumps(payload) + ";</script>"
            with patch("requests.Session.get", return_value=Mock(status_code=200, content=html.encode())):
                self.assertEqual(m.fields(cls("https://haokan.baidu.com/v?vid=7"))["video_url"], CDN)

    def test_international_share_and_transient_timeout(self):
        response = flight(
            {
                "videoURL": CDN,
                "downloadURL": CDN,
                "videoURLs": {"downloadURLWithWatermark": CDN},
                "coverURL": "https://cdn.hailuoai.video/cover.jpg",
                "originFiles": [{"url": CDN + ".png"}, {"coverUrl": CDN + ".png"}, {"url": CDN + ".jpg"}],
                "desc": "测试视频",
            }
        )
        with patch(
            "requests.Session.get", side_effect=[m.requests.Timeout(), response]
        ) as get:
            x = m.parse(
                "来看看 "
                + SHARE
                + "?source-scene=shared&source-media=shared_link&flow=share。"
            )
        self.assertEqual(get.call_count, 2)
        self.assertEqual(x["source"], SHARE)
        self.assertEqual(x["video_id"], "clipABC")
        self.assertEqual(x["watermark"], "platform")
        self.assertEqual(x["video_list"], [CDN])
        self.assertEqual(x["image_list"], [CDN + ".png", CDN + ".jpg"])
        self.assertEqual(x["desc"], "测试视频")
        self.assertTrue(x["cover_url"].endswith("cover.jpg"))

    def test_variant_labels_and_missing_metadata(self):
        for name, label in [
            ("downloadURLWithAIWatermark", "ai"),
            ("downloadURLWithHailuoWatermark", "platform"),
            ("downloadURLWithWatermark", "platform"),
        ]:
            with patch(
                "requests.Session.get", return_value=flight({"videoURLs": {name: CDN}})
            ):
                x = m.parse("https://hailuoai.com/share/ai-video/demo")
            self.assertEqual(x["watermark"], label)
            self.assertEqual(x["video_url"], CDN)
        with patch(
            "requests.Session.get",
            return_value=Mock(
                status_code=200,
                text='<script type="application/ld+json">'
                + json.dumps({"@type": "VideoObject", "contentUrl": CDN})
                + "</script>",
            ),
        ):
            x = m.parse(SHARE)
        self.assertEqual(x["video_list"], [CDN])
        self.assertEqual(x["watermark"], "unknown")

    def test_domestic_watermark_aliases(self):
        variants = {
            "downloadURLWithAIWatermark": CDN,
            "downloadURLWithWatermark": CDN,
            "downloadURLWithHailuoWatermark": "https://cdn.hailuoai.com/brand.mp4",
        }
        with patch(
            "requests.Session.get",
            return_value=flight({"downloadURL": CDN, "videoURLs": variants}),
        ):
            x = m.parse("https://hailuoai.com/share/ai-video/demo")
        self.assertEqual(x["watermark"], "ai")
        self.assertEqual(x["video_url"], CDN)

    def test_direct_links_do_not_claim_to_be_watermark_free(self):
        for host in ["cdn.hailuoai.com", "cdn.hailuoai.video"]:
            url = (
                "https://"
                + host
                + "/prod/2026-04-14-15/video/demo-2_video_raw_clip.mp4"
            )
            with patch(
                "requests.Session.get", side_effect=AssertionError("no network")
            ):
                x = m.parse(url + "?signature=temporary")
            self.assertEqual(x["mode"], "direct")
            self.assertEqual(x["source"], url)
            self.assertEqual(x["watermark"], "unknown")
            self.assertIsNone(m.identify(url.replace(host, host + ".example.org")))
            self.assertFalse(m.hailuo_file(url.replace("/video/", "/../")))
            self.assertFalse(m.hailuo_file(url.replace("https:", "http:")))

    def test_incomplete_share_page_recovers_on_second_fetch(self):
        with patch(
            "requests.Session.get",
            side_effect=[
                Mock(status_code=200, text="<html></html>"),
                flight({"videoURL": CDN}),
            ],
        ) as get:
            self.assertEqual(m.parse(SHARE)["video_url"], CDN)
        self.assertEqual(get.call_count, 2)

    def test_upstream_failure_modes(self):
        with patch("requests.Session.get", side_effect=m.requests.Timeout()) as get:
            with self.assertRaises(m.requests.Timeout):
                m.parse(SHARE)
            self.assertEqual(get.call_count, 2)
        for status, code in [
            (403, "LOGIN_REQUIRED"),
            (404, "NO_MEDIA"),
            (200, "NO_MEDIA"),
        ]:
            with patch(
                "requests.Session.get",
                return_value=Mock(status_code=status, text="<html></html>"),
            ):
                self.assertEqual(m.parse(SHARE), {"error": code})

    def test_public_html_fallback(self):
        url = "https://www.douyin.com/video/12345"
        resp = Mock(
            url=url,
            content=b'<meta property="og:video" content="https://cdn.douyinvod.com/demo.mp4">',
        )
        with (
            patch.object(m.WebFetcher, "fetch_redirect_url", return_value=url),
            patch("requests.get", return_value=resp),
        ):
            data = m.parse(url)
        self.assertEqual(data["mode"], "public_html")
        self.assertEqual(data["video_url"], "https://cdn.douyinvod.com/demo.mp4")

        page = '<meta content="cover" name="twitter:image"><title>A&amp;B</title><video data-src="/v.mp4">'
        result = m.HtmlVideoExtractor.parse_page(page)
        self.assertEqual((result["title"], result["cover_url"], result["video_url"]), ("A&B", "cover", "/v.mp4"))

    def test_douyin_public_player(self):
        vid = "1234567890123456789"
        public = "https://www.iesdouyin.com/share/video/" + vid
        canonical = "https://www.douyin.com/video/" + vid
        url = "https://aweme.snssdk.com/aweme/v1/playwm/?video_id=example"
        item = {
            "aweme_id": vid,
            "desc": "离线测试 这是发布文案 #测试",
            "author": {"nickname": "示例"},
            "video": {
                "duration": 3501,
                "play_addr": {
                    "url_list": ["https://not.douyinvod.com.example.org/unsafe", url]
                },
            },
        }

        def page():
            data = {"videoInfoRes": {"item_list": [item]}}
            state = {"loaderData": {"video_(id)/page": data}}
            return Mock(
                url=public,
                status_code=200,
                content=(
                    "<script>window._ROUTER_DATA = "
                    + json.dumps(state)
                    + ";throw Error('never evaluated')</script>"
                ).encode(),
            )

        with (
            patch.object(m.WebFetcher, "fetch_redirect_url", return_value=public),
            patch("requests.get", return_value=page()),
        ):
            result = m.parse(r"5.66 复制 https\://v.douyin.com/testCode/ 口令")
        self.assertEqual(result["source"], canonical)
        self.assertEqual(result["author"], "示例")
        self.assertEqual(result["title"], "离线测试")
        self.assertEqual(result["desc"], item["desc"])
        self.assertEqual(result["video_list"], [url])
        self.assertEqual(result["duration"], 3.501)
        item["aweme_id"] = "9999999999999999999"
        with patch("requests.get", return_value=page()):
            self.assertEqual(m.parse(canonical), {"error": "NO_MEDIA"})
        with patch("requests.get", return_value=Mock(status_code=403)):
            self.assertEqual(m.parse(canonical), {"error": "LOGIN_REQUIRED"})

    def test_private_network_and_invalid_input(self):
        for x in [
            "file:///etc/hosts",
            "http://localhost:9090",
            "https://127.0.0.1",
            "http://a:pass@hailuoai.video/",
            "http://198.18.0.88",
            "https://169.254.169.254",
            "https://10.1.2.3",
        ]:
            self.assertIsNone(m.web_url(x))
        for addr in [
            "::1",
            "::ffff:127.0.0.1",
            "127.0.0.1",
            "192.168.2.2",
            "198.18.1.1",
        ]:
            with self.assertRaises(m.Blocked):
                m.audit("socket.connect", (None, (addr, 443)))
        self.assertIsNone(
            m.identify("https://hailuoai.video.example.com/share/ai-video/abc")
        )
        token = m.tls_host.set("cdn.hailuoai.video")
        try:
            self.assertTrue(m.synthetic_route("198.18.3.2", 443))
            self.assertFalse(m.synthetic_route("198.18.3.2", 80))
            self.assertFalse(m.synthetic_route("127.0.0.1", 443))
        finally:
            m.tls_host.reset(token)

    def test_bad_downloads(self):
        for resp, code in [
            (Mock(status_code=403), "VIDEO_UNAVAILABLE"),
            (Mock(status_code=200, headers={"Content-Type": "text/html"}), "NOT_VIDEO"),
            (
                Mock(status_code=200, headers={"Content-Length": str(m.MAX_VIDEO + 1)}),
                "TOO_LARGE",
            ),
            (
                Mock(
                    status_code=200,
                    headers={"Content-Length": "999"},
                    iter_content=Mock(return_value=[b"short"]),
                ),
                "VIDEO_UNAVAILABLE",
            ),
        ]:
            with tempfile.TemporaryDirectory() as temp, patch("requests.get") as req:
                req.return_value.__enter__.return_value = resp
                self.assertEqual(
                    m.download(CDN, str(Path(temp) / "video.mp4"), SHARE),
                    {"error": code},
                )


if __name__ == "__main__":
    unittest.main()
