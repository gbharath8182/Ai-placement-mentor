import hashlib
import random
import uuid
from datetime import datetime, timedelta, timezone
from typing import Annotated, Dict, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from backend.aptitude import load_aptitude_questions, public_aptitude_question
from backend.auth import get_current_user
from backend.database import get_collection


router = APIRouter(prefix="/aptitude", tags=["aptitude"])
OptionLetter = Literal["A", "B", "C", "D"]
MOCK_SESSION_HOURS = 4


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)


class AptitudeAnswerRequest(StrictModel):
    question_id: Annotated[str, Field(min_length=1, max_length=64, pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")]
    selected_option: OptionLetter


class MockTestStartRequest(StrictModel):
    company: Annotated[str, Field(min_length=1, max_length=64)] = "all"
    category: Annotated[str, Field(min_length=1, max_length=64)] = "all"
    count: Annotated[int, Field(ge=5, le=30)] = 15
    duration_minutes: Annotated[int, Field(ge=5, le=60)] = 15


class MockTestSubmitRequest(StrictModel):
    session_id: Annotated[str, Field(min_length=1, max_length=64, pattern=r"^[a-zA-Z0-9-]+$")]
    answers: Dict[str, OptionLetter] = Field(default_factory=dict, max_length=30)
    elapsed_seconds: Annotated[int, Field(ge=0, le=7200)] = 0


class AptitudeResetRequest(StrictModel):
    confirm: Literal[True]


def _attempt_id(user_id: str, question_id: str) -> str:
    digest = hashlib.sha256(f"{user_id}\0{question_id}".encode("utf-8")).hexdigest()
    return f"aptitude:v1:{digest}"


def _filter_questions(questions: list[dict], company: Optional[str], category: Optional[str]) -> list[dict]:
    filtered = questions
    if company and company.casefold() != "all":
        target = company.strip().casefold()
        filtered = [q for q in filtered if q["company"].casefold() == target]
    if category and category.casefold() != "all":
        target_cat = category.strip().casefold()
        filtered = [q for q in filtered if q["category"].casefold() == target_cat]
    return filtered


def _summarize_attempts(attempts: list[dict], question_map: dict[str, dict]) -> dict:
    valid = [item for item in attempts if item.get("question_id") in question_map]
    total_answered = len(valid)
    total_correct = sum(1 for item in valid if item.get("correct") is True)
    by_category: dict[str, dict] = {}
    by_topic: dict[str, dict] = {}
    for item in valid:
        q = question_map[item["question_id"]]
        cat = q["category"]
        topic = q["topic"]
        cat_bucket = by_category.setdefault(cat, {"category": cat, "answered": 0, "correct": 0})
        cat_bucket["answered"] += 1
        if item.get("correct"):
            cat_bucket["correct"] += 1
        topic_bucket = by_topic.setdefault(topic, {"topic": topic, "category": cat, "answered": 0, "correct": 0})
        topic_bucket["answered"] += 1
        if item.get("correct"):
            topic_bucket["correct"] += 1

    categories_out = []
    for bucket in sorted(by_category.values(), key=lambda x: x["category"]):
        acc = round(100 * bucket["correct"] / bucket["answered"]) if bucket["answered"] else 0
        categories_out.append({**bucket, "accuracy_pct": acc})

    weak_topics = []
    for bucket in by_topic.values():
        acc = round(100 * bucket["correct"] / bucket["answered"]) if bucket["answered"] else 0
        if acc < 75:
            weak_topics.append({**bucket, "accuracy_pct": acc})
    weak_topics.sort(key=lambda x: (x["accuracy_pct"], -x["answered"], x["topic"]))

    return {
        "total_answered": total_answered,
        "total_correct": total_correct,
        "accuracy_pct": round(100 * total_correct / total_answered) if total_answered else None,
        "by_category": categories_out,
        "weak_topics": weak_topics[:5],
    }


async def _load_user_attempts(user_id: str) -> list[dict]:
    cursor = get_collection("aptitude_attempts").find({"user_id": user_id}).limit(500).max_time_ms(3000)
    return [doc async for doc in cursor]


async def _record_attempt(user_id: str, question: dict, selected_option: str, is_correct: bool) -> None:
    await get_collection("aptitude_attempts").update_one(
        {"_id": _attempt_id(user_id, question["id"]), "user_id": user_id, "question_id": question["id"]},
        {"$set": {
            "company": question["company"],
            "category": question["category"],
            "topic": question["topic"],
            "selected_option": selected_option,
            "correct": is_correct,
            "updated_at": datetime.now(timezone.utc),
        }},
        upsert=True,
    )


@router.get("/questions")
async def list_aptitude_questions(
    company: Optional[str] = Query(default="all", max_length=64),
    category: Optional[str] = Query(default="all", max_length=64),
    current_user: dict = Depends(get_current_user),
):
    questions = load_aptitude_questions()
    question_map = {q["id"]: q for q in questions}
    companies = sorted({q["company"] for q in questions})
    categories = sorted({q["category"] for q in questions})
    filtered = _filter_questions(questions, company, category)
    attempts = await _load_user_attempts(str(current_user["id"]))
    attempt_map = {item["question_id"]: item for item in attempts if item.get("question_id") in question_map}
    public_items = []
    for q in filtered:
        item = public_aptitude_question(q)
        prev = attempt_map.get(q["id"])
        if prev:
            item["previous_attempt"] = {
                "selected_option": prev.get("selected_option"),
                "correct": bool(prev.get("correct")),
            }
        public_items.append(item)

    return {
        "questions": public_items,
        "total": len(public_items),
        "bank_total": len(questions),
        "companies": companies,
        "categories": categories,
        "stats": _summarize_attempts(attempts, question_map),
    }


@router.post("/answer")
async def submit_aptitude_answer(req: AptitudeAnswerRequest, current_user: dict = Depends(get_current_user)):
    questions = load_aptitude_questions()
    question_map = {q["id"]: q for q in questions}
    question = question_map.get(req.question_id)
    if not question:
        raise HTTPException(status_code=404, detail="Aptitude question not found")

    is_correct = req.selected_option == question["correct"]
    user_id = str(current_user["id"])
    await _record_attempt(user_id, question, req.selected_option, is_correct)
    attempts = await _load_user_attempts(user_id)
    return {
        "question_id": question["id"],
        "correct": is_correct,
        "selected_option": req.selected_option,
        "correct_option": question["correct"],
        "explanation": question["explanation"],
        "stats": _summarize_attempts(attempts, question_map),
    }


@router.post("/mock-test/start")
async def start_mock_test(req: MockTestStartRequest, current_user: dict = Depends(get_current_user)):
    questions = load_aptitude_questions()
    pool = _filter_questions(questions, req.company, req.category)
    if not pool:
        raise HTTPException(status_code=404, detail="No aptitude questions match the selected filters")

    selected = random.sample(pool, min(req.count, len(pool)))
    now = datetime.now(timezone.utc)
    session_id = str(uuid.uuid4())
    session = {
        "_id": session_id,
        "user_id": str(current_user["id"]),
        "company": req.company,
        "category": req.category,
        "question_ids": [q["id"] for q in selected],
        "duration_seconds": req.duration_minutes * 60,
        "status": "active",
        "created_at": now,
        "expires_at": now + timedelta(hours=MOCK_SESSION_HOURS),
    }
    await get_collection("aptitude_sessions").insert_one(session)
    return {
        "session_id": session_id,
        "duration_seconds": session["duration_seconds"],
        "total_questions": len(selected),
        "questions": [public_aptitude_question(q) for q in selected],
    }


@router.post("/mock-test/submit")
async def submit_mock_test(req: MockTestSubmitRequest, current_user: dict = Depends(get_current_user)):
    user_id = str(current_user["id"])
    sessions = get_collection("aptitude_sessions")
    session = await sessions.find_one({"_id": req.session_id, "user_id": user_id}, max_time_ms=5000)
    if not session:
        raise HTTPException(status_code=404, detail="Mock test session not found")
    if session.get("status") != "active":
        raise HTTPException(status_code=409, detail="This mock test has already been submitted")
    expires = session["expires_at"]
    if expires.tzinfo is None:
        expires = expires.replace(tzinfo=timezone.utc)
    if datetime.now(timezone.utc) >= expires:
        raise HTTPException(status_code=409, detail="This mock test session has expired")

    questions = load_aptitude_questions()
    question_map = {q["id"]: q for q in questions}
    session_ids = session.get("question_ids") or []
    allowed_ids = set(session_ids)
    for qid in req.answers:
        if qid not in allowed_ids:
            raise HTTPException(status_code=422, detail="Answer submitted for a question outside this test")

    correct_count = 0
    category_buckets: dict[str, dict] = {}
    topic_buckets: dict[str, dict] = {}
    review = []

    for qid in session_ids:
        q = question_map.get(qid)
        if not q:
            continue
        chosen = req.answers.get(qid)
        is_correct = chosen == q["correct"]
        if chosen:
            await _record_attempt(user_id, q, chosen, is_correct)
        if is_correct:
            correct_count += 1

        cat_bucket = category_buckets.setdefault(q["category"], {"category": q["category"], "correct": 0, "total": 0})
        cat_bucket["total"] += 1
        if is_correct:
            cat_bucket["correct"] += 1

        topic_bucket = topic_buckets.setdefault(q["topic"], {"topic": q["topic"], "category": q["category"], "correct": 0, "total": 0})
        topic_bucket["total"] += 1
        if is_correct:
            topic_bucket["correct"] += 1

        review.append({
            "question_id": qid,
            "question": q["question"],
            "options": dict(q["options"]),
            "company": q["company"],
            "category": q["category"],
            "topic": q["topic"],
            "selected_option": chosen,
            "correct_option": q["correct"],
            "is_correct": is_correct,
            "explanation": q["explanation"],
        })

    result_update = await sessions.update_one(
        {"_id": req.session_id, "user_id": user_id, "status": "active"},
        {"$set": {
            "status": "completed",
            "score": correct_count,
            "total": len(session_ids),
            "elapsed_seconds": req.elapsed_seconds,
            "completed_at": datetime.now(timezone.utc),
        }},
    )
    if result_update.modified_count != 1:
        raise HTTPException(status_code=409, detail="This mock test has already been submitted")

    total = len(session_ids)
    accuracy_pct = round(100 * correct_count / total) if total else 0
    category_breakdown = [
        {**b, "accuracy_pct": round(100 * b["correct"] / b["total"]) if b["total"] else 0}
        for b in sorted(category_buckets.values(), key=lambda x: x["category"])
    ]
    weak_topics = [
        {**b, "accuracy_pct": round(100 * b["correct"] / b["total"]) if b["total"] else 0}
        for b in topic_buckets.values()
        if (b["correct"] / b["total"] if b["total"] else 1) < 0.75
    ]
    weak_topics.sort(key=lambda x: (x["accuracy_pct"], -x["total"], x["topic"]))
    attempts = await _load_user_attempts(user_id)

    return {
        "session_id": req.session_id,
        "score": correct_count,
        "total": total,
        "accuracy_pct": accuracy_pct,
        "elapsed_seconds": req.elapsed_seconds,
        "category_breakdown": category_breakdown,
        "weak_topics": weak_topics[:5],
        "review": review,
        "stats": _summarize_attempts(attempts, question_map),
    }


@router.post("/reset")
async def reset_aptitude_attempts(req: AptitudeResetRequest, current_user: dict = Depends(get_current_user)):
    user_id = str(current_user["id"])
    await get_collection("aptitude_attempts").delete_many({"user_id": user_id})
    return {"reset": True}
