from unittest.mock import patch

from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from fastapi.testclient import TestClient

from backend.auth import create_access_token
from backend.config import settings
from backend.main import app
from backend.middleware import SafetyMiddleware, StreamingSafeGZipMiddleware


def test_gzip_compresses_large_catalog_and_static_assets():
    client = TestClient(app)
    dsa = client.get("/dsa/problems", headers={"Accept-Encoding": "gzip"})
    assert dsa.status_code == 200
    assert dsa.headers.get("content-encoding") == "gzip"
    wire = int(dsa.headers["content-length"])
    decoded = len(dsa.content)
    assert decoded > 50_000
    assert wire < decoded * 0.35

    asset = client.get("/static/js/app-shell.js", headers={"Accept-Encoding": "gzip"})
    assert asset.status_code == 200
    assert asset.headers.get("content-encoding") == "gzip"


def test_etag_and_304_not_modified_for_catalog_dsa_and_static():
    client = TestClient(app)
    for path in ("/curriculum", "/dsa/problems", "/static/js/app-shell.js"):
        first = client.get(path)
        assert first.status_code == 200
        etag = first.headers.get("etag")
        assert etag
        second = client.get(path, headers={"If-None-Match": etag})
        assert second.status_code == 304
        assert second.content == b""


def test_streaming_safe_gzip_skips_sse_endpoint():
    mini = FastAPI()
    mini.add_middleware(StreamingSafeGZipMiddleware, minimum_size=10)

    @mini.post("/ai/chat")
    async def sse():
        payload = "data: " + ("hello " * 40) + "\n\n"
        return StreamingResponse(iter([payload.encode("utf-8")]), media_type="text/event-stream")

    @mini.get("/large")
    async def large():
        return {"text": "compress me " * 100}

    with TestClient(mini) as client:
        r_sse = client.post("/ai/chat", headers={"Accept-Encoding": "gzip"})
        assert r_sse.status_code == 200
        assert "content-encoding" not in r_sse.headers
        assert "data: hello" in r_sse.text

        r_json = client.get("/large", headers={"Accept-Encoding": "gzip"})
        assert r_json.status_code == 200
        assert r_json.headers.get("content-encoding") == "gzip"


def test_rate_limiter_separates_verified_users_behind_shared_nat_ip():
    mini = FastAPI()
    mini.add_middleware(SafetyMiddleware)

    @mini.get("/catalog/search")
    async def search():
        return {"results": []}

    secret = "unit-test-only-signing-key-32-chars-min"
    with patch.object(settings, "JWT_SECRET", secret), patch.object(settings, "API_RATE_LIMIT", 1):
        alice = create_access_token({"sub": "alice@example.com", "uid": "alice-id"})
        bob = create_access_token({"sub": "bob@example.com", "uid": "bob-id"})
        with TestClient(mini) as client:
            assert client.get("/catalog/search", headers={"Authorization": f"Bearer {alice}"}).status_code == 200
            assert client.get("/catalog/search", headers={"Authorization": f"Bearer {alice}"}).status_code == 429
            # Bob shares the exact same client IP (e.g. college NAT lab) but has his own user bucket
            assert client.get("/catalog/search", headers={"Authorization": f"Bearer {bob}"}).status_code == 200
            # Cookie-based auth uses the same verified per-user bucket
            client.cookies.set("access_token", alice)
            assert client.get("/catalog/search").status_code == 429
            client.cookies.clear()
            # Forged/invalid token falls back to shared IP bucket safely
            assert client.get("/catalog/search", headers={"Authorization": "Bearer forged.invalid.jwt"}).status_code == 200
            assert client.get("/catalog/search", headers={"Authorization": "Bearer forged.invalid.jwt"}).status_code == 429
