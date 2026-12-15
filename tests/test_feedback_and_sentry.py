from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.auth import get_current_user
from backend.main import _init_sentry
from backend.routes import workspace
from scripts.validate_dsa import validate_dsa_track


class FakeFeedbackColl:
    def __init__(self):
        self.docs = []

    async def insert_one(self, doc):
        entry = {**doc, "_id": f"fb-{len(self.docs) + 1}"}
        self.docs.append(entry)
        return SimpleNamespace(inserted_id=entry["_id"])


def test_feedback_endpoint_requires_valid_payload_and_persists_per_user(monkeypatch):
    coll = FakeFeedbackColl()
    monkeypatch.setattr(workspace, "get_collection", lambda name: coll)

    app = FastAPI()
    app.include_router(workspace.router)
    app.dependency_overrides[get_current_user] = lambda: {"id": "user-42"}

    with TestClient(app) as client:
        bad = client.post("/feedback", json={"category": "bug", "page": "/dsa", "message": "hi"})
        assert bad.status_code == 422

        ok = client.post(
            "/feedback",
            json={"category": "content", "page": "/fundamentals", "message": "Deadlock explanation could also contrast starvation."},
        )
        assert ok.status_code == 201
        assert ok.json()["submitted"] is True
        assert len(coll.docs) == 1
        assert coll.docs[0]["user_id"] == "user-42"
        assert coll.docs[0]["category"] == "content"
        assert coll.docs[0]["page"] == "/fundamentals"


def test_optional_sentry_hook_is_inactive_without_dsn(monkeypatch):
    from backend import main as main_module

    monkeypatch.setattr(main_module.settings, "SENTRY_DSN", "", raising=False)
    assert _init_sentry() is False


def test_validate_dsa_script_verifies_all_reference_solutions():
    count = validate_dsa_track()
    assert count >= 55
