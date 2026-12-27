from fastapi import APIRouter, Depends, HTTPException, Response, status
from backend.database import get_collection
from backend.auth import get_current_user
from backend.config import settings
from backend.mastery import summarize_mastery
from backend.readiness_report import build_verification_snapshot, collect_readiness_evidence, persist_verification_snapshot, render_readiness_pdf
from backend.routes.content import builtin_curriculum
from bson import ObjectId
from datetime import datetime, timedelta
from typing import List, Dict, Any

router = APIRouter(prefix="/analytics", tags=["analytics"])

async def get_topic_domain_mapping():
    mapping = {topic["slug"]: topic["domain_slug"] for topic in builtin_curriculum()["topics"]}
    topics_coll = get_collection("topics")
    cursor = topics_coll.find({}, {"slug": 1, "domain_slug": 1})
    async for doc in cursor:
        mapping[doc["slug"]] = doc["domain_slug"]
    return mapping

async def get_domain_titles():
    mapping = {domain["slug"]: domain["title"] for domain in builtin_curriculum()["domains"]}
    domains_coll = get_collection("domains")
    cursor = domains_coll.find({}, {"slug": 1, "title": 1})
    async for doc in cursor:
        mapping[doc["slug"]] = doc["title"]
    return mapping

def _activity_category(doc: dict, topic_to_domain: dict, domain_to_title: dict) -> str:
    activity_type = doc.get("activity_type")
    topic_slug = doc.get("topic_slug")
    if activity_type == "quiz":
        return "Aptitude Test"
    if topic_slug and topic_slug in topic_to_domain:
        domain_slug = topic_to_domain[topic_slug]
        return domain_to_title.get(domain_slug, "Programming Playground")
    return "Programming Playground"


def _activity_query(user_id: ObjectId, period: int) -> dict:
    query = {"user_id": user_id}
    if period and period > 0:
        days = min(int(period), 3650)
        start_date = (datetime.now() - timedelta(days=days)).strftime("%Y-%m-%d")
        query["date"] = {"$gte": start_date}
    return query


def _period_label(period: int) -> str:
    if not period or period <= 0:
        return "All time"
    return f"Last {min(int(period), 3650)} days"


@router.get("/overview")
async def get_overview(period: int = 0, current_user: dict = Depends(get_current_user)):
    user_id = ObjectId(current_user["id"])
    activity_coll = get_collection("activity_log")
    progress_coll = get_collection("user_progress")

    topic_to_domain = await get_topic_domain_mapping()
    domain_to_title = await get_domain_titles()

    # 1. Total study minutes & active domains from the SAME activity_log window as /domain-time
    total_minutes = 0
    active_categories = set()
    activity_cursor = activity_coll.find(_activity_query(user_id, period))
    async for doc in activity_cursor:
        mins = float(doc.get("minutes_spent", 0) or 0)
        if mins <= 0:
            continue
        total_minutes += mins
        active_categories.add(_activity_category(doc, topic_to_domain, domain_to_title))

    # 2. Completed topics & started domains (reported separately so KPI matches Time by Domain)
    progress_cursor = progress_coll.find({"user_id": user_id})
    completed_problems = 0
    progress_domains = set()
    async for doc in progress_cursor:
        if doc.get("status") == "completed":
            completed_problems += 1
        domain_slug = topic_to_domain.get(doc.get("topic_slug"))
        if domain_slug:
            progress_domains.add(domain_slug)

    # 3. Consistency (percentage of days active in last 30 days)
    now = datetime.now()
    start_date = (now - timedelta(days=30)).strftime("%Y-%m-%d")

    active_days_cursor = await activity_coll.distinct("date", {
        "user_id": user_id,
        "date": {"$gte": start_date}
    })
    active_days_count = len(active_days_cursor)
    consistency_pct = round((active_days_count / 30.0) * 100)

    rounded_minutes = round(total_minutes)
    return {
        "period": period if period > 0 else 0,
        "period_label": _period_label(period),
        "total_minutes": rounded_minutes,
        "domains_active": len(active_categories),
        "progress_domains": len(progress_domains),
        "problems_solved": completed_problems,
        "consistency_pct": consistency_pct
    }

