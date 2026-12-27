import asyncio
import re
from datetime import datetime, timezone
from typing import Annotated, Literal

from bson import ObjectId
from bson.errors import InvalidId
from fastapi import APIRouter, Depends, HTTPException, Path, Query
from fastapi.responses import HTMLResponse, JSONResponse
from html import escape
from pydantic import BaseModel, ConfigDict, Field
from pymongo.errors import PyMongoError

from backend.auth import get_current_user
from backend.config import settings
from backend.database import get_collection
from backend.mastery import summarize_mastery
from backend.readiness_report import lookup_verification_snapshot
from backend.routes.content import builtin_curriculum


router = APIRouter(tags=["workspace"])
SLUG = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
WINDOW = 100


def lesson_card(topic):
    slug = topic.get("slug", "")
    if not isinstance(slug, str) or len(slug) > 128 or not SLUG.fullmatch(slug):
        return None
    return {"slug": slug, "title": str(topic.get("title") or slug)[:240],
            "domain_slug": str(topic.get("domain_slug") or "")[:128],
            "difficulty": str(topic.get("difficulty") or "beginner")[:24]}


async def recent(collection, owner, projection):
    cursor = get_collection(collection).find({"user_id": owner}, projection)
    return [document async for document in cursor.sort("updated_at", -1).limit(WINDOW + 1).max_time_ms(3000)]


@router.get("/workspace/overview")
async def overview(current_user: dict = Depends(get_current_user)):
    try:
        owner = ObjectId(current_user["id"])
    except (InvalidId, TypeError, ValueError, KeyError):
        raise HTTPException(status_code=401, detail="Sign in again to load your workspace.") from None
    progress, mastery = await asyncio.gather(
        recent("user_progress", owner, {"topic_slug": 1, "status": 1, "updated_at": 1}),
        recent("user_mastery", owner, {"topic_slug": 1, "evidence": 1, "updated_at": 1}),
    )
    limited = len(progress) > WINDOW or len(mastery) > WINDOW
    progress, mastery = progress[:WINDOW], mastery[:WINDOW]
    slugs = list({document.get("topic_slug") for document in progress + mastery if isinstance(document.get("topic_slug"), str)})
    topics = {topic["slug"]: topic for topic in builtin_curriculum()["topics"]}
    if slugs:
        cursor = get_collection("topics").find({"slug": {"$in": slugs}}, {
            "slug": 1, "title": 1, "domain_slug": 1, "difficulty": 1,
            "subtopics": 1, "content_blocks": 1, "mastery_policy": 1,
        }).limit(WINDOW * 2).max_time_ms(3000)
        async for topic in cursor:
            topics[topic["slug"]] = topic
    continuing, reviews = [], []
    seen = set()
    mastered = 0
    unavailable = 0
    for document in mastery:
        topic = topics.get(document.get("topic_slug"))
        card = lesson_card(topic) if topic else None
        if not card:
            unavailable += 1
            continue
        try:
            summary = summarize_mastery(topic, document)
        except (ValueError, TypeError, AttributeError):
            unavailable += 1
            continue
        if summary["status"] == "mastered":
            mastered += 1
            seen.add(card["slug"])
        elif summary["retained_evidence_count"]:
            reviews.append({**card, "reason": summary["next_activity"]["reason"], "kind": summary["next_activity"]["kind"]})
            seen.add(card["slug"])
    for document in progress:
        if document.get("status") != "in_progress" or document.get("topic_slug") in seen:
            continue
        topic = topics.get(document.get("topic_slug"))
        card = lesson_card(topic) if topic else None
        if card:
            subtopics = topic.get("subtopics") or []
            sections = 1 + len(subtopics)
            est_mins = max(8, min(35, sections * 5))
            diff = str(card.get("difficulty") or "beginner").capitalize()
            domain_label = str(card.get("domain_slug") or "").replace("-", " ").title()
            reason_parts = [diff]
            if domain_label:
                reason_parts.append(domain_label)
            reason_parts.append(f"~{est_mins} min")
            reason_parts.append(f"{sections} section{'s' if sections != 1 else ''}")
            continuing.append({
                **card,
                "reason": " · ".join(reason_parts),
                "estimated_minutes": est_mins,
                "section_count": sections,
                "kind": "lesson",
            })
            seen.add(card["slug"])
        else:
            unavailable += 1
    completed = {document.get("topic_slug") for document in progress if document.get("status") == "completed"}
    first = next((lesson_card(topic) for topic in builtin_curriculum()["topics"] if topic["slug"] not in completed | seen and lesson_card(topic)), None)
    return {
        "continue": continuing[:3], "reviews": reviews[:4], "suggested": first,
        "counts": {"in_progress": len(continuing), "review": len(reviews), "mastered": mastered},
        "limited": limited, "unavailable_lessons": unavailable,
        "has_history": bool(progress or mastery),
        "window": WINDOW, "generated_at": datetime.now(timezone.utc),
        "capabilities": {
            "ai_configured": bool(settings.GROQ_API_KEY),
            "runner_configured": bool(settings.PISTON_EXECUTE_URL or settings.JUDGE0_EXECUTE_URL),
            "sandbox_provider": "piston" if settings.PISTON_EXECUTE_URL else ("judge0" if settings.JUDGE0_EXECUTE_URL else "browser"),
        },
    }


