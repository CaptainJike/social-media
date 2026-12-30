"""按平台加载单个解析器。平台名来自域名表，导入路径仅来自源码清单。"""
from functools import cache
from importlib import import_module
from pkgutil import iter_modules

from src import parsers


BUILTINS = {
    "AcFun": ("acfun", "AcfunParser"),
    "哔哩哔哩": ("bilibili", "BilibiliParser"),
    "星绘AI": ("butterflyai", "ButterflyAIParser"),
    "得物": ("dewu", "DewuParser"),
    "海螺AI": ("hailuo", "HailuoParser"),
    "好看视频": ("haokan", "HaokanParser"),
    "虎牙": ("huya", "HuyaParser"),
    "即梦AI": ("jimeng", "JimengParser"),
    "可灵AI": ("kling", "KlingParser"),
    "快手": ("kuaishou", "KuaishouParser"),
    "梨视频": ("lishipin", "LishipinParser"),
    "网易LOFTER": ("lofter", "LofterParser"),
    "绿洲": ("lvzhou", "LvzhouParser"),
    "美拍": ("meipai", "MeipaiParser"),
    "网易云音乐": ("netease_music", "NeteaseMusicParser"),
    "配音秀": ("peiyinxiu", "PeiyinxiuParser"),
    "松果时刻": ("pinecone_moment", "PineconeMomentParser"),
    "皮皮搞笑": ("pipigaoxiao", "PipigaoxiaoParser"),
    "皮皮虾": ("pipixia", "PipixiaParser"),
    "通义千问": ("qianwen", "QianwenParser"),
    "QQ音乐": ("qqmusic", "QQMusicParser"),
    "汽水音乐": ("qsmusic", "QSMusicParser"),
    "全民K歌": ("quanminkge", "QuanminkgeParser"),
    "夸克AI": ("quark_ai", "QuarkAIParser"),
    "Soul": ("soul", "SoulParser"),
    "视频号": ("wechat_channels", "WeChatChannelsParser"),
    "微信公众号": ("wechat_mp", "WechatMpParser"),
    "微博": ("weibo", "WeiboParser"),
    "微视": ("weishi", "WeishiParser"),
    "小红书": ("xiaohongshu", "XiaohongshuParser"),
    "小云雀AI": ("xiaoyunque", "XiaoyunqueParser"),
    "腾讯元宝": ("yuanbao", "YuanbaoParser"),
    "知乎": ("zhihu", "ZhihuParser"),
    "最右": ("zuiyou", "ZuiyouParser"),
}
_extensions = {}


def register_parser(*names):
    """兼容另行安装的本地解析器。"""
    def register(cls):
        for name in names:
            _extensions[name] = cls
        return cls
    return register


@cache
def _load_extensions():
    builtins = {name + "_parser" for name, _ in BUILTINS.values()}
    for _, module, _ in iter_modules(parsers.__path__):
        if module not in builtins and module != "base_parser" and not module.startswith("_"):
            import_module(f"src.parsers.{module}")


class ParserFactory:
    @staticmethod
    def get_parser_class(platform):
        if platform in BUILTINS:
            module, name = BUILTINS[platform]
            return getattr(import_module(f"src.parsers.{module}_parser"), name)
        _load_extensions()
        return _extensions.get(platform)
