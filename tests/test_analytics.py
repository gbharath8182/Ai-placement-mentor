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

    def find(self, query=None, projection=None):
        query = query or {}
        return Cursor([d for d in self.docs if all(d.get(k) == v for k, v in query.items())])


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