@router.get("/domain-time")
async def get_domain_time(period: int = 0, current_user: dict = Depends(get_current_user)):
    user_id = ObjectId(current_user["id"])
    activity_coll = get_collection("activity_log")

    # Fetch mapping helpers
    topic_to_domain = await get_topic_domain_mapping()
    domain_to_title = await get_domain_titles()

    # Fetch activity logs using the exact same window as /overview
    cursor = activity_coll.find(_activity_query(user_id, period))

    raw_data = []
    async for doc in cursor:
        raw_data.append(doc)

    # Group by date, stacked by domain/activity title
    grouped = {}
    for doc in raw_data:
        date_str = doc.get("date") or "Unknown"
        minutes = float(doc.get("minutes_spent", 0) or 0)
        if minutes <= 0:
            continue
        category = _activity_category(doc, topic_to_domain, domain_to_title)
        if date_str not in grouped:
            grouped[date_str] = {}
        grouped[date_str][category] = grouped[date_str].get(category, 0) + minutes

    sorted_dates = sorted(grouped.keys())

    # Filter to domains with > 0 minutes so legends and charts never get crushed by empty series
    totals_map = {}
    for date_str in sorted_dates:
        for name, minutes in grouped[date_str].items():
            if minutes > 0:
                totals_map[name] = totals_map.get(name, 0) + minutes
    active_series = [name for name, _ in sorted(totals_map.items(), key=lambda kv: (-kv[1], kv[0]))]
    totals = [{"domain": name, "minutes": round(totals_map[name], 1)} for name in active_series]

    result = []
    for d in sorted_dates:
        row = {"date": d}
        for name in active_series:
            row[name] = grouped[d].get(name, 0)
        result.append(row)

    return {
        "period": period if period > 0 else 0,
        "period_label": _period_label(period),
        "total_minutes": round(sum(totals_map.values())),
        "series": active_series,
        "totals": totals,
        "data": result
    }

@router.get("/problems-solved")
async def get_problems_solved(period: int = 30, current_user: dict = Depends(get_current_user)):
    user_id = ObjectId(current_user["id"])
    progress_coll = get_collection("user_progress")
    
    # Find all completed topics
    cursor = progress_coll.find(
        {"user_id": user_id, "status": "completed"},
        {"updated_at": 1}
    )
    
    # Parse date of completion
    date_counts = {}
    async for doc in cursor:
        updated_at = doc.get("updated_at")
        if not updated_at:
            continue
        # Convert datetime to YYYY-MM-DD
        if isinstance(updated_at, str):
            date_str = updated_at[:10]
        else:
            date_str = updated_at.strftime("%Y-%m-%d")
        date_counts[date_str] = date_counts.get(date_str, 0) + 1
        
    # Sort chronologically
    sorted_dates = sorted(date_counts.keys())
    
    # Accumulate counts for line graph
    cumulative = []
    running_total = 0
    for d in sorted_dates:
        running_total += date_counts[d]
        cumulative.append({"date": d, "count": running_total})
        
    # Filter for the last N days if needed, but cumulative list is nice as is
    return cumulative

