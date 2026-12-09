import copy
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.aptitude import load_aptitude_questions
from backend.routes import aptitude


class Cursor:
    def __init__(self, documents):
        self.documents = copy.deepcopy(list(documents))
        self.maximum = len(self.documents)

    def limit(self, count):
        self.maximum = count
        return self

    def max_time_ms(self, timeout):
        return self

    def __aiter__(self):
        async def iterate():
            for doc in self.documents[:self.maximum]:
                yield copy.deepcopy(doc)
        return iterate()


class Collection:
    def __init__(self):
        self.documents = []

    def _matches(self, doc, query):
        return all(doc.get(k) == v for k, v in (query or {}).items())

    def find(self, query=None, projection=None):
        return Cursor([doc for doc in self.documents if self._matches(doc, query)])

    async def find_one(self, query, **kwargs):
        return next((copy.deepcopy(doc) for doc in self.documents if self._matches(doc, query)), None)

    async def insert_one(self, doc):
        self.documents.append(copy.deepcopy(doc))
        return SimpleNamespace(inserted_id=doc.get("_id"))

    async def update_one(self, query, update, upsert=False):
        doc = next((d for d in self.documents if self._matches(d, query)), None)
        if doc is None:
            if not upsert:
                return SimpleNamespace(modified_count=0)
            doc = copy.deepcopy(query)
            self.documents.append(doc)
        if "$set" in update:
            doc.update(copy.deepcopy(update["$set"]))
        return SimpleNamespace(modified_count=1)

    async def delete_many(self, query):
        before = len(self.documents)
        self.documents = [d for d in self.documents if not self._matches(d, query)]
        return SimpleNamespace(deleted_count=before - len(self.documents))


@pytest.fixture
def aptitude_client(monkeypatch):
    collections = {
        "aptitude_attempts": Collection(),
        "aptitude_sessions": Collection(),
    }
    monkeypatch.setattr(aptitude, "get_collection", collections.__getitem__)
    app = FastAPI()
    app.include_router(aptitude.router)
    current = {"user": {"id": "user-one"}}
    app.dependency_overrides[aptitude.get_current_user] = lambda: current["user"]
    with TestClient(app) as client:
        yield SimpleNamespace(client=client, app=app, collections=collections, current=current)


def test_question_bank_integrity_and_repaired_items():
    questions = load_aptitude_questions()
    assert len(questions) == 75
    by_id = {q["id"]: q for q in questions}
    assert len(by_id) == 75
    assert by_id["wipro-11"]["options"]["A"] == "480/31 days"
    assert by_id["wipro-11"]["correct"] == "A"
    assert "Hmm" not in by_id["wipro-11"]["explanation"]
    assert by_id["general-02"]["options"]["B"] == "3/14"
    assert "FOJDJEFN" not in by_id["tcs-05"]["explanation"]
    assert by_id["infosys-03"]["options"]["D"] == "96/11 days"


def test_questions_endpoint_requires_auth_and_redacts_answers(aptitude_client):
    aptitude_client.app.dependency_overrides.clear()
    assert aptitude_client.client.get("/aptitude/questions").status_code == 401
    aptitude_client.app.dependency_overrides[aptitude.get_current_user] = lambda: aptitude_client.current["user"]

    res = aptitude_client.client.get("/aptitude/questions?company=TCS")
    assert res.status_code == 200
    data = res.json()
    assert data["total"] == 11
    assert data["bank_total"] == 75
    assert "TCS" in data["companies"] and "Amazon" in data["companies"]
    assert "Quantitative" in data["categories"]
    for q in data["questions"]:
        assert "correct" not in q
        assert "explanation" not in q
        assert q["company"] == "TCS"


def test_answer_grading_replaces_latest_attempt_without_farming(aptitude_client):
    wrong = aptitude_client.client.post("/aptitude/answer", json={"question_id": "tcs-01", "selected_option": "D"})
    assert wrong.status_code == 200
    assert wrong.json()["correct"] is False
    assert wrong.json()["correct_option"] == "A"
    assert wrong.json()["stats"]["total_answered"] == 1
    assert wrong.json()["stats"]["accuracy_pct"] == 0
    assert wrong.json()["stats"]["weak_topics"][0]["topic"] == "Profit & Loss"

    right = aptitude_client.client.post("/aptitude/answer", json={"question_id": "tcs-01", "selected_option": "A"})
    assert right.status_code == 200
    assert right.json()["correct"] is True
    assert right.json()["stats"]["total_answered"] == 1
    assert right.json()["stats"]["total_correct"] == 1
    assert right.json()["stats"]["accuracy_pct"] == 100
    assert len(aptitude_client.collections["aptitude_attempts"].documents) == 1


def test_mock_test_lifecycle_bounds_and_ownership(aptitude_client):
    start = aptitude_client.client.post("/aptitude/mock-test/start", json={"company": "Microsoft", "count": 5, "duration_minutes": 10})
    assert start.status_code == 200
    payload = start.json()
    assert payload["total_questions"] == 5
    assert payload["duration_seconds"] == 600
    assert all("correct" not in q and "explanation" not in q for q in payload["questions"])

    aptitude_client.current["user"] = {"id": "other-user"}
    forbidden = aptitude_client.client.post("/aptitude/mock-test/submit", json={"session_id": payload["session_id"], "answers": {}, "elapsed_seconds": 30})
    assert forbidden.status_code == 404

    aptitude_client.current["user"] = {"id": "user-one"}
    bad_qid = aptitude_client.client.post("/aptitude/mock-test/submit", json={"session_id": payload["session_id"], "answers": {"tcs-01": "A"}, "elapsed_seconds": 30})
    assert bad_qid.status_code == 422

    questions_by_id = {q["id"]: q for q in load_aptitude_questions()}
    answers = {q["id"]: questions_by_id[q["id"]]["correct"] for q in payload["questions"][:3]}
    submit = aptitude_client.client.post("/aptitude/mock-test/submit", json={"session_id": payload["session_id"], "answers": answers, "elapsed_seconds": 120})
    assert submit.status_code == 200
    report = submit.json()
    assert report["score"] == 3 and report["total"] == 5 and report["accuracy_pct"] == 60
    assert len(report["review"]) == 5
    assert report["category_breakdown"][0]["category"] == "Computer Science"

    replay = aptitude_client.client.post("/aptitude/mock-test/submit", json={"session_id": payload["session_id"], "answers": answers, "elapsed_seconds": 120})
    assert replay.status_code == 409


def test_expired_mock_session_is_rejected_and_reset_is_scoped(aptitude_client):
    start = aptitude_client.client.post("/aptitude/mock-test/start", json={"count": 5})
    session_id = start.json()["session_id"]
    aptitude_client.collections["aptitude_sessions"].documents[0]["expires_at"] = datetime.now(timezone.utc) - timedelta(seconds=5)
    expired = aptitude_client.client.post("/aptitude/mock-test/submit", json={"session_id": session_id, "answers": {}, "elapsed_seconds": 10})
    assert expired.status_code == 409

    aptitude_client.client.post("/aptitude/answer", json={"question_id": "tcs-01", "selected_option": "A"})
    aptitude_client.current["user"] = {"id": "user-two"}
    aptitude_client.client.post("/aptitude/answer", json={"question_id": "tcs-01", "selected_option": "A"})
    assert aptitude_client.client.post("/aptitude/reset", json={"confirm": True}).status_code == 200
    assert len(aptitude_client.collections["aptitude_attempts"].documents) == 1
    assert aptitude_client.collections["aptitude_attempts"].documents[0]["user_id"] == "user-one"
