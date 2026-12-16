from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.auth import get_current_user
from backend.fundamentals import load_cs_questions, load_cs_subjects, load_hr_questions
from backend.routes import fundamentals as fund_routes


class FakeColl:
    def __init__(self):
        self.docs = []

    def _matches(self, doc, query):
        return all(doc.get(k) == v for k, v in (query or {}).items())

    def find(self, query):
        matched = [dict(d) for d in self.docs if self._matches(d, query)]

        class Cursor:
            def limit(self, _):
                return self

            def max_time_ms(self, _):
                return self

            def __aiter__(self):
                self._it = iter(matched)
                return self

            async def __anext__(self):
                try:
                    return next(self._it)
                except StopIteration:
                    raise StopAsyncIteration

        return Cursor()

    async def update_one(self, query, update, upsert=False):
        for doc in self.docs:
            if self._matches(doc, query):
                doc.update(update.get("$set", {}))
                return SimpleNamespace(matched_count=1, modified_count=1)
        if upsert:
            created = {**query, **update.get("$set", {})}
            self.docs.append(created)
            return SimpleNamespace(matched_count=0, modified_count=1)
        return SimpleNamespace(matched_count=0, modified_count=0)

    async def delete_one(self, query):
        before = len(self.docs)
        self.docs = [d for d in self.docs if not self._matches(d, query)]
        return SimpleNamespace(deleted_count=before - len(self.docs))


def test_cs_and_hr_banks_validate_cleanly():
    subjects = load_cs_subjects()
    cs_questions = load_cs_questions()
    hr_questions = load_hr_questions()

    assert {s["slug"] for s in subjects} == {"os", "dbms", "cn", "oop"}
    assert len(cs_questions) >= 40
    for slug in ("os", "dbms", "cn", "oop"):
        assert sum(1 for q in cs_questions if q["subject"] == slug) >= 10
    assert len(hr_questions) >= 12


def test_cs_endpoints_strip_answer_keys_and_grade_server_side(monkeypatch):
    colls = {
        "fundamentals_attempts": FakeColl(),
        "fundamentals_hr_notes": FakeColl(),
    }
    monkeypatch.setattr(fund_routes, "get_collection", lambda name: colls[name])

    app = FastAPI()
    app.include_router(fund_routes.router)
    app.dependency_overrides[get_current_user] = lambda: {"id": "user-a"}

    with TestClient(app) as client:
        res = client.get("/fundamentals/cs?subject=os")
        assert res.status_code == 200
        body = res.json()
        assert len(body["questions"]) >= 10
        for item in body["questions"]:
            assert "correct" not in item
            assert "explanation" not in item
            assert item["subject"] == "os"

        target_id = body["questions"][0]["id"]
        real_q = next(q for q in load_cs_questions() if q["id"] == target_id)
        wrong_opt = next(k for k in ("A", "B", "C", "D") if k != real_q["correct"])

        r_wrong = client.post("/fundamentals/cs/check", json={"question_id": target_id, "selected_option": wrong_opt})
        assert r_wrong.status_code == 200
        assert r_wrong.json()["correct"] is False
        assert r_wrong.json()["correct_option"] == real_q["correct"]
        assert r_wrong.json()["stats"]["accuracy_pct"] == 0

        r_right = client.post("/fundamentals/cs/check", json={"question_id": target_id, "selected_option": real_q["correct"]})
        assert r_right.status_code == 200
        assert r_right.json()["correct"] is True
        assert r_right.json()["stats"]["accuracy_pct"] == 100


def test_hr_notes_persist_per_user_and_clear_cleanly(monkeypatch):
    colls = {
        "fundamentals_attempts": FakeColl(),
        "fundamentals_hr_notes": FakeColl(),
    }
    monkeypatch.setattr(fund_routes, "get_collection", lambda name: colls[name])

    active_user = {"id": "user-a"}
    app = FastAPI()
    app.include_router(fund_routes.router)
    app.dependency_overrides[get_current_user] = lambda: active_user

    with TestClient(app) as client:
        hr = client.get("/fundamentals/hr").json()
        qid = hr["questions"][0]["id"]
        assert hr["practiced_count"] == 0

        save_res = client.post("/fundamentals/hr/note", json={"question_id": qid, "note": "Cut API latency 40% via caching."})
        assert save_res.status_code == 200 and save_res.json()["saved"] is True

        hr_after = client.get("/fundamentals/hr").json()
        assert hr_after["practiced_count"] == 1
        assert hr_after["questions"][0]["saved_note"] == "Cut API latency 40% via caching."

        active_user["id"] = "user-b"
        hr_other = client.get("/fundamentals/hr").json()
        assert hr_other["practiced_count"] == 0
        assert hr_other["questions"][0]["saved_note"] == ""

        active_user["id"] = "user-a"
        clear_res = client.post("/fundamentals/hr/note", json={"question_id": qid, "note": "   "})
        assert clear_res.status_code == 200 and clear_res.json()["saved"] is False
        assert client.get("/fundamentals/hr").json()["practiced_count"] == 0
