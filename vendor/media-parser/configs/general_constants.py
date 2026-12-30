import json
from pathlib import Path

business_config = json.loads(Path(__file__).with_name("business_config.json").read_text(encoding="utf-8"))

# Keep exact hosts, including short links. A platform name never grants access to arbitrary subdomains.
DOMAIN_TO_NAME = {host: site for site, hosts in business_config["PLATFORMS"].items() for host in hosts}

_WINDOWS = "Windows NT 10.0; Win64; x64"
_MAC = "Macintosh; Intel Mac OS X 10_15_7"
_LINUX = "X11; Linux x86_64"
_ANDROID = "Linux; Android 10; SM-G981B"
_IPHONE = "iPhone; CPU iPhone"
_CHROME = "Chrome/91.0.4472.124"
_EDGE = " Edg/91.0.864.59"
_OPERA = " OPR/77.0.4054.203"


def _chromium(system, browser=_CHROME, mobile=False):
    kind = "Mobile " if mobile else ""
    return f"Mozilla/5.0 ({system}) AppleWebKit/537.36 (KHTML, like Gecko) {browser} {kind}Safari/537.36"


def _ios(device, browser="Version/14.1.1", safari="604.1"):
    return (f"Mozilla/5.0 ({device} OS 14_6 like Mac OS X) AppleWebKit/605.1.15 "
            f"(KHTML, like Gecko) {browser} Mobile/15E148 Safari/{safari}")


def _firefox(system, gecko="20100101"):
    return f"Mozilla/5.0 ({system}; rv:90.0) Gecko/{gecko} Firefox/90.0"


USER_AGENT_PC = [
    _chromium(_WINDOWS),
    _firefox(_WINDOWS),
    _chromium(_WINDOWS) + _EDGE,
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/14.1.1 Safari/605.1.15",
    _chromium(_WINDOWS) + _OPERA,
    "Mozilla/5.0 (Windows NT 10.0; WOW64; Trident/7.0; rv:11.0) like Gecko",
    _chromium(_MAC),
    _firefox("Macintosh; Intel Mac OS X 10.15"),
    _chromium(_MAC) + _EDGE,
    _chromium(_MAC) + _OPERA,
    _chromium(_LINUX),
    _firefox(_LINUX),
    _chromium(_LINUX) + _OPERA,
]
USER_AGENT_M = [
    _ios(_IPHONE),
    _ios(_IPHONE, "CriOS/91.0.4472.124"),
    _ios(_IPHONE, "FxiOS/34.0", "605.1.15"),
    _ios("iPad; CPU"),
    _chromium(_ANDROID, mobile=True),
    _firefox("Android 10; Mobile", "90.0"),
    _chromium(_ANDROID, "SamsungBrowser/14.2 " + _CHROME, mobile=True),
    _ios(_IPHONE, "OPiOS/77.0.4054.203"),
    _chromium(_ANDROID, "UCBrowser/13.4.0.1302", mobile=True),
    _chromium(_ANDROID, mobile=True) + " EdgA/46.3.4.5155",
    _chromium("Linux; Android 10; SM-T810"),
    _firefox("Android 10; Tablet", "90.0"),
    _ios("iPod; CPU iPhone"),
]
business_config.update(DOMAIN_TO_NAME=DOMAIN_TO_NAME, USER_AGENT_PC=USER_AGENT_PC, USER_AGENT_M=USER_AGENT_M)
