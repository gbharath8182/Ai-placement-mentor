import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

from fastapi import FastAPI
from fastapi.testclient import TestClient
import httpx

from backend.auth import get_current_user
from backend.interview_audio import InterviewAudio
from backend.routes import spoken_interview as spoken
from tests.test_spoken_interview import Collection, USER, wav_bytes


def _app(collections):
    app = FastAPI()
    app.include_router(spoken.router)
    app.dependency_overrides[get_current_user] = lambda: USER
    return app


def test_domain_and_track_specific_openers_and_stage_criteria(monkeypatch):
    colls = {
        "spoken_interview_sessions": Collection(),
        "domains": Collection([{"_id": "py", "slug": "python-foundations", "title": "Python Foundations"}]),
    }
    monkeypatch.setattr(spoken, "get_collection", colls.__getitem__)
    monkeypatch.setattr(spoken.settings, "GROQ_API_KEY", "offline-test-key")

    with TestClient(_app(colls)) as client:
        tech = client.post("/mock-interview/spoken/start", json={
            "domain_slug": "python-foundations",
            "interview_type": "technical",
            "difficulty": "intermediate",
            "num_questions": 5,
            "voice": "hannah",
            "consent": True,
        })
        assert tech.status_code == 200
        tb = tech.json()
        assert "Python Foundations" in tb["question"]
        assert "project you are proud of" not in tb["question"].casefold()
        assert len(tb["question"]) <= 190
        assert tb["stage_label"] == "Domain / Project Opener"
        assert len(tb["stages"]) == 5

        coding = client.post("/mock-interview/spoken/start", json={
            "domain_slug": "python-foundations",
            "interview_type": "coding",
            "difficulty": "advanced",
            "num_questions": 3,
            "voice": "diana",
            "consent": True,
        })
        assert coding.status_code == 200
        cb = coding.json()
        assert "complexity" in cb["question"].casefold()
        assert len(cb["stages"]) == 3

        beh = client.post("/mock-interview/spoken/start", json={
            "domain_slug": "python-foundations",
            "interview_type": "behavioral",
            "difficulty": "fresher",
            "num_questions": 8,
            "voice": "autumn",
            "consent": True,
        })
        assert beh.status_code == 200
        bb = beh.json()
        assert len(bb["stages"]) == 8
        assert "bug" in bb["question"].casefold() or "disagreement" in bb["question"].casefold()


def test_long_llm_followup_and_near_quote_succeed_without_503(monkeypatch):
    colls = {
        "spoken_interview_sessions": Collection(),
        "domains": Collection([{"_id": "py", "slug": "python-foundations", "title": "Python Foundations"}]),
    }
    monkeypatch.setattr(spoken, "get_collection", colls.__getitem__)
    monkeypatch.setattr(spoken.settings, "GROQ_API_KEY", "offline-test-key")

    async def fake_structured(messages, schema, **kwargs):
        long_q = (
            "Since you built Redis caching with six-hour expiration in Python, how did you prevent cache stampede "
            "during cold restarts and verify eviction latency under concurrent traffic spikes across workers?"
        )
        return schema.model_validate({
            "next_question": long_q,
            "context_quote": "Redis caching expiration",
            "clarity": 8,
            "relevance": 8,
            "specificity": 7,
            "technical_reasoning": 8,
            "strengths": ["Named concrete caching strategy"],
            "improvements": ["Measure hit ratio"],
            "practice": "Explain cache invalidation in 60s.",
        }), "mock-model"

    monkeypatch.setattr(spoken.provider, "structured", fake_structured)

    with TestClient(_app(colls)) as client:
        start = client.post("/mock-interview/spoken/start", json={
            "domain_slug": "python-foundations",
            "interview_type": "technical",
            "difficulty": "intermediate",
            "num_questions": 5,
            "consent": True,
        }).json()

        ans = client.post("/mock-interview/spoken/answer", json={
            "session_id": start["session_id"],
            "question_number": 1,
            "answer": "We added a Redis caching layer with a six-hour expiration window to drop API latency.",
            "delivery": "spoken",
            "duration_seconds": 25.0,
        })
        assert ans.status_code == 200
        body = ans.json()
        assert 10 <= len(body["question"]) <= 190
        assert body["question_number"] == 2
        assert body["stage_label"] == "Core Internals & Fundamentals"


def test_audio_speak_clamps_long_text_safely(monkeypatch):
    monkeypatch.setattr("backend.interview_audio.settings.GROQ_API_KEY", "offline-test-key")
    seen_inputs = []

    def handler(request):
        import json
        seen_inputs.append(json.loads(request.content)["input"])
        return httpx.Response(200, content=wav_bytes(), headers={"Content-Type": "audio/wav"})

    audio = InterviewAudio(transport=httpx.MockTransport(handler))
    long_text = "`Backticks` and *markdown* " + ("word " * 55) + "?"
    wav = asyncio.run(audio.speak(long_text, "hannah"))
    assert len(wav) > 40
    assert len(seen_inputs[0]) <= 200
    assert "`" not in seen_inputs[0] and "*" not in seen_inputs[0]
