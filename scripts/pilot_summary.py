"""Read-only, non-PII college pilot metrics reporter.

Prints aggregate counts ONLY (never emails, names, passwords, or transcript text)
so you can measure real pilot usage such as:
  "Used by 12 students, 19 mock rounds, 84 DSA submissions"

Usage:
  .\\.venv\\Scripts\\python.exe scripts/pilot_summary.py
"""

import asyncio
import json
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.database import db_client, get_collection
from backend.dsa import load_dsa_problems


async def collect_summary() -> dict:
    db_client.connect()
    try:
        if not await db_client.ping():
            raise RuntimeError("MongoDB is unreachable; verify MONGO_URI before running pilot_summary.py")
        since_7d = datetime.now(timezone.utc) - timedelta(days=7)

        users_coll = get_collection("users")
        progress_coll = get_collection("user_progress")
        dsa_coll = get_collection("dsa_submissions")
        mock_coll = get_collection("mock_interview_sessions")
        spoken_coll = get_collection("spoken_interview_sessions")
        activity_coll = get_collection("activity_log")

        total_users = await users_coll.count_documents({"email": {"$not": {"$regex": r"^demo-"}}})
        demo_users = await users_coll.count_documents({"email": {"$regex": r"^demo-"}})
        completed_topics = await progress_coll.count_documents({"status": "completed"})
        total_dsa_runs = await dsa_coll.count_documents({})
        passed_dsa_runs = await dsa_coll.count_documents({"passed": True})
        mock_sessions = await mock_coll.count_documents({})
        spoken_sessions = await spoken_coll.count_documents({})
        spoken_answered_sessions = await spoken_coll.count_documents({"turns.0": {"$exists": True}})
        active_user_ids = set(await activity_coll.distinct("user_id", {"date": {"$gte": since_7d.strftime("%Y-%m-%d")}}))

        # Top failing DSA patterns (aggregate only)
        pattern_by_id = {p["id"]: p.get("pattern", "unknown") for p in load_dsa_problems()}
        fail_patterns: Counter[str] = Counter()
        cursor = dsa_coll.find({"passed": False}, {"problem_id": 1}).limit(1000)
        async for doc in cursor:
            pid = str(doc.get("problem_id") or "")
            if pid in pattern_by_id:
                fail_patterns[pattern_by_id[pid]] += 1

        return {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "registered_users_excluding_demo": total_users,
            "ephemeral_demo_accounts_present": demo_users,
            "active_learners_last_7d": len(active_user_ids),
            "topics_completed_total": completed_topics,
            "dsa_submissions_total": total_dsa_runs,
            "dsa_submissions_passed": passed_dsa_runs,
            "dsa_pass_rate_pct": round((passed_dsa_runs / total_dsa_runs) * 100, 1) if total_dsa_runs else None,
            "text_mock_sessions": mock_sessions,
            "spoken_interview_sessions": spoken_sessions,
            "spoken_sessions_with_answers": spoken_answered_sessions,
            "top_failing_dsa_patterns": [{"pattern": pat, "failed_runs": cnt} for pat, cnt in fail_patterns.most_common(5)],
            "privacy_note": "Aggregate counts only; zero names, emails, or transcript text included.",
        }
    finally:
        db_client.disconnect()


def main() -> None:
    report = asyncio.run(collect_summary())
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
