import json
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.auth import get_current_user
from backend.routes import mock_interview, spoken_interview
from tests.test_interview import FakeCollection
from tests.test_spoken_interview import Collection as SpokenCollection


def test_text_mock_interview_grounds_questions_in_project_context(monkeypatch):
    seen_prompts = []

    class GeneratedQ:
        question = "Why did your placement tracker use HttpOnly refresh token rotation?"
        category = "technical" if False else "judgment"
        difficulty = "beginner"

        def model_dump(self):
            return {"question": self.question, "category": self.category, "difficulty": self.difficulty}

    async def fake_structured(messages, schema, **kwargs):
        seen_prompts.append(messages)
        return GeneratedQ(), "mock-model"

    colls = {
        "domain_details": FakeCollection([{
            "_id": "d1",
            "domain_slug": "python-foundations",
            "title": "Python",
            "topics": [{"name": "Auth"}],
            "skills_required": ["FastAPI"],
            "interview_prep": {"hr_questions": ["Generic pool question?"]},
        }]),
        "interview_sessions": FakeCollection(),
    }
    monkeypatch.setattr(mock_interview, "get_collection", colls.__getitem__)
    monkeypatch.setattr(mock_interview.provider, "structured", fake_structured)

    app = FastAPI()
    app.include_router(mock_interview.router)
    app.dependency_overrides[get_current_user] = lambda: {"id": "u1"}

    with TestClient(app) as client:
        res = client.post("/mock-interview/start", json={
            "domain_slug": "python-foundations",
            "mode": "mixed",
            "num_questions": 3,
            "project_context": "Built FastAPI auth with HttpOnly rotating refresh tokens and Atlas M0 pruning.",
        })
        assert res.status_code == 200
        assert "refresh token rotation" in res.json()["question"]
        assert seen_prompts and "HttpOnly rotating refresh tokens" in seen_prompts[0][0]["content"]


def test_spoken_interview_grounds_opening_and_followup_in_project_context(monkeypatch):
    seen_answer_prompts = []

    class Review:
        next_question = "How did your Redis cache invalidate stale project entries?"
        context_quote = "Redis cache"
        clarity = 8
        relevance = 8
        specificity = 7
        technical_reasoning = 8
        strengths = ["Concrete architecture"]
        improvements = ["Add latency baseline"]
        practice = "Compare cache hit vs miss path in 60s."

        def model_dump(self, exclude=None):
            data = {
                "next_question": self.next_question,
                "context_quote": self.context_quote,
                "clarity": self.clarity,
                "relevance": self.relevance,
                "specificity": self.specificity,
                "technical_reasoning": self.technical_reasoning,
                "strengths": self.strengths,
                "improvements": self.improvements,
                "practice": self.practice,
            }
            for k in (exclude or set()):
                data.pop(k, None)
            return data

    async def fake_structured(messages, schema, **kwargs):
        seen_answer_prompts.append(messages)
        return Review(), "mock-model"

    colls = {
        "spoken_interview_sessions": SpokenCollection(),
        "domains": SpokenCollection([{"_id": "py", "slug": "python-foundations", "title": "Python"}]),
    }
    monkeypatch.setattr(spoken_interview, "get_collection", colls.__getitem__)
    monkeypatch.setattr(spoken_interview.settings, "GROQ_API_KEY", "offline-test-key")
    monkeypatch.setattr(spoken_interview.provider, "structured", fake_structured)

    app = FastAPI()
    app.include_router(spoken_interview.router)
    app.dependency_overrides[get_current_user] = lambda: {"id": "u1"}

    with TestClient(app) as client:
        started = client.post("/mock-interview/spoken/start", json={
            "domain_slug": "python-foundations",
            "target_role": "Backend Intern",
            "project_context": "Built Judge0 code sandbox runner with React/Vanilla JS fallback.",
            "num_questions": 3,
            "voice": "hannah",
            "consent": True,
        })
        assert started.status_code == 200
        start_body = started.json()
        assert "core project you shared" in start_body["question"]
        assert "Backend Intern" in start_body["question"]

        ans = client.post("/mock-interview/spoken/answer", json={
            "session_id": start_body["session_id"],
            "question_number": 1,
            "answer": "I used a Redis cache with 6 hour TTL for repeat queries.",
            "delivery": "typed",
            "duration_seconds": 0,
        })
        assert ans.status_code == 200
        payload = json.loads(seen_answer_prompts[0][1]["content"])
        assert "Judge0 code sandbox runner" in payload["candidate_project_context"]
