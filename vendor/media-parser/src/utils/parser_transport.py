"""解析尝试的请求上下文；时间预算与会话均不跨请求共享。"""

import time
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from urllib.parse import urlparse

import requests
from urllib3.util import Timeout


class ParseFailure(requests.RequestException):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


@dataclass
class Attempt:
    deadline: float
    cookie_required: bool = False
    sessions: list = field(default_factory=list)

    def check(self):
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            raise ParseFailure(504, "PARSE_TIMEOUT", "解析超时，请稍后重试")
        return remaining


_current_attempt = ContextVar("parser_attempt", default=None)


def current_attempt():
    return _current_attempt.get()


def report_cookie_required():
    attempt = current_attempt()
    if attempt:
        attempt.cookie_required = True


@contextmanager
def attempt_context(attempt):
    token = _current_attempt.set(attempt)
    try:
        yield attempt
    finally:
        for session in attempt.sessions:
            session.close()
        _current_attempt.reset(token)


class ParserSession(requests.Session):
    def __init__(self):
        super().__init__()
        self.attempt = current_attempt()
        self.isolate_cookies = False
        self.trust_env = False
        if self.attempt:
            self.attempt.sessions.append(self)

    def request(self, method, url, **kwargs):
        # 清理顶层调用间的 Cookie，但同一调用的重定向仍使用 Requests 原生 Cookie 行为。
        if self.isolate_cookies:
            self.cookies.clear()
        try:
            return super().request(method, url, **kwargs)
        finally:
            if self.isolate_cookies:
                self.cookies.clear()

    def send(self, request, **kwargs):
        attempt = self.attempt
        if not attempt:
            return super().send(request, **kwargs)
        remaining = attempt.check()
        kwargs["proxies"] = {}
        timeout = kwargs.get("timeout")
        if isinstance(timeout, Timeout):
            connect, read = timeout.connect_timeout, timeout.read_timeout
        elif isinstance(timeout, tuple):
            connect, read = timeout
        else:
            connect = read = timeout
        kwargs["timeout"] = Timeout(
            total=remaining,
            connect=min(connect or remaining, remaining),
            read=min(read or remaining, remaining),
        )
        try:
            response = super().send(request, **kwargs)
        finally:
            attempt.check()
        target = response.headers.get('Location') or response.url
        path = urlparse(target).path.lower()
        if any(part in path.split('/') for part in ('login', 'signin', 'captcha', 'verify')):
            report_cookie_required()
        return response
