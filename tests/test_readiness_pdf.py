from types import SimpleNamespace

from bson import ObjectId
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.auth import get_current_user
from backend.readiness_report import HONESTY_STATEMENT
from backend.routes import analytics as analytics_routes
from backend.routes import workspace as workspace_routes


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
        if not query:
            return self.docs[0] if self.docs else None
        for d in self.docs:
            if all(d.get(k) == v for k, v in query.items()):
                return d
        return None

    async def insert_one(self, doc):
        self.docs.append(dict(doc))
        return SimpleNamespace(inserted_id=doc.get("_id"))


def test_readiness_pdf_returns_real_pdf_with_qr_and_public_verification(monkeypatch):
    uid = ObjectId()
    snapshots = FakeColl()
    colls = {
        "user_progress": FakeColl([{"user_id": uid, "topic_slug": "python-foundations-values-and-types", "status": "completed"}]),
        "user_mastery": FakeColl([]),
        "dsa_submissions": FakeColl([{"user_id": uid, "slug": "two-sum-indices", "passed": True}]),
        "fundamentals_attempts": FakeColl([{"user_id": str(uid), "question_id": "os-deadlock-coffman", "correct": True}]),
        "interview_sessions": FakeColl([{"_id": "i1"}]),
        "spoken_interview_sessions": FakeColl([]),
        "prep_plans": FakeColl([{"target_role": "Backend Engineer", "interview_date": "2027-01-15", "weeks": [{"tasks": [{"completed": True}, {"completed": False}]}]}]),
        "readiness_snapshots": snapshots,
    }
    import backend.readiness_report as rr

    monkeypatch.setattr(rr, "get_collection", lambda name: colls.get(name, FakeColl()))

    app = FastAPI()
    app.include_router(analytics_routes.router)
    app.include_router(workspace_routes.router)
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

        assert len(snapshots.docs) == 1
        snap_id = snapshots.docs[0]["snapshot_id"]

        verify_json = client.get(f"/verify/{snap_id}?format=json")
        assert verify_json.status_code == 200
        snap = verify_json.json()["snapshot"]
        assert snap["learner_name"] == "Navaneeth"
        assert snap["dsa_solved"] == 1
        assert snap["fundamentals_correct"] == 1
        assert "user_id" not in snap

        verify_html = client.get(f"/verify/{snap_id}")
        assert verify_html.status_code == 200
        assert "Verified practice record for Navaneeth" in verify_html.text

        missing = client.get("/verify/nonexistent99")
        assert missing.status_code == 404
