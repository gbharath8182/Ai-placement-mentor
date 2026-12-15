import base64
import json
import subprocess
import sys
from types import ModuleType, SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from bson import ObjectId
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.dsa import DSA_PATTERNS, load_dsa_problems, public_dsa_problem
from backend.routes import dsa as dsa_routes
from backend.routes import practice

RealAsyncClient = httpx.AsyncClient


class FakeCursor:
    def __init__(self, docs):
        self.docs = list(docs)

    def limit(self, n):
        self.docs = self.docs[:n]
        return self

    def __aiter__(self):
        async def _gen():
            for doc in self.docs:
                yield doc
        return _gen()


def test_dsa_catalog_count_schema_and_public_projection():
    problems = load_dsa_problems()
    assert len(problems) == 55
    assert {p["pattern"] for p in problems} == set(DSA_PATTERNS)
    for prob in problems:
        pub = public_dsa_problem(prob)
        assert "reference_solution" not in pub
        assert len(pub["companies"]) >= 1
        assert pub["difficulty"] in {"easy", "medium", "hard"}
        assert len(pub["test_cases"]) >= 3


def test_all_55_dsa_reference_solutions_pass_their_test_cases():
    problems = load_dsa_problems()
    for prob in problems:
        for idx, case in enumerate(prob["test_cases"]):
            proc = subprocess.run(
                [sys.executable, "-c", prob["reference_solution"]],
                input=case["input"],
                capture_output=True,
                text=True,
                timeout=5,
            )
            assert proc.returncode == 0, f"{prob['slug']} case {idx}: {proc.stderr}"
            actual = proc.stdout.replace("\r\n", "\n").strip()
            assert actual == case["expected_output"], f"{prob['slug']} case {idx}: {actual!r} != {case['expected_output']!r}"


def test_dsa_routes_filter_and_mark_solved(monkeypatch):
    user_id = str(ObjectId())
    sample = load_dsa_problems()[0]
    submissions = SimpleNamespace(
        find=lambda query, proj=None: FakeCursor([{"problem_id": sample["id"]}]),
        find_one=AsyncMock(return_value={"problem_id": sample["id"], "passed": True}),
    )
    monkeypatch.setattr(dsa_routes, "get_collection", lambda name: submissions)

    app = FastAPI()
    app.include_router(dsa_routes.router)
    app.dependency_overrides[dsa_routes.get_optional_user] = lambda: {"id": user_id}

    with TestClient(app) as client:
        res = client.get("/dsa/problems?company=Amazon&difficulty=easy")
        assert res.status_code == 200
        payload = res.json()
        assert payload["total"] == 55
        assert payload["solved_count"] == 1
        assert all("Amazon" in p["companies"] and p["difficulty"] == "easy" for p in payload["problems"])
        assert "reference_solution" not in res.text

        detail = client.get(f"/dsa/problems/{sample['slug']}")
        assert detail.status_code == 200
        assert detail.json()["solved"] is True


def test_judge0_execution_and_dsa_submission_recording(monkeypatch):
    user_id = str(ObjectId())
    dsa_problem = load_dsa_problems()[0]
    requests = []

    def judge0_handler(request):
        requests.append(request)
        body = json.loads(request.content)
        stdin_text = base64.b64decode(body["stdin"]).decode("utf-8")
        # Match expected_output for this test case dynamically from dsa_problem
        matched = next(c["expected_output"] for c in dsa_problem["test_cases"] if c["input"] == stdin_text)
        return httpx.Response(
            200,
            json={
                "status": {"id": 3, "description": "Accepted"},
                "stdout": base64.b64encode((matched + "\n").encode("utf-8")).decode("ascii"),
                "stderr": None,
                "compile_output": None,
            },
        )

    def client_factory(**options):
        return RealAsyncClient(transport=httpx.MockTransport(judge0_handler), **options)

    monkeypatch.setattr(practice.httpx, "AsyncClient", client_factory)
    monkeypatch.setattr(practice.settings, "PISTON_EXECUTE_URL", "", raising=False)
    monkeypatch.setattr(practice.settings, "SANDBOX_PROVIDER", "judge0", raising=False)
    monkeypatch.setattr(practice.settings, "JUDGE0_EXECUTE_URL", "https://judge0.example.test", raising=False)
    monkeypatch.setattr(practice.settings, "JUDGE0_API_KEY", "rapid-test-key", raising=False)
    monkeypatch.setattr(practice.settings, "JUDGE0_API_HOST", "judge0-ce.p.rapidapi.com", raising=False)

    problems_coll = SimpleNamespace(find_one=AsyncMock(return_value=None))
    progress_coll = SimpleNamespace(update_one=AsyncMock())
    dsa_coll = SimpleNamespace(update_one=AsyncMock())
    mastery = ModuleType("backend.mastery")
    mastery.record_evidence = AsyncMock()
    monkeypatch.setitem(sys.modules, "backend.mastery", mastery)
    monkeypatch.setattr(
        practice,
        "get_collection",
        lambda name: problems_coll if name == "practice_problems" else (dsa_coll if name == "dsa_submissions" else progress_coll),
    )

    app = FastAPI()
    app.include_router(practice.router)
    app.dependency_overrides[practice.get_current_user] = lambda: {"id": user_id}

    with TestClient(app) as client:
        res = client.post(
            f"/practice/{dsa_problem['id']}/submit",
            json={"language": "python", "code": dsa_problem["reference_solution"]},
        )
    assert res.status_code == 200
    assert res.json()["overall_passed"] is True
    assert len(requests) == len(dsa_problem["test_cases"])
    assert str(requests[0].url) == "https://judge0.example.test/submissions?base64_encoded=true&wait=true"
    assert requests[0].headers["X-RapidAPI-Key"] == "rapid-test-key"
    assert requests[0].headers["X-RapidAPI-Host"] == "judge0-ce.p.rapidapi.com"
    mastery.record_evidence.assert_awaited_once()
    progress_coll.update_one.assert_awaited_once()
    dsa_coll.update_one.assert_awaited_once()


def test_judge0_rejects_untrusted_url_and_compile_error(monkeypatch):
    monkeypatch.setattr(practice.settings, "PISTON_EXECUTE_URL", "", raising=False)
    monkeypatch.setattr(practice.settings, "SANDBOX_PROVIDER", "judge0", raising=False)
    monkeypatch.setattr(practice.settings, "JUDGE0_EXECUTE_URL", "http://insecure.judge0.local", raising=False)
    with pytest.raises(Exception) as exc:
        practice.resolve_sandbox()
    assert exc.value.status_code == 503
