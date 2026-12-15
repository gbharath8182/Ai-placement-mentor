from datetime import datetime, timezone

import pytest
from bson import ObjectId
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.curriculum import load_curriculum
from backend.mastery import topic_checks
from backend.routes import analytics


class Cursor:
    def __init__(self, docs):
        self.docs = docs

    def __aiter__(self):
        async def iterate():
            for doc in self.docs:
                yield doc
        return iterate()


class Collection:
    def __init__(self, docs=()):
        self.docs = list(docs)

    def _matches(self, doc, query):
        for k, v in (query or {}).items():
            if isinstance(v, dict) and "$ne" in v:
                if doc.get(k) == v["$ne"]:
                    return False
            elif doc.get(k) != v:
                return False
        return True

    def find(self, query=None, projection=None):
        return Cursor([d for d in self.docs if self._matches(d, query)])

    async def count_documents(self, query=None):
        return sum(1 for d in self.docs if self._matches(d, query))

    async def distinct(self, field, query=None):
        return list({d.get(field) for d in self.docs if self._matches(d, query) and field in d})


def test_skill_coverage_includes_builtin_fallback_and_mastered_counts(monkeypatch):
    user_id = ObjectId("000000000000000000000001")
    curriculum = load_curriculum()
    first = curriculum["topics"][0]
    checks = topic_checks(first)
    now = datetime.now(timezone.utc)
    collections = {
        "domains": Collection(),
        "topics": Collection(),
        "user_progress": Collection([{"user_id": user_id, "topic_slug": first["slug"], "status": "completed"}]),
        "user_mastery": Collection([{
            "user_id": user_id,
            "topic_slug": first["slug"],
            "evidence": [
                {"kind": "quiz", "source_id": checks[0]["block_id"], "concept_id": checks[0]["concept_id"], "score": 100, "recorded_at": now},
                {"kind": "quiz", "source_id": checks[1]["block_id"], "concept_id": checks[1]["concept_id"], "score": 100, "recorded_at": now},
                {"kind": "coding", "source_id": "problem-1", "concept_id": None, "score": 100, "recorded_at": now},
            ],
        }]),
    }
    monkeypatch.setattr(analytics, "get_collection", collections.__getitem__)
    app = FastAPI()
    app.include_router(analytics.router)
    app.dependency_overrides[analytics.get_current_user] = lambda: {"id": str(user_id)}
    with TestClient(app) as client:
        res = client.get("/analytics/skill-coverage")
    assert res.status_code == 200
    rows = res.json()
    assert len(rows) == 1
    assert rows[0]["domain_slug"] == "python-foundations"
    assert rows[0]["completed"] == 1
    assert rows[0]["mastered"] == 1
    assert rows[0]["total"] == 15


def test_cohort_summary_excludes_demo_and_aggregates_metrics(monkeypatch):
    u1, u2 = ObjectId(), ObjectId()
    collections = {
        "users": Collection([{"_id": u1}, {"_id": u2}, {"_id": ObjectId(), "is_demo": True}]),
        "user_progress": Collection([{"user_id": u1, "status": "completed"}, {"user_id": u2, "status": "in_progress"}]),
        "dsa_submissions": Collection([{"user_id": u1, "passed": True}, {"user_id": u2, "passed": False}]),
        "interview_sessions": Collection([{"user_id": u1}]),
        "spoken_interview_sessions": Collection([{"user_id": u1}, {"user_id": u2}]),
        "chat_sessions": Collection([{"user_id": u1}, {"user_id": u2}]),
        "prep_plans": Collection([{"user_id": u1}]),
        "activity_log": Collection([{"user_id": u1}, {"user_id": u2}]),
    }
    monkeypatch.setattr(analytics, "get_collection", collections.__getitem__)
    app = FastAPI()
    app.include_router(analytics.router)
    app.dependency_overrides[analytics.get_current_user] = lambda: {"id": str(u1)}
    with TestClient(app) as client:
        res = client.get("/analytics/cohort-summary")
    assert res.status_code == 200
    body = res.json()
    assert body["learners_count"] == 2
    assert body["active_learners_count"] == 2
    assert body["completion_rate_pct"] == 50.0
    assert body["dsa_solves_total"] == 1
    assert body["mock_interviews_total"] == 3
    assert body["ai_chat_sessions_total"] == 2
    assert body["prep_plans_total"] == 1
