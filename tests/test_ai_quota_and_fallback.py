import asyncio
from types import SimpleNamespace
from unittest.mock import patch

from bson import ObjectId
import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import ai_provider, ai_quota
from backend.ai_provider import Completion, GroqProvider
from backend.auth import get_current_user
from backend.config import settings
from backend.routes import ai as ai_routes


class FakeSessions:
    def __init__(self):
        self.docs = []

    async def find_one(self, query):
        return None

    async def update_one(self, query, update, upsert=False):
        self.docs.append((query, update))
        return SimpleNamespace(matched_count=1, modified_count=1)


@pytest.fixture(autouse=True)
def clean_quota():
    ai_quota.reset_ai_quota_memory()
    yield
    ai_quota.reset_ai_quota_memory()


def test_explain_caches_per_section_and_daily_limit_blocks(monkeypatch):
    user_id = str(ObjectId())
    calls = []
    topic = {
        "id": "t1",
        "slug": "python-foundations-values-and-types",
        "domain_slug": "python-foundations",
        "title": "Values & Types",
        "difficulty": "beginner",
        "prerequisites": [],
        "subtopics": [{"title": "Intro", "content_blocks": [{"type": "text", "value": "Ints and strings."}]}],
    }

    async def fake_complete(messages, model=None):
        calls.append(model)
        return Completion("Cached explanation text", "mock-model")

    monkeypatch.setattr(ai_routes, "find_topic", lambda slug: _async_val(topic))
    monkeypatch.setattr(ai_routes, "provider", SimpleNamespace(complete=fake_complete))
    monkeypatch.setattr(ai_routes, "get_collection", lambda name: FakeSessions())
    monkeypatch.setattr(ai_quota.settings, "AI_DAILY_USER_LIMIT", 1, raising=False)
    monkeypatch.setattr(ai_quota.settings, "AI_CACHE_TTL_SECONDS", 3600, raising=False)

    app = FastAPI()
    app.include_router(ai_routes.router)
    app.dependency_overrides[get_current_user] = lambda: {"id": user_id, "profile": {"experience_level": "fresher"}}

    with TestClient(app) as client:
        r1 = client.post("/ai/explain", json={"topic_slug": topic["slug"], "level": "fresher"})
        assert r1.status_code == 200
        assert r1.json()["cached"] is False
        assert len(calls) == 1

        # Second identical request hits cache and does NOT spend quota or call provider
        r2 = client.post("/ai/explain", json={"topic_slug": topic["slug"], "level": "fresher"})
        assert r2.status_code == 200
        assert r2.json()["cached"] is True
        assert len(calls) == 1

        # Different level misses cache and exceeds daily limit of 1 -> friendly 429
        r3 = client.post("/ai/explain", json={"topic_slug": topic["slug"], "level": "intermediate"})
        assert r3.status_code == 429
        assert "AI is resting" in r3.json()["error"]["message"]


def test_chat_caches_first_turn_conceptual_but_not_socratic_code(monkeypatch):
    user_id = str(ObjectId())
    stream_calls = []
    topic = {
        "id": "t1",
        "slug": "python-foundations-values-and-types",
        "domain_slug": "python-foundations",
        "title": "Values & Types",
        "difficulty": "beginner",
        "prerequisites": [],
        "subtopics": [{"title": "Intro", "content_blocks": [{"type": "text", "value": "Ints and strings."}]}],
    }

    async def fake_stream(messages):
        stream_calls.append(messages)
        yield "Clean conceptual answer."

    monkeypatch.setattr(ai_routes, "find_topic", lambda slug: _async_val(topic))
    monkeypatch.setattr(ai_routes, "provider", SimpleNamespace(stream=fake_stream))
    monkeypatch.setattr(ai_routes, "get_collection", lambda name: FakeSessions())
    monkeypatch.setattr(ai_quota.settings, "AI_DAILY_USER_LIMIT", 10, raising=False)

    app = FastAPI()
    app.include_router(ai_routes.router)
    app.dependency_overrides[get_current_user] = lambda: {"id": user_id, "profile": {"experience_level": "fresher"}}

    with TestClient(app) as client:
        c1 = client.post("/ai/chat", json={"topic_slug": topic["slug"], "message": "What is int vs str?"})
        assert c1.status_code == 200 and "Clean conceptual answer." in c1.text
        c2 = client.post("/ai/chat", json={"topic_slug": topic["slug"], "message": "What is int vs str?"})
        assert c2.status_code == 200 and "Clean conceptual answer." in c2.text
        assert len(stream_calls) == 1

        # Socratic debugging with code never hits shared cache
        c3 = client.post("/ai/chat", json={"topic_slug": topic["slug"], "message": "What is int vs str?", "socratic": True, "code": "x=1"})
        assert c3.status_code == 200
        assert len(stream_calls) == 2


def test_provider_falls_back_to_configured_free_provider_on_groq_429(monkeypatch):
    seen_urls = []

    def handler(request):
        seen_urls.append(str(request.url))
        if "api.groq.com" in str(request.url):
            return httpx.Response(429, json={"error": "rate_limit"})
        return httpx.Response(200, json={"choices": [{"message": {"content": "Fallback ok"}, "finish_reason": "stop"}]})

    async def no_sleep(_):
        return None

    monkeypatch.setattr(settings, "GROQ_API_KEY", "groq-key")
    monkeypatch.setattr(settings, "GROQ_MAX_RETRIES", 0)
    monkeypatch.setattr(settings, "OPENROUTER_API_KEY", "or-key", raising=False)
    monkeypatch.setattr(settings, "OPENROUTER_MODEL", "meta-llama/llama-3.3-70b-instruct:free", raising=False)
    monkeypatch.setattr(settings, "CEREBRAS_API_KEY", "", raising=False)
    monkeypatch.setattr(settings, "MISTRAL_API_KEY", "", raising=False)
    monkeypatch.setattr(settings, "GEMINI_API_KEY", "", raising=False)

    client = GroqProvider(transport=httpx.MockTransport(handler), sleep=no_sleep)
    res = asyncio.run(client.complete([{"role": "user", "content": "hi"}]))
    assert res.text == "Fallback ok"
    assert res.model == "meta-llama/llama-3.3-70b-instruct:free"
    assert any("openrouter.ai" in u for u in seen_urls)


async def _async_val(v):
    return v
