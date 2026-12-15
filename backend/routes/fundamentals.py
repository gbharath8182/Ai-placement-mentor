import hashlib
from datetime import datetime, timezone
from typing import Annotated, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from backend.auth import get_current_user
from backend.database import get_collection
from backend.fundamentals import (
    load_cs_questions,
    load_cs_subjects,
    load_hr_bank,
    load_hr_questions,
    public_cs_question,
)


router = APIRouter(prefix="/fundamentals", tags=["fundamentals"])
OptionLetter = Literal["A", "B", "C", "D"]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)


class CSCheckRequest(StrictModel):
    question_id: Annotated[str, Field(min_length=1, max_length=64, pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")]
    selected_option: OptionLetter


class HRNoteRequest(StrictModel):
    question_id: Annotated[str, Field(min_length=1, max_length=64, pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")]
    note: Annotated[str, Field(max_length=1500)] = ""


def _record_id(user_id: str, kind: str, item_id: str) -> str:
    digest = hashlib.sha256(f"{user_id}\0{kind}\0{item_id}".encode("utf-8")).hexdigest()
    return f"fundamentals:v1:{kind}:{digest}"


async def _load_cs_attempts(user_id: str) -> list[dict]:
    cursor = get_collection("fundamentals_attempts").find({"user_id": user_id}).limit(500).max_time_ms(3000)
    return [doc async for doc in cursor]


async def _load_hr_notes(user_id: str) -> dict[str, dict]:
    cursor = get_collection("fundamentals_hr_notes").find({"user_id": user_id}).limit(200).max_time_ms(3000)
    notes = {}
    async for doc in cursor:
        qid = doc.get("question_id")
        if qid:
            notes[qid] = doc
    return notes


def _summarize_cs_attempts(attempts: list[dict], question_map: dict[str, dict], subjects: list[dict]) -> dict:
    valid = [item for item in attempts if item.get("question_id") in question_map]
    by_subject = {}
    for subj in subjects:
        slug = subj["slug"]
        by_subject[slug] = {
            "slug": slug,
            "title": subj["title"],
            "total_questions": sum(1 for q in question_map.values() if q["subject"] == slug),
            "answered": 0,
            "correct": 0,
            "accuracy_pct": None,
        }

    total_correct = 0
    for item in valid:
        q = question_map[item["question_id"]]
        bucket = by_subject.get(q["subject"])
        if not bucket:
            continue
        bucket["answered"] += 1
        if item.get("correct") is True:
            bucket["correct"] += 1
            total_correct += 1

    for bucket in by_subject.values():
        if bucket["answered"]:
            bucket["accuracy_pct"] = round(100 * bucket["correct"] / bucket["answered"])

    total_answered = len(valid)
    return {
        "total_questions": len(question_map),
        "total_answered": total_answered,
        "total_correct": total_correct,
        "accuracy_pct": round(100 * total_correct / total_answered) if total_answered else None,
        "by_subject": list(by_subject.values()),
    }


@router.get("/cs")
async def get_cs_fundamentals(
    subject: Optional[str] = Query(default="all", max_length=24),
    current_user: dict = Depends(get_current_user),
):
    subjects = load_cs_subjects()
    questions = load_cs_questions()
    question_map = {q["id"]: q for q in questions}
    target = (subject or "all").strip().casefold()
    valid_slugs = {s["slug"] for s in subjects}
    if target != "all" and target not in valid_slugs:
        raise HTTPException(status_code=400, detail="Unknown CS fundamentals subject")

    filtered = questions if target == "all" else [q for q in questions if q["subject"] == target]
    attempts = await _load_cs_attempts(str(current_user["id"]))
    attempt_map = {item["question_id"]: item for item in attempts if item.get("question_id") in question_map}

    public_items = []
    for q in filtered:
        item = public_cs_question(q)
        prev = attempt_map.get(q["id"])
        if prev:
            item["previous_attempt"] = {
                "selected_option": prev.get("selected_option"),
                "correct": bool(prev.get("correct")),
            }
        public_items.append(item)

    return {
        "subjects": subjects,
        "questions": public_items,
        "stats": _summarize_cs_attempts(attempts, question_map, subjects),
    }


@router.post("/cs/check")
async def check_cs_fundamental(req: CSCheckRequest, current_user: dict = Depends(get_current_user)):
    subjects = load_cs_subjects()
    questions = load_cs_questions()
    question_map = {q["id"]: q for q in questions}
    question = question_map.get(req.question_id)
    if not question:
        raise HTTPException(status_code=404, detail="CS fundamental question not found")

    is_correct = req.selected_option == question["correct"]
    user_id = str(current_user["id"])
    await get_collection("fundamentals_attempts").update_one(
        {"_id": _record_id(user_id, "cs", question["id"]), "user_id": user_id, "question_id": question["id"]},
        {
            "$set": {
                "subject": question["subject"],
                "topic": question["topic"],
                "selected_option": req.selected_option,
                "correct": is_correct,
                "updated_at": datetime.now(timezone.utc),
            }
        },
        upsert=True,
    )

    attempts = await _load_cs_attempts(user_id)
    return {
        "question_id": question["id"],
        "selected_option": req.selected_option,
        "correct": is_correct,
        "correct_option": question["correct"],
        "explanation": question["explanation"],
        "stats": _summarize_cs_attempts(attempts, question_map, subjects),
    }


@router.get("/hr")
async def get_hr_questions(
    category: Optional[str] = Query(default="all", max_length=64),
    current_user: dict = Depends(get_current_user),
):
    bank = load_hr_bank()
    questions = bank["questions"]
    target = (category or "all").strip()
    filtered = questions if target.casefold() == "all" else [q for q in questions if q["category"].casefold() == target.casefold()]

    notes = await _load_hr_notes(str(current_user["id"]))
    items = []
    for q in filtered:
        entry = dict(q)
        saved = notes.get(q["id"])
        entry["saved_note"] = saved.get("note", "") if saved else ""
        items.append(entry)

    practiced = sum(1 for q in questions if notes.get(q["id"], {}).get("note", "").strip())
    return {
        "categories": bank["categories"],
        "questions": items,
        "total": len(questions),
        "practiced_count": practiced,
    }


@router.post("/hr/note")
async def save_hr_note(req: HRNoteRequest, current_user: dict = Depends(get_current_user)):
    hr_questions = load_hr_questions()
    if not any(q["id"] == req.question_id for q in hr_questions):
        raise HTTPException(status_code=404, detail="HR question not found")

    user_id = str(current_user["id"])
    coll = get_collection("fundamentals_hr_notes")
    cleaned = req.note.strip()
    if not cleaned:
        await coll.delete_one({"user_id": user_id, "question_id": req.question_id})
        return {"question_id": req.question_id, "saved": False, "note": ""}

    await coll.update_one(
        {"_id": _record_id(user_id, "hr", req.question_id), "user_id": user_id, "question_id": req.question_id},
        {"$set": {"note": cleaned, "updated_at": datetime.now(timezone.utc)}},
        upsert=True,
    )
    return {"question_id": req.question_id, "saved": True, "note": cleaned}
