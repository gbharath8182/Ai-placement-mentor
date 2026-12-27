import asyncio
import base64
import json
import os
from datetime import datetime, timezone
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Depends, Path, Query
from backend.database import get_collection
from backend.models import PracticeProblemResponse, CodeSubmitRequest
from backend.auth import get_current_user
from backend.config import settings
from typing import List
from pydantic import BaseModel, Field, field_validator
from bson import ObjectId
from bson.errors import InvalidId
import httpx

router = APIRouter(prefix="/practice", tags=["practice"])

MAX_TEST_CASES = 20
MAX_TEST_BYTES = 16384
MAX_SANDBOX_RESPONSE_BYTES = 65536
SUBMISSION_TIMEOUT_SECONDS = 30


class RunTestCase(BaseModel):
    input: str = Field(max_length=MAX_TEST_BYTES)
    expected_output: str = Field(max_length=MAX_TEST_BYTES)

    @field_validator("input", "expected_output")
    @classmethod
    def bound_test_bytes(cls, value: str) -> str:
        if len(value.encode("utf-8")) > MAX_TEST_BYTES:
            raise ValueError("Test input/output cannot exceed 16 KiB")
        return value


class CodeRunRequest(CodeSubmitRequest):
    test_cases: List[RunTestCase] = Field(min_length=1, max_length=MAX_TEST_CASES)

PISTON_LANG_MAP = {
    "python": {"name": "python", "version_env": "PISTON_PYTHON_VERSION", "filename": "main.py"},
    "javascript": {"name": "javascript", "version_env": "PISTON_JS_VERSION", "filename": "main.js"},
    "cpp": {"name": "c++", "version_env": "PISTON_CPP_VERSION", "filename": "main.cpp"},
    "c": {"name": "c", "version_env": "PISTON_C_VERSION", "filename": "main.c"},
    "java": {"name": "java", "version_env": "PISTON_JAVA_VERSION", "filename": "Main.java"},
}

BROWSER_SANDBOX_LANGUAGES = ["python", "javascript"]


def _piston_version(language: str) -> str:
    env_name = PISTON_LANG_MAP[language]["version_env"]
    configured = (os.getenv(env_name, "") or "").strip()
    return configured or "*"


def _normalize_piston_execute_url(endpoint: str) -> str:
    cleaned = endpoint.rstrip("/")
    parsed = urlsplit(cleaned)
    if parsed.path.rstrip("/").endswith("/piston"):
        return f"{cleaned}/execute"
    return cleaned

JUDGE0_LANG_MAP = {
    "python": 71,
    "javascript": 63,
    "cpp": 54,
    "c": 50,
    "java": 62,
}

def serialize_problem(doc):
    if not doc:
        return None
    serialized = dict(doc)
    serialized["id"] = str(serialized.pop("_id", serialized.get("id")))
    serialized.pop("reference_solution", None)
    return serialized


