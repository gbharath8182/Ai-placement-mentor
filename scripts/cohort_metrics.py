"""Print aggregate non-PII cohort pilot metrics from MongoDB."""

import asyncio
import json

from backend.config import settings
from backend.database import db_client, get_collection


async def collect_metrics() -> dict:
    db_client.connect()
    try:
        users = await get_collection("users").count_documents({"is_demo": {"$ne": True}})
        active_users = len(await get_collection("activity_log").distinct("user_id", {}))
        completed_users = len(await get_collection("user_progress").distinct("user_id", {"status": "completed"}))
        completed_lessons = await get_collection("user_progress").count_documents({"status": "completed"})
        dsa_solves = await get_collection("dsa_submissions").count_documents({"passed": True})
        text_interviews = await get_collection("interview_sessions").count_documents({})
        spoken_interviews = await get_collection("spoken_interview_sessions").count_documents({})
        chat_sessions = await get_collection("chat_sessions").count_documents({})
        prep_plans = await get_collection("prep_plans").count_documents({})
        completion_rate = round((completed_users / users) * 100, 1) if users else 0.0
        return {
            "learners_count": users,
            "active_learners_count": active_users,
            "learners_with_completions": completed_users,
            "completion_rate_pct": completion_rate,
            "completed_lessons_total": completed_lessons,
            "dsa_solves_total": dsa_solves,
            "mock_interviews_total": text_interviews + spoken_interviews,
            "ai_chat_sessions_total": chat_sessions,
            "prep_plans_total": prep_plans,
        }
    finally:
        db_client.disconnect()


if __name__ == "__main__":
    if not settings.MONGO_URI:
        raise SystemExit("Configure MONGO_URI before running cohort_metrics.py")
    print(json.dumps(asyncio.run(collect_metrics()), indent=2))
