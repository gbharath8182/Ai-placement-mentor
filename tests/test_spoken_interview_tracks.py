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
    class TopicsFakeColl:
        def find(self, query):
            docs = [{"title": "Bias-Variance Tradeoff"}, {"title": "Regularization"}]

            class Cur:
                def limit(self, _):
                    return self

                def __aiter__(self):
                    self._it = iter(docs)
                    return self

                async def __anext__(self):
                    try:
                        return next(self._it)
                    except StopIteration:
                        raise StopAsyncIteration

            return Cur()

    colls = {
        "spoken_interview_sessions": Collection(),
        "domains": Collection([{"_id": "ml", "slug": "machine-learning", "title": "Machine Learning"}]),
        "topics": TopicsFakeColl(),
        "domain_details": Collection(),
    }
    monkeypatch.setattr(spoken, "get_collection", colls.__getitem__)
    monkeypatch.setattr(spoken.settings, "GROQ_API_KEY", "offline-test-key")

    async def no_ai_fallback(*args, **kwargs):
        raise RuntimeError("trigger deterministic fallback")

    monkeypatch.setattr(spoken.provider, "structured", no_ai_fallback)

    with TestClient(_app(colls)) as client:
        tech = client.post("/mock-interview/spoken/start", json={
            "domain_slug": "machine-learning",
            "interview_type": "technical",
            "difficulty": "intermediate",
            "num_questions": 5,
            "voice": "hannah",
            "consent": True,
        })
        assert tech.status_code == 200
        tb = tech.json()
        assert "Machine Learning" in tb["question"]
        assert ("Bias-Variance Tradeoff" in tb["question"] or "Regularization" in tb["question"])
        assert "project you are proud of" not in tb["question"].casefold()
        assert len(tb["question"]) <= 190
        assert tb["stage_label"] == "Domain / Project Opener"
        assert len(tb["stages"]) == 5

        comm = client.post("/mock-interview/spoken/start", json={
            "domain_slug": "machine-learning",
            "interview_type": "communication",
            "difficulty": "fresher",
            "num_questions": 3,
            "voice": "diana",
            "consent": True,
        })
        assert comm.status_code == 200
        assert "simple language" in comm.json()["question"].casefold()

        hr = client.post("/mock-interview/spoken/start", json={
            "domain_slug": "machine-learning",
            "interview_type": "hr",
            "difficulty": "fresher",
            "num_questions": 3,
            "voice": "autumn",
            "consent": True,
        })
        assert hr.status_code == 200
        assert "adapted quickly" in hr.json()["question"].casefold()

        coding = client.post("/mock-interview/spoken/start", json={
            "domain_slug": "machine-learning",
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
            "domain_slug": "machine-learning",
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
    spoken_inputs = []
    async def capture_speak(text, voice):
        spoken_inputs.append((text, voice))
        return wav_bytes()
    monkeypatch.setattr(spoken, "audio_provider", SimpleNamespace(speak=capture_speak))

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
        speech_res = client.post("/mock-interview/spoken/speech", json={"session_id": start["session_id"], "question_number": 2})
        assert speech_res.status_code == 200
        assert len(spoken_inputs[0][0]) <= 195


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


def test_proctor_integrity_warnings_log_and_terminate_at_three(monkeypatch):
    colls = {
        "spoken_interview_sessions": Collection(),
        "domains": Collection([{"_id": "py", "slug": "python-foundations", "title": "Python"}]),
    }
    monkeypatch.setattr(spoken, "get_collection", colls.__getitem__)
    monkeypatch.setattr(spoken.settings, "GROQ_API_KEY", "offline-test-key")

    async def no_ai_fallback(*args, **kwargs):
        raise RuntimeError("trigger deterministic fallback")

    monkeypatch.setattr(spoken.provider, "structured", no_ai_fallback)

    with TestClient(_app(colls)) as client:
        start = client.post("/mock-interview/spoken/start", json={
            "domain_slug": "python-foundations",
            "interview_type": "technical",
            "difficulty": "intermediate",
            "num_questions": 5,
            "proctored": True,
            "consent": True,
        }).json()
        sid = start["session_id"]

        w1 = client.post("/mock-interview/spoken/integrity", json={"session_id": sid, "event_type": "fullscreen_exit"})
        assert w1.status_code == 200 and w1.json() == {"warnings": 1, "max_warnings": 3, "terminated": False}

        w2 = client.post("/mock-interview/spoken/integrity", json={"session_id": sid, "event_type": "tab_switch"})
        assert w2.status_code == 200 and w2.json() == {"warnings": 2, "max_warnings": 3, "terminated": False}

        w3 = client.post("/mock-interview/spoken/integrity", json={"session_id": sid, "event_type": "window_blur"})
        assert w3.status_code == 200 and w3.json() == {"warnings": 3, "max_warnings": 3, "terminated": True}

        ended = client.get(f"/mock-interview/spoken/session/{sid}").json()
        assert ended["status"] == "ended"
        assert ended["summary"]["integrity"]["proctored"] is True
        assert ended["summary"]["integrity"]["warnings"] == 3
        assert ended["summary"]["integrity"]["ended_by_proctor"] is True


def test_practice_mode_is_default_and_does_not_penalize_integrity(monkeypatch):
    colls = {
        "spoken_interview_sessions": Collection(),
        "domains": Collection([{"_id": "py", "slug": "python-foundations", "title": "Python"}]),
    }
    monkeypatch.setattr(spoken, "get_collection", colls.__getitem__)
    monkeypatch.setattr(spoken.settings, "GROQ_API_KEY", "offline-test-key")

    async def no_ai_fallback(*args, **kwargs):
        raise RuntimeError("trigger deterministic fallback")

    monkeypatch.setattr(spoken.provider, "structured", no_ai_fallback)

    with TestClient(_app(colls)) as client:
        start = client.post("/mock-interview/spoken/start", json={
            "domain_slug": "python-foundations",
            "interview_type": "technical",
            "difficulty": "intermediate",
            "num_questions": 5,
            "consent": True,
        }).json()
        assert start["proctored"] is False
        sid = start["session_id"]

        for event in ("fullscreen_exit", "tab_switch", "window_blur", "tab_switch"):
            res = client.post("/mock-interview/spoken/integrity", json={"session_id": sid, "event_type": event})
            assert res.status_code == 200
            assert res.json()["warnings"] == 0
            assert res.json()["terminated"] is False

        session = client.get(f"/mock-interview/spoken/session/{sid}").json()
        assert session["status"] == "active"
        assert session["proctored"] is False
        assert session["summary"] is None

        ended = client.post("/mock-interview/spoken/end", json={"session_id": sid}).json()
        assert ended["summary"]["integrity"]["proctored"] is False
        assert ended["summary"]["integrity"]["warnings"] == 0
        assert ended["summary"]["integrity"]["ended_by_proctor"] is False


def test_spoken_progress_delta_computes_transcript_deltas(monkeypatch):
    sessions_data = [
        {
            "_id": "s2",
            "user_id": USER["id"],
            "created_at": "2026-12-16T10:00:00Z",
            "turns": [
                {
                    "metrics": {"filler_phrases": 2, "hedge_phrases": 0, "avg_words_per_sentence": 14.0},
                    "review": {"clarity": 9, "relevance": 9, "specificity": 8, "technical_reasoning": 8},
                }
            ],
        },
        {
            "_id": "s1",
            "user_id": USER["id"],
            "created_at": "2026-12-10T10:00:00Z",
            "turns": [
                {
                    "metrics": {"filler_phrases": 9, "hedge_phrases": 3, "avg_words_per_sentence": 26.0},
                    "review": {"clarity": 6, "relevance": 7, "specificity": 6, "technical_reasoning": 6},
                }
            ],
        },
    ]

    colls = {"spoken_interview_sessions": Collection(sessions_data)}
    monkeypatch.setattr(spoken, "get_collection", colls.__getitem__)

    with TestClient(_app(colls)) as client:
        res = client.get("/mock-interview/spoken/progress")
        assert res.status_code == 200
        body = res.json()
        assert body["answered_sessions_count"] == 2
        delta = body["delta"]
        assert delta["filler_delta"] == -7.0
        assert delta["baseline_filler_avg"] == 9.0
        assert delta["latest_filler_avg"] == 2.0
        assert delta["score_delta"] > 0
        assert "dropped 9.0 → 2.0" in delta["headline"]