def parse_problem_id(problem_id: str) -> ObjectId:
    try:
        return ObjectId(problem_id)
    except (InvalidId, TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Invalid problem ID format")


def builtin_problems() -> list:
    try:
        from backend.curriculum import load_practice
    except ImportError:
        raise HTTPException(status_code=503, detail="Built-in practice curriculum unavailable") from None
    items = list(load_practice())
    try:
        from backend.dsa import load_dsa_problems
        items.extend(load_dsa_problems())
    except ImportError:
        pass
    return items


async def get_problem(problem_id: str):
    object_id = parse_problem_id(problem_id)
    problem = await get_collection("practice_problems").find_one({"_id": object_id})
    if problem:
        return problem
    for builtin in builtin_problems():
        if str(builtin.get("_id", builtin.get("id"))) == str(object_id):
            problem = dict(builtin)
            problem["_id"] = object_id
            return problem
    return None


def _validate_sandbox_url(endpoint: str, missing_message: str) -> str:
    if not endpoint:
        raise HTTPException(status_code=503, detail=missing_message)
    try:
        parsed = urlsplit(endpoint)
        valid = (parsed.scheme == "https" and parsed.hostname and not parsed.username
                 and not parsed.password and not parsed.query and not parsed.fragment)
        parsed.port
    except ValueError:
        valid = False
    if not valid:
        raise HTTPException(status_code=503, detail="Remote execution requires a trusted HTTPS sandbox")
    return endpoint


def sandbox_url() -> str:
    endpoint = getattr(settings, "PISTON_EXECUTE_URL", "") or os.getenv("PISTON_EXECUTE_URL", "")
    return _validate_sandbox_url(endpoint, "Remote execution is not configured")


def judge0_url() -> str:
    endpoint = getattr(settings, "JUDGE0_EXECUTE_URL", "") or os.getenv("JUDGE0_EXECUTE_URL", "")
    return _validate_sandbox_url(endpoint, "Judge0 execution is not configured").rstrip("/")


def resolve_sandbox() -> tuple[str, str]:
    mode = (getattr(settings, "SANDBOX_PROVIDER", "") or os.getenv("SANDBOX_PROVIDER", "auto")).strip().lower()
    if mode not in {"auto", "piston", "judge0"}:
        raise HTTPException(status_code=503, detail="Invalid sandbox provider configuration")
    piston = getattr(settings, "PISTON_EXECUTE_URL", "") or os.getenv("PISTON_EXECUTE_URL", "")
    judge0 = getattr(settings, "JUDGE0_EXECUTE_URL", "") or os.getenv("JUDGE0_EXECUTE_URL", "")
    if mode == "piston":
        return "piston", sandbox_url()
    if mode == "judge0":
        return "judge0", judge0_url()
    if piston:
        return "piston", sandbox_url()
    if judge0:
        return "judge0", judge0_url()
    raise HTTPException(status_code=503, detail="Remote execution is not configured")


def sandbox_capabilities() -> dict:
    try:
        provider_kind, _ = resolve_sandbox()
        return {
            "remote_configured": True,
            "provider": provider_kind,
            "browser_languages": list(BROWSER_SANDBOX_LANGUAGES),
            "remote_languages": list(PISTON_LANG_MAP.keys()),
        }
    except HTTPException:
        return {
            "remote_configured": False,
            "provider": None,
            "browser_languages": list(BROWSER_SANDBOX_LANGUAGES),
            "remote_languages": [],
        }


def _wrap_js_stdin(code: str) -> str:
    return ('const inputLines=require("fs").readFileSync(0,"utf8").split(/\\r?\\n/);'
            'let inputCursor=0;const prompt=()=>inputLines[inputCursor++]||"";\n' + code)


def _decode_b64(value) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        raise ValueError()
    return base64.b64decode(value.encode("ascii"), validate=False).decode("utf-8", errors="replace")


async def _read_bounded_json(client: httpx.AsyncClient, url: str, payload: dict) -> dict:
    async with client.stream("POST", url, json=payload) as remote_response:
        remote_response.raise_for_status()
        content = bytearray()
        async for chunk in remote_response.aiter_bytes(chunk_size=8192):
            if len(content) + len(chunk) > MAX_SANDBOX_RESPONSE_BYTES:
                raise HTTPException(status_code=502, detail="Sandbox response exceeds output limit")
            content.extend(chunk)
    try:
        result = json.loads(content)
        if not isinstance(result, dict):
            raise ValueError()
        return result
    except (ValueError, TypeError):
        raise HTTPException(status_code=502, detail="Invalid sandbox response")


async def execute_test_case(client: httpx.AsyncClient, endpoint: str, submission: CodeSubmitRequest, test_case: dict):
    runtime = PISTON_LANG_MAP[submission.language]
    code = _wrap_js_stdin(submission.code) if submission.language == "javascript" else submission.code
    target_url = _normalize_piston_execute_url(endpoint)
    payload = {
        "language": runtime["name"], "version": _piston_version(submission.language),
        "files": [{"name": runtime["filename"], "content": code}],
        "stdin": test_case["input"], "args": [],
        "compile_timeout": 10000, "run_timeout": 3000,
        "compile_cpu_time": 10000, "run_cpu_time": 3000,
        "compile_memory_limit": 256 * 1024 * 1024, "run_memory_limit": 128 * 1024 * 1024,
    }
    result = await _read_bounded_json(client, target_url, payload)
    try:
        run = result.get("run")
        compiled = result.get("compile")
        if compiled is not None and not isinstance(compiled, dict):
            raise ValueError()
        compile_failed = compiled is not None and (compiled.get("code") != 0 or compiled.get("signal") is not None)
        stage = compiled if compile_failed else run
        if not isinstance(stage, dict):
            raise ValueError()
        stdout, stderr = stage.get("stdout"), stage.get("stderr")
        if (not isinstance(stdout, str) or not isinstance(stderr, str)
                or "code" not in stage
                or type(stage.get("code")) not in (int, type(None))
                or (stage.get("code") is None and not stage.get("signal"))
                or (stage.get("signal") is not None and not isinstance(stage["signal"], str))):
            raise ValueError()
    except (ValueError, TypeError):
        raise HTTPException(status_code=502, detail="Invalid sandbox response")
    actual = stdout.replace("\r\n", "\n").strip()
    expected = test_case["expected_output"].replace("\r\n", "\n").strip()
    return {
        "input": test_case["input"], "expected": test_case["expected_output"],
        "actual": stdout, "stderr": stderr,
        "passed": not compile_failed and stage.get("code") == 0 and stage.get("signal") is None and not stderr and actual == expected,
    }


async def execute_judge0_case(client: httpx.AsyncClient, endpoint: str, submission: CodeSubmitRequest, test_case: dict):
    code = _wrap_js_stdin(submission.code) if submission.language == "javascript" else submission.code
    submit_base = endpoint if endpoint.endswith("/submissions") else f"{endpoint}/submissions"
    target_url = f"{submit_base}?base64_encoded=true&wait=true"
    payload = {
        "language_id": JUDGE0_LANG_MAP[submission.language],
        "source_code": base64.b64encode(code.encode("utf-8")).decode("ascii"),
        "stdin": base64.b64encode(test_case["input"].encode("utf-8")).decode("ascii"),
        "cpu_time_limit": 3,
        "wall_time_limit": 10,
        "memory_limit": 131072,
    }
    result = await _read_bounded_json(client, target_url, payload)
    try:
        status_obj = result.get("status")
        if not isinstance(status_obj, dict) or type(status_obj.get("id")) is not int:
            raise ValueError()
        status_id = status_obj["id"]
        if status_id in (1, 2):
            raise ValueError()
        stdout = _decode_b64(result.get("stdout"))
        stderr = _decode_b64(result.get("stderr"))
        compile_output = _decode_b64(result.get("compile_output"))
    except (ValueError, TypeError):
        raise HTTPException(status_code=502, detail="Invalid sandbox response")
    combined_err = compile_output or stderr
    actual = stdout.replace("\r\n", "\n").strip()
    expected = test_case["expected_output"].replace("\r\n", "\n").strip()
    return {
        "input": test_case["input"], "expected": test_case["expected_output"],
        "actual": stdout, "stderr": combined_err,
        "passed": status_id == 3 and not combined_err and actual == expected,
    }


def _sandbox_headers(provider_kind: str) -> dict:
    if provider_kind == "judge0":
        api_key = getattr(settings, "JUDGE0_API_KEY", "") or os.getenv("JUDGE0_API_KEY", "")
        api_host = getattr(settings, "JUDGE0_API_HOST", "") or os.getenv("JUDGE0_API_HOST", "")
        for val in (api_key, api_host):
            if not isinstance(val, str) or len(val) > 4096 or "\r" in val or "\n" in val:
                raise HTTPException(status_code=503, detail="Invalid sandbox authentication configuration")
        headers = {}
        if api_key and api_host:
            headers["X-RapidAPI-Key"] = api_key
            headers["X-RapidAPI-Host"] = api_host
        elif api_key:
            headers["X-Auth-Token"] = api_key
        return headers
    api_key = getattr(settings, "PISTON_API_KEY", "") or os.getenv("PISTON_API_KEY", "")
    scheme = (getattr(settings, "PISTON_AUTH_SCHEME", "") or os.getenv("PISTON_AUTH_SCHEME", "bearer")).strip().lower()
    if scheme not in {"bearer", "raw"}:
        raise HTTPException(status_code=503, detail="Invalid sandbox authentication configuration")
    if not isinstance(api_key, str) or len(api_key) > 4096 or "\r" in api_key or "\n" in api_key:
        raise HTTPException(status_code=503, detail="Invalid sandbox authentication configuration")
    if not api_key:
        return {}
    return {"Authorization": api_key} if scheme == "raw" else {"Authorization": f"Bearer {api_key}"}


async def execute_cases(endpoint: str, submission: CodeSubmitRequest, test_cases: list, provider_kind: str = "piston"):
    headers = _sandbox_headers(provider_kind)
    runner = execute_judge0_case if provider_kind == "judge0" else execute_test_case
    results = []
    async with httpx.AsyncClient(
        timeout=httpx.Timeout(15, connect=3, pool=3),
        follow_redirects=False, trust_env=False, headers=headers,
        limits=httpx.Limits(max_connections=1, max_keepalive_connections=1),
    ) as client:
        for index, test_case in enumerate(test_cases):
            result = await runner(client, endpoint, submission, test_case)
            result["test_case_index"] = index
            results.append(result)
    return results


@router.get("/capabilities")
async def get_sandbox_capabilities():
    return sandbox_capabilities()


@router.post("/run")
async def run_code(submission: CodeRunRequest, current_user: dict = Depends(get_current_user)):
    provider_kind, endpoint = resolve_sandbox()
    test_cases = [test_case.model_dump() for test_case in submission.test_cases]
    try:
        results = await asyncio.wait_for(
            execute_cases(endpoint, submission, test_cases, provider_kind=provider_kind), timeout=SUBMISSION_TIMEOUT_SECONDS,
        )
    except (asyncio.TimeoutError, httpx.TimeoutException):
        raise HTTPException(status_code=504, detail="Sandbox execution timed out")
    except httpx.HTTPError:
        raise HTTPException(status_code=502, detail="Sandbox execution unavailable")
    return {"results": results, "overall_passed": all(result["passed"] for result in results), "provider": provider_kind}


@router.post("/{problem_id}/submit")
async def submit_code(problem_id: str, submission: CodeSubmitRequest, current_user: dict = Depends(get_current_user)):
    object_id = parse_problem_id(problem_id)
    provider_kind, endpoint = resolve_sandbox()

    async def execute_submission():
        try:
            from backend.mastery import record_evidence
        except ImportError:
            raise HTTPException(status_code=503, detail="Coding mastery integration unavailable") from None

        problem = await get_problem(str(object_id))
        if not problem:
            raise HTTPException(status_code=404, detail="Problem not found")
        topic_slug = problem.get("topic_slug")
        if not isinstance(topic_slug, str) or not 1 <= len(topic_slug) <= 128:
            raise HTTPException(status_code=422, detail="Invalid problem topic")
        test_cases = problem.get("test_cases")
        if not isinstance(test_cases, list) or not 1 <= len(test_cases) <= MAX_TEST_CASES:
            raise HTTPException(status_code=422, detail="Problem test cases exceed execution bounds")
        for test_case in test_cases:
            if not isinstance(test_case, dict):
                raise HTTPException(status_code=422, detail="Invalid problem test case")
            for key in ("input", "expected_output"):
                value = test_case.get(key)
                if not isinstance(value, str) or len(value.encode("utf-8")) > MAX_TEST_BYTES:
                    raise HTTPException(status_code=422, detail="Problem test case exceeds input/output bounds")
        results = await execute_cases(endpoint, submission, test_cases, provider_kind=provider_kind)
        passed_count = sum(result["passed"] for result in results)
        score = 100.0 * passed_count / len(results)
        await record_evidence(current_user["id"], topic_slug, "coding", score, source_id=str(object_id))
        overall_passed = passed_count == len(results)
        if overall_passed:
            await get_collection("user_progress").update_one(
                {"user_id": ObjectId(current_user["id"]), "topic_slug": topic_slug},
                {"$set": {"status": "completed", "updated_at": datetime.now(timezone.utc)}},
                upsert=True,
            )
            if problem.get("track") == "dsa":
                await get_collection("dsa_submissions").update_one(
                    {"user_id": ObjectId(current_user["id"]), "problem_id": str(object_id)},
                    {"$set": {
                        "slug": problem.get("slug", ""),
                        "pattern": problem.get("pattern", ""),
                        "difficulty": problem.get("difficulty", "medium"),
                        "language": submission.language,
                        "passed": True,
                        "updated_at": datetime.now(timezone.utc),
                    }},
                    upsert=True,
                )
        return {"results": results, "overall_passed": overall_passed, "provider": provider_kind}

    try:
        return await asyncio.wait_for(execute_submission(), timeout=SUBMISSION_TIMEOUT_SECONDS)
    except (asyncio.TimeoutError, httpx.TimeoutException):
        raise HTTPException(status_code=504, detail="Sandbox execution timed out")
    except httpx.HTTPError:
        raise HTTPException(status_code=502, detail="Sandbox execution unavailable")

@router.get("/{topic_slug}", response_model=List[PracticeProblemResponse])
async def get_practice_problems(
    topic_slug: str = Path(min_length=1, max_length=128),
    current_user: dict = Depends(get_current_user),
    limit: int = Query(default=100, ge=1, le=100),
    offset: int = Query(default=0, ge=0, le=10000),
):
    problems_coll = get_collection("practice_problems")
    cursor = problems_coll.find({"topic_slug": topic_slug}).skip(offset).limit(limit).max_time_ms(5000)
    problems = []
    async for doc in cursor:
        problems.append(serialize_problem(doc))
    if not problems:
        if offset and await problems_coll.find_one({"topic_slug": topic_slug}):
            return problems
        matches = [serialize_problem(problem) for problem in builtin_problems() if problem.get("topic_slug") == topic_slug]
        problems = matches[offset:offset + limit]
    return problems

@router.post("/{problem_id}/completed")
async def mark_problem_completed(
    problem_id: str, 
    current_user: dict = Depends(get_current_user)
):
    raise HTTPException(status_code=409, detail="Use POST /practice/{problem_id}/submit for server-verified completion")
