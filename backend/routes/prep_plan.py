"""Personalized placement preparation plan routes."""

from datetime import date, datetime, timezone
from typing import Annotated, Literal

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Path
from pydantic import BaseModel, ConfigDict, Field, field_validator

from backend.auth import get_current_user
from backend.database import get_collection
from backend.prep_plan import ROLE_PROFILES, build_prep_plan

router = APIRouter(prefix="/prep-plan", tags=["prep-plan"])


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class PrepPlanRequest(StrictModel):
    target_role: Annotated[str, Field(min_length=2, max_length=100)] = "campus_general"
    interview_date: date
    weekly_hours: Annotated[int, Field(ge=2, le=45, strict=True)] = 10
    include_aptitude: bool = True
    focus_companies: Annotated[list[Annotated[str, Field(min_length=1, max_length=40)]], Field(max_length=8)] = Field(default_factory=list)

    @field_validator("interview_date")
    @classmethod
    def validate_future_date(cls, value: date) -> date:
        today = datetime.now(timezone.utc).date()
        delta = (value - today).days
        if delta < 1:
            raise ValueError("Interview date must be at least 1 day in the future")
        if delta > 365:
            raise ValueError("Interview date must be within 365 days")
        return value


class TaskToggleRequest(StrictModel):
    completed: Annotated[bool, Field(strict=True)]


async def _load_learner_state(user_id: str) -> tuple[dict, dict, set[str]]:
    owner = ObjectId(user_id)
    mastery_docs: dict[str, dict] = {}
    progress_docs: dict[str, dict] = {}
    solved_dsa: set[str] = set()

    async for doc in get_collection("user_mastery").find({"user_id": owner}).limit(200):
        if doc.get("topic_slug"):
            mastery_docs[doc["topic_slug"]] = doc
    async for doc in get_collection("user_progress").find({"user_id": owner}).limit(200):
        if doc.get("topic_slug"):
            progress_docs[doc["topic_slug"]] = doc
    async for doc in get_collection("dsa_submissions").find({"user_id": owner, "passed": True}).limit(200):
        if doc.get("problem_id"):
            solved_dsa.add(str(doc["problem_id"]))

    return mastery_docs, progress_docs, solved_dsa


def _serialize_plan(doc: dict) -> dict:
    clean = {k: v for k, v in doc.items() if k not in {"_id", "user_id"}}
    clean["roles"] = [{"key": k, "label": v["label"]} for k, v in ROLE_PROFILES.items()]
    return clean


@router.get("")
async def get_prep_plan(current_user: dict = Depends(get_current_user)):
    owner = ObjectId(current_user["id"])
    doc = await get_collection("prep_plans").find_one({"user_id": owner})
    roles = [{"key": k, "label": v["label"]} for k, v in ROLE_PROFILES.items()]
    if not doc:
        return {"plan": None, "roles": roles}
    return {"plan": _serialize_plan(doc), "roles": roles}


@router.post("/generate")
async def generate_prep_plan(req: PrepPlanRequest, current_user: dict = Depends(get_current_user)):
    owner = ObjectId(current_user["id"])
    existing = await get_collection("prep_plans").find_one({"user_id": owner})
    completed_ids: set[str] = set()
    if existing:
        for week in existing.get("weeks", []):
            for task in week.get("tasks", []):
                if task.get("completed") and task.get("task_id"):
                    completed_ids.add(task["task_id"])

    mastery_docs, progress_docs, solved_dsa = await _load_learner_state(current_user["id"])
    plan = build_prep_plan(
        target_role=req.target_role,
        interview_date=req.interview_date,
        weekly_hours=req.weekly_hours,
        focus_companies=req.focus_companies,
        include_aptitude=req.include_aptitude,
        mastery_docs=mastery_docs,
        progress_docs=progress_docs,
        solved_dsa_ids=solved_dsa,
        completed_task_ids=completed_ids,
    )
    await get_collection("prep_plans").update_one(
        {"user_id": owner},
        {"$set": {"user_id": owner, **plan}},
        upsert=True,
    )
    return {"plan": _serialize_plan(plan), "roles": [{"key": k, "label": v["label"]} for k, v in ROLE_PROFILES.items()]}


@router.post("/reschedule")
async def reschedule_prep_plan(current_user: dict = Depends(get_current_user)):
    owner = ObjectId(current_user["id"])
    existing = await get_collection("prep_plans").find_one({"user_id": owner})
    if not existing:
        raise HTTPException(status_code=404, detail="Generate a preparation plan first")

    try:
        target_date = date.fromisoformat(existing["interview_date"])
    except (KeyError, ValueError):
        raise HTTPException(status_code=422, detail="Saved interview date is invalid")

    today = datetime.now(timezone.utc).date()
    if (target_date - today).days < 1:
        raise HTTPException(status_code=422, detail="Interview date has passed; choose a new future date to reschedule")

    completed_ids = {
        task["task_id"]
        for week in existing.get("weeks", [])
        for task in week.get("tasks", [])
        if task.get("completed") and task.get("task_id")
    }
    mastery_docs, progress_docs, solved_dsa = await _load_learner_state(current_user["id"])
    plan = build_prep_plan(
        target_role=existing.get("target_role", "campus_general"),
        interview_date=target_date,
        weekly_hours=int(existing.get("weekly_hours", 10)),
        focus_companies=existing.get("focus_companies", []),
        include_aptitude=existing.get("include_aptitude", True),
        mastery_docs=mastery_docs,
        progress_docs=progress_docs,
        solved_dsa_ids=solved_dsa,
        completed_task_ids=completed_ids,
        today=today,
    )
    await get_collection("prep_plans").update_one(
        {"user_id": owner},
        {"$set": {"user_id": owner, **plan}},
        upsert=True,
    )
    return {"plan": _serialize_plan(plan)}


@router.patch("/tasks/{task_id}")
async def toggle_prep_task(
    body: TaskToggleRequest,
    task_id: str = Path(min_length=8, max_length=32, pattern=r"^[a-f0-9]+$"),
    current_user: dict = Depends(get_current_user),
):
    owner = ObjectId(current_user["id"])
    coll = get_collection("prep_plans")
    doc = await coll.find_one({"user_id": owner})
    if not doc:
        raise HTTPException(status_code=404, detail="No active preparation plan")

    found = False
    weeks = doc.get("weeks", [])
    completed_count = 0
    total_count = 0
    for week in weeks:
        for task in week.get("tasks", []):
            total_count += 1
            if task.get("task_id") == task_id:
                task["completed"] = body.completed
                found = True
            if task.get("completed"):
                completed_count += 1
    if not found:
        raise HTTPException(status_code=404, detail="Scheduled task not found")

    summary = dict(doc.get("summary") or {})
    summary["completed_tasks"] = completed_count
    summary["total_tasks"] = total_count
    updated_at = datetime.now(timezone.utc).isoformat()
    await coll.update_one(
        {"user_id": owner},
        {"$set": {"weeks": weeks, "summary": summary, "updated_at": updated_at}},
    )
    doc["weeks"] = weeks
    doc["summary"] = summary
    doc["updated_at"] = updated_at
    return {"plan": _serialize_plan(doc)}