@router.get("/skill-coverage")
async def get_skill_coverage(current_user: dict = Depends(get_current_user)):
    user_id = ObjectId(current_user["id"])
    domains_coll = get_collection("domains")
    topics_coll = get_collection("topics")
    progress_coll = get_collection("user_progress")
    mastery_coll = get_collection("user_mastery")

    builtin = builtin_curriculum()
    domains_by_slug = {doc["slug"]: doc for doc in builtin["domains"]}
    async for doc in domains_coll.find():
        domains_by_slug[doc["slug"]] = doc
    domains = list(domains_by_slug.values())

    topics_by_slug = {doc["slug"]: doc for doc in builtin["topics"]}
    async for doc in topics_coll.find():
        topics_by_slug[doc["slug"]] = doc
    topics = list(topics_by_slug.values())

    # Fetch progress & mastery
    progress_cursor = progress_coll.find({"user_id": user_id, "status": "completed"})
    completed_topics = set()
    async for doc in progress_cursor:
        completed_topics.add(doc["topic_slug"])

    mastered_topics = set()
    async for doc in mastery_coll.find({"user_id": user_id}):
        topic_doc = topics_by_slug.get(doc.get("topic_slug"))
        if not topic_doc:
            continue
        try:
            if summarize_mastery(topic_doc, doc).get("status") == "mastered":
                mastered_topics.add(doc["topic_slug"])
        except (ValueError, TypeError, AttributeError):
            continue

    # Map topics by domain
    domain_topics = {} # {domain_slug: [topic_slugs]}
    for t in topics:
        d_slug = t.get("domain_slug")
        t_slug = t.get("slug")
        if d_slug not in domain_topics:
            domain_topics[d_slug] = []
        domain_topics[d_slug].append(t_slug)

    result = []
    for d in domains:
        d_slug = d["slug"]
        d_title = d["title"]

        topic_slugs = domain_topics.get(d_slug, [])
        total_topics = len(topic_slugs)

        if total_topics == 0:
            coverage = 0
        else:
            completed_in_domain = sum(1 for ts in topic_slugs if ts in completed_topics)
            coverage = round((completed_in_domain / total_topics) * 100)

        result.append({
            "domain": d_title,
            "domain_slug": d_slug,
            "coverage": coverage,
            "completed": sum(1 for ts in topic_slugs if ts in completed_topics),
            "mastered": sum(1 for ts in topic_slugs if ts in mastered_topics),
            "total": total_topics
        })

    return result


@router.get("/cohort-summary")
async def get_cohort_summary(current_user: dict = Depends(get_current_user)):
    """Return aggregate non-PII usage metrics across real learners (excluding demo accounts)."""
    users_coll = get_collection("users")
    progress_coll = get_collection("user_progress")
    dsa_coll = get_collection("dsa_submissions")
    interview_coll = get_collection("interview_sessions")
    spoken_coll = get_collection("spoken_interview_sessions")
    chat_coll = get_collection("chat_sessions")
    plans_coll = get_collection("prep_plans")
    activity_coll = get_collection("activity_log")

    learners_count = await users_coll.count_documents({"is_demo": {"$ne": True}})
    completed_lessons_total = await progress_coll.count_documents({"status": "completed"})
    dsa_solves_total = await dsa_coll.count_documents({"passed": True})
    text_interviews = await interview_coll.count_documents({})
    spoken_interviews = await spoken_coll.count_documents({})
    ai_chat_sessions_total = await chat_coll.count_documents({})
    prep_plans_total = await plans_coll.count_documents({})

    active_ids = await activity_coll.distinct("user_id", {})
    completed_users = await progress_coll.distinct("user_id", {"status": "completed"})
    completion_rate_pct = round((len(completed_users) / learners_count) * 100, 1) if learners_count else 0.0

    return {
        "learners_count": learners_count,
        "active_learners_count": len(active_ids),
        "completed_lessons_total": completed_lessons_total,
        "learners_with_completions": len(completed_users),
        "completion_rate_pct": completion_rate_pct,
        "dsa_solves_total": dsa_solves_total,
        "mock_interviews_total": text_interviews + spoken_interviews,
        "text_interviews_total": text_interviews,
        "spoken_interviews_total": spoken_interviews,
        "ai_chat_sessions_total": ai_chat_sessions_total,
        "prep_plans_total": prep_plans_total,
    }


@router.get("/readiness-report.pdf")
async def download_readiness_report(current_user: dict = Depends(get_current_user)):
    """Export a shareable evidence-based PDF of verified practice progress (no hiring scores)."""
    evidence = await collect_readiness_evidence(current_user)
    snapshot = build_verification_snapshot(str(current_user["id"]), evidence, app_url=settings.APP_URL)
    persisted = await persist_verification_snapshot(snapshot)
    verify_url = snapshot["verify_url"] if persisted or settings.APP_URL else snapshot["verify_url"]
    pdf_bytes = render_readiness_pdf(evidence, verify_url=verify_url, sha256_short=snapshot["sha256_short"])
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": 'attachment; filename="readiness-evidence-report.pdf"',
            "Cache-Control": "no-store",
        },
    )
