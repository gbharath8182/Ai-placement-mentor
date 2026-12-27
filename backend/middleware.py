import time
import uuid
import logging
from http.cookies import SimpleCookie
from time import perf_counter
from collections import OrderedDict, deque

import jwt
from starlette.middleware.gzip import GZipMiddleware
from starlette.responses import JSONResponse

from backend.config import settings


def etag_matches(header_value: str | None, etag: str) -> bool:
    """Return True if an HTTP If-None-Match header matches the given weak/strong ETag."""
    if not header_value or not etag:
        return False
    target = etag.removeprefix("W/").strip()
    for token in header_value.split(","):
        candidate = token.strip()
        if candidate == "*" or candidate == etag or candidate.removeprefix("W/").strip() == target:
            return True
    return False


def _verified_access_user_key(headers: dict) -> str | None:
    """Extract a rate-limit bucket key ONLY from a signature-verified access JWT."""
    if not settings.JWT_SECRET:
        return None
    token = ""
    auth_header = headers.get(b"authorization", b"").decode("latin-1").strip()
    if auth_header.lower().startswith("bearer "):
        token = auth_header[7:].strip()
    else:
        raw_cookie = headers.get(b"cookie", b"").decode("latin-1")
        if raw_cookie:
            jar = SimpleCookie()
            try:
                jar.load(raw_cookie)
                morsel = jar.get("access_token")
                if morsel and morsel.value:
                    token = morsel.value.strip()
            except Exception:
                return None
    if not token or len(token) > 8192:
        return None
    try:
        payload = jwt.decode(
            token,
            settings.JWT_SECRET,
            algorithms=[settings.JWT_ALGORITHM],
            options={"require": ["exp", "sub", "type"]},
        )
        if payload.get("type") != "access":
            return None
        ident = payload.get("uid") or payload.get("sub")
        if isinstance(ident, str) and 1 <= len(ident) <= 254:
            return f"user:{ident}"
    except Exception:
        return None
    return None


class StreamingSafeGZipMiddleware:
    """Apply GZip compression to JSON/HTML/static assets while never buffering SSE streams."""

    def __init__(self, app, minimum_size: int = 500, compresslevel: int = 5):
        self.app = app
        self.gzip_app = GZipMiddleware(app, minimum_size=minimum_size, compresslevel=compresslevel)

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        path = scope.get("path", "/")
        headers = dict(scope.get("headers", []))
        accept = headers.get(b"accept", b"").lower()
        if path.startswith(("/ai/chat", "/ai/explain")) or b"text/event-stream" in accept:
            return await self.app(scope, receive, send)
        return await self.gzip_app(scope, receive, send)


class SafetyMiddleware:
    def __init__(self, app):
        self.app = app
        self.windows = OrderedDict()

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = dict(scope.get("headers", []))
        method = scope.get("method", "GET")
        path = scope.get("path", "/")
        started = perf_counter()
        response_status = 500

        async def secure_send(message):
            nonlocal response_status
            if message["type"] == "http.response.start":
                response_status = message["status"]
                response_headers = list(message.get("headers", []))
                response_headers.extend([
                    (b"x-content-type-options", b"nosniff"), (b"referrer-policy", b"no-referrer"),
                    (b"x-frame-options", b"DENY"), (b"x-request-id", request_id),
                    (b"permissions-policy", b"camera=(self), microphone=(self), geolocation=()"),
                ])
                private = b"authorization" in headers or path.startswith(("/auth/", "/ai/", "/resume/", "/mock-interview/", "/progress/", "/learning/", "/workspace/", "/activity/", "/analytics/", "/aptitude/", "/fundamentals/", "/prep-plan"))
                always_fresh = path in {"/sw.js", "/mock-interview", "/dashboard", "/analytics"}
                if private or always_fresh:
                    response_headers = [(key, value) for key, value in response_headers if key.lower() != b"cache-control"]
                    response_headers.append((b"cache-control", b"no-store"))
                elif path.startswith("/static/"):
                    response_headers = [(key, value) for key, value in response_headers if key.lower() != b"cache-control"]
                    response_headers.append((b"cache-control", b"no-cache, must-revalidate"))
                elif not any(key.lower() == b"cache-control" for key, value in response_headers):
                    response_headers.append((b"cache-control", b"no-cache"))
                message = {**message, "headers": response_headers}
            await send(message)
            if message["type"] == "http.response.body" and not message.get("more_body", False) and not path.startswith(("/static/", "/health/")):
                route = getattr(scope.get("route"), "path", "unmatched")
                logging.getLogger("uvicorn.error").info(
                    "request_id=%s method=%s route=%s status=%d duration_ms=%d",
                    request_id.decode("ascii"), method, route, response_status, (perf_counter() - started) * 1000,
                )

        request_id = uuid.uuid4().hex.encode("ascii")
        write = method in {"POST", "PATCH", "PUT", "DELETE"}
        if write:
            origin = headers.get(b"origin", b"").decode("latin-1")
            if origin and origin not in settings.ALLOWED_ORIGINS:
                return await JSONResponse({"detail": "Request origin is not allowed."}, status_code=403)(scope, receive, secure_send)
        limited_write = write and path.startswith(("/auth/", "/ai/", "/resume/", "/mock-interview/", "/practice/", "/learning/", "/aptitude/", "/prep-plan"))
        limited_read = method == "GET" and path in {"/catalog/search", "/workspace/overview"}
        if limited_write or limited_read:
            now = time.monotonic()
            ip = (scope.get("client") or ("unknown",))[0]
            group = "auth" if path.startswith("/auth/") else "read" if limited_read else "api"
            # Authenticated non-auth routes key by verified user ID so classmates behind
            # one shared college NAT IP do not collide on API_RATE_LIMIT.
            subject = ip if group == "auth" else (_verified_access_user_key(headers) or ip)
            key = (subject, group)
            window = self.windows.setdefault(key, deque())
            self.windows.move_to_end(key)
            while window and now - window[0] >= 60:
                window.popleft()
            limit = settings.AUTH_RATE_LIMIT if group == "auth" else settings.API_RATE_LIMIT
            if len(window) >= limit:
                return await JSONResponse({"detail": "Too many requests. Please wait a minute and retry."}, status_code=429, headers={"Retry-After": "60"})(scope, receive, secure_send)
            window.append(now)
            if len(self.windows) > 10000:
                self.windows.popitem(last=False)

        await self.app(scope, receive, secure_send)
