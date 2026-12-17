from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from bson import ObjectId
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.prep_plan import build_prep_plan
from backend.routes import prep_plan as prep_routes


class FakeCursor:
    def __init__(self, docs):
        self.docs = list(docs)

    def limit(self, n):
        self.docs = self.docs[:n]
        return self

    def __aiter__(self):
        async def _gen():
            for d in self.docs:
                yield d
        return _gen()


class FakePrepPlansCollection:
    def __init__(self):
        self.docs = []

    async def find_one(self, query):
        for doc in self.docs:
            if all(doc.get(k) == v for k, v in query.items()):
                return dict(doc)
        return None

    async def update_one(self, query, update, upsert=False):
        for idx, doc in enumerate(self.docs):
            if all(doc.get(k) == v for k, v in query.items()):
                if "$set" in update:
                    self.docs[idx] = {**doc, **update["$set"]}
                return SimpleNamespace(matched_count=1, modified_count=1)
        if upsert:
            new_doc = dict(query)
            new_doc.update(update.get("$set", {}))
            self.docs.append(new_doc)
            return SimpleNamespace(matched_count=0, modified_count=0)
        return SimpleNamespace(matched_count=0, modified_count=0)


def test_build_prep_plan_prioritizes_weak_topics_and_respects_companies():
    now = datetime.now(timezone.utc)
    interview_dt = (now + timedelta(days=21)).date()
    mastery_docs = {
        "python-foundations-loops-and-invariants": {
            "topic_slug": "python-foundations-loops-and-invariants",
            "evidence": [
                {"kind": "coding", "source_id": "coding-task-1", "concept_id": None, "score": 20.0, "recorded_at": now},
            ],
        },
        "python-foundations-values-and-types": {
            "topic_slug": "python-foundations-values-and-types",
            "evidence": [],
        },
    }
    plan = build_prep_plan(
        target_role="sde_backend",
        interview_date=interview_dt,
        weekly_hours=10,
        focus_companies=["Amazon"],
        mastery_docs=mastery_docs,
        today=now.date(),
    )
    assert plan["total_weeks"] == 3
    week1_lessons = [t for t in plan["weeks"][0]["tasks"] if t["kind"] == "lesson"]
    assert week1_lessons, "Week 1 must schedule priority lessons"
    assert week1_lessons[0]["topic_slug"] == "python-foundations-loops-and-invariants"
    assert "Weak mastery" in week1_lessons[0]["reason"]
    dsa_tasks = [t for w in plan["weeks"] for t in w["tasks"] if t["kind"] == "dsa"]
    assert any("Amazon" in t["reason"] for t in dsa_tasks)


def test_prep_plan_routes_generate_toggle_and_reschedule(monkeypatch):
    user_id = str(ObjectId())
    prep_coll = FakePrepPlansCollection()
    empty_coll = SimpleNamespace(find=lambda q: FakeCursor([]))

    def get_coll(name):
        if name == "prep_plans":
            return prep_coll
        return empty_coll

    monkeypatch.setattr(prep_routes, "get_collection", get_coll)
    app = FastAPI()
    app.include_router(prep_routes.router)
    app.dependency_overrides[prep_routes.get_current_user] = lambda: {"id": user_id}

    future = (datetime.now(timezone.utc) + timedelta(days=14)).date().isoformat()
    past = (datetime.now(timezone.utc) - timedelta(days=1)).date().isoformat()

    with TestClient(app) as client:
        assert client.get("/prep-plan").json()["plan"] is None
        bad = client.post("/prep-plan/generate", json={"target_role": "sde_backend", "interview_date": past, "weekly_hours": 10})
        assert bad.status_code == 422

        gen = client.post(
            "/prep-plan/generate",
            json={"target_role": "sde_backend", "interview_date": future, "weekly_hours": 8, "focus_companies": ["TCS"]},
        )
        assert gen.status_code == 200
        plan = gen.json()["plan"]
        assert plan["total_weeks"] == 2
        first_task = plan["weeks"][0]["tasks"][0]

        toggled = client.patch(f"/prep-plan/tasks/{first_task['task_id']}", json={"completed": True})
        assert toggled.status_code == 200
        assert toggled.json()["plan"]["summary"]["completed_tasks"] == 1

        resched = client.post("/prep-plan/reschedule")
        assert resched.status_code == 200
        all_tasks = [t for w in resched.json()["plan"]["weeks"] for t in w["tasks"]]
        matched = next(t for t in all_tasks if t["task_id"] == first_task["task_id"])
        assert matched["completed"] is True


def test_global_swe_preset_can_exclude_aptitude_and_preserve_on_reschedule(monkeypatch):
    user_id = str(ObjectId())
    prep_coll = FakePrepPlansCollection()
    empty_coll = SimpleNamespace(find=lambda q: FakeCursor([]))
    monkeypatch.setattr(prep_routes, "get_collection", lambda name: prep_coll if name == "prep_plans" else empty_coll)

    app = FastAPI()
    app.include_router(prep_routes.router)
    app.dependency_overrides[prep_routes.get_current_user] = lambda: {"id": user_id}
    future = (datetime.now(timezone.utc) + timedelta(days=14)).date().isoformat()

    with TestClient(app) as client:
        gen = client.post(
            "/prep-plan/generate",
            json={"target_role": "global_swe", "interview_date": future, "weekly_hours": 10, "include_aptitude": False},
        )
        assert gen.status_code == 200
        plan = gen.json()["plan"]
        assert plan["target_role_label"] == "Global SWE / Self-Taught"
        assert plan["include_aptitude"] is False
        assert not any(t["kind"] == "aptitude" for w in plan["weeks"] for t in w["tasks"])

        resched = client.post("/prep-plan/reschedule")
        assert resched.status_code == 200
        rplan = resched.json()["plan"]
        assert rplan["include_aptitude"] is False
        assert not any(t["kind"] == "aptitude" for w in rplan["weeks"] for t in w["tasks"])