@router.get("/catalog/search")
async def search(q: str = Query(default="", max_length=80)):
    query = " ".join(q.split())
    if len(query) < 2:
        return {"results": [], "degraded": False}
    terms = query.casefold().split()
    builtin = builtin_curriculum()["topics"]
    matches = {topic["slug"]: topic for topic in builtin if all(term in f"{topic['title']} {topic['domain_slug']}".casefold() for term in terms)}
    degraded = False
    try:
        pattern = {"$and": [{"$or": [{"title": {"$regex": re.escape(term), "$options": "i"}}, {"domain_slug": {"$regex": re.escape(term), "$options": "i"}}]} for term in terms]}
        cursor = get_collection("topics").find(pattern, {"slug": 1, "title": 1, "domain_slug": 1, "difficulty": 1}).sort("title", 1).limit(20).max_time_ms(2000)
        async for topic in cursor:
            if lesson_card(topic):
                matches[topic["slug"]] = topic
    except PyMongoError:
        degraded = True
    results = [lesson_card(topic) for topic in matches.values()]
    results = sorted((card for card in results if card), key=lambda card: (not card["title"].casefold().startswith(query.casefold()), card["title"].casefold()))[:12]
    return {"results": results, "degraded": degraded}


class FeedbackReportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)

    category: Literal["bug", "content", "ui", "feature"] = "bug"
    page: Annotated[str, Field(max_length=120)] = "/"
    message: Annotated[str, Field(min_length=5, max_length=1500)]


@router.post("/feedback", status_code=201)
async def submit_feedback(req: FeedbackReportRequest, current_user: dict = Depends(get_current_user)):
    """Save an authenticated user's in-app problem report or improvement note."""
    doc = {
        "user_id": str(current_user["id"]),
        "category": req.category,
        "page": (req.page or "/")[:120],
        "message": req.message,
        "created_at": datetime.now(timezone.utc),
    }
    res = await get_collection("feedback_reports").insert_one(doc)
    return {"submitted": True, "id": str(getattr(res, "inserted_id", ""))}


@router.get("/verify/{snapshot_id}")
async def verify_readiness_snapshot(
    snapshot_id: str = Path(min_length=8, max_length=32, pattern=r"^[A-Za-z0-9_-]+$"),
    format: Literal["html", "json"] = Query(default="html"),
):
    """Public read-only verification endpoint for QR codes embedded in Readiness PDFs."""
    record = await lookup_verification_snapshot(snapshot_id)
    if not record:
        raise HTTPException(status_code=404, detail="Verification snapshot not found")
    if format == "json":
        return JSONResponse({"verified": True, "snapshot": record}, headers={"Cache-Control": "no-store"})

    name = escape(str(record.get("learner_name") or "Learner"))
    level = escape(str(record.get("experience_level") or "fresher"))
    generated = escape(str(record.get("generated_at") or ""))
    digest = escape(str(record.get("sha256_short") or ""))
    html = f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>Verified Evidence Snapshot — AI Placement Mentor</title>
<link rel="stylesheet" href="/static/css/style.css"><link rel="stylesheet" href="/static/css/landing.css">
</head><body class="public-page product-home"><main class="product-notes" style="padding-top:40px;">
<p class="product-kicker"><span class="product-rule"></span> Evidence Verification</p>
<h1 style="font-size:clamp(28px,3.5vw,42px);margin:14px 0;">Verified practice record for {name}.</h1>
<p class="product-intro">Track level: {level} · Generated: {generated} · Hash: <code>{digest}</code></p>
<section style="margin-top:26px;display:grid;gap:14px;">
<div class="exhibit-insight"><span>CURRICULUM &amp; MASTERY</span><p>{int(record.get('lessons_completed', 0))} of {int(record.get('total_topics', 0))} lessons completed · {int(record.get('topics_mastered', 0))} topics with fresh assessment mastery</p></div>
<div class="exhibit-insight"><span>DSA &amp; CS FUNDAMENTALS</span><p>{int(record.get('dsa_solved', 0))} of {int(record.get('dsa_total', 0))} DSA problems verified · {int(record.get('fundamentals_correct', 0))}/{int(record.get('fundamentals_answered', 0))} CS checks correct</p></div>
<div class="exhibit-insight"><span>MOCK &amp; SPOKEN INTERVIEWS</span><p>{int(record.get('text_interview_sessions', 0))} text sessions · {int(record.get('spoken_interview_sessions', 0))} spoken rounds recorded</p></div>
</section>
<p class="product-caption" style="margin-top:24px;">Factual evidence snapshot only — omits synthetic job-readiness percentages or hiring predictions.</p>
</main></body></html>"""
    return HTMLResponse(html, headers={"Cache-Control": "no-store"})
