from bson import ObjectId
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.auth import get_current_user
from backend.readiness_report import HONESTY_STATEMENT
from backend.routes import analytics as analytics_routes


class FakeColl:
    def __init__(self, docs=()):
        self.docs = list(docs)

    def find(self, query=None):
        docs = list(self.docs)

        class Cursor:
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

        return Cursor()

    async def find_one(self, query=None):
        return self.docs[0] if self.docs else None


def test_readiness_pdf_returns_real_pdf_without_synthetic_hiring_score(monkeypatch):
    uid = ObjectId()
    colls = {
        "user_progress": FakeColl([{"user_id": uid, "topic_slug": "python-foundations-values-and-types", "status": "completed"}]),
        "user_mastery": FakeColl([]),
        "dsa_submissions": FakeColl([{"user_id": uid, "problem_slug": "two-sum", "passed": True}]),
        "fundamentals_attempts": FakeColl([{"user_id": str(uid), "question_id": "os-deadlock-coffman", "correct": True}]),
        "interview_sessions": FakeColl([{"_id": "i1"}]),
        "spoken_interview_sessions": FakeColl([]),
        "prep_plans": FakeColl([{"target_role": "Backend Engineer", "interview_date": "2027-01-15", "tasks": [{"completed": True}, {"completed": False}]}]),
    }
    import backend.readiness_report as rr

    monkeypatch.setattr(rr, "get_collection", lambda name: colls.get(name, FakeColl()))

    app = FastAPI()
    app.include_router(analytics_routes.router)
    app.dependency_overrides[get_current_user] = lambda: {
        "id": str(uid),
        "name": "Navaneeth",
        "profile": {"experience_level": "intermediate"},
    }

    with TestClient(app) as client:
        res = client.get("/analytics/readiness-report.pdf")
        assert res.status_code == 200
        assert res.headers["content-type"].startswith("application/pdf")
        assert res.headers["cache-control"] == "no-store"
        assert res.content.startswith(b"%PDF-")
        assert len(res.content) > 1000
        assert "omits synthetic 'job ready' scores" in HONESTY_STATEMENT
