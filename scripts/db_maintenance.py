"""Atlas M0 (512 MiB) database size inspection and safe stale-session pruning."""

import argparse
import asyncio
from datetime import datetime, timedelta, timezone
import json

from backend.config import settings
from backend.database import db_client

ATLAS_M0_LIMIT_MB = 512.0


async def inspect_storage(db) -> dict:
    """Read database size statistics and warn when approaching the 512 MiB free ceiling."""
    stats = await db.command("dbStats")
    data_bytes = int(stats.get("dataSize", 0))
    index_bytes = int(stats.get("indexSize", 0))
    storage_bytes = int(stats.get("storageSize", 0))
    total_mb = round((data_bytes + index_bytes) / (1024 * 1024), 3)
    storage_mb = round((storage_bytes + index_bytes) / (1024 * 1024), 3)
    pct_used = round((max(total_mb, storage_mb) / ATLAS_M0_LIMIT_MB) * 100, 2)
    return {
        "database": stats.get("db", ""),
        "collections": int(stats.get("collections", 0)),
        "objects": int(stats.get("objects", 0)),
        "logical_mb": total_mb,
        "allocated_mb": storage_mb,
        "atlas_m0_limit_mb": ATLAS_M0_LIMIT_MB,
        "utilization_pct": pct_used,
        "warning": pct_used >= 80.0,
    }


async def prune_stale_records(db, *, chat_retention_days: int = 90, apply: bool = False) -> dict:
    """Count or remove expired refresh sessions, old daily quota rows, and stale chat/interview sessions."""
    now = datetime.now(timezone.utc)
    chat_cutoff = now - timedelta(days=max(7, chat_retention_days))
    quota_cutoff = (now - timedelta(days=14)).strftime("%Y-%m-%d")
    spoken_cutoff = now - timedelta(days=30)

    demo_cutoff = now - timedelta(hours=6)

    targets = {
        "refresh_sessions": {"expires_at": {"$lt": now}},
        "ai_usage_daily": {"date": {"$lt": quota_cutoff}},
        "chat_sessions": {"updated_at": {"$lt": chat_cutoff}},
        "spoken_interview_sessions": {"expires_at": {"$lt": spoken_cutoff}},
        "users": {"is_demo": True, "created_at": {"$lt": demo_cutoff}},
    }

    summary = {"mode": "apply" if apply else "dry_run", "collections": {}}
    for coll_name, query in targets.items():
        if coll_name not in db if isinstance(db, dict) else False:
            continue
        try:
            coll = db[coll_name]
        except KeyError:
            continue
        matched = await coll.count_documents(query)
        deleted = 0
        if apply and matched > 0:
            res = await coll.delete_many(query)
            deleted = int(getattr(res, "deleted_count", 0))
        summary["collections"][coll_name] = {"matched": matched, "deleted": deleted}
    return summary


async def run_maintenance(args) -> int:
    db_client.connect()
    try:
        storage = await inspect_storage(db_client.db)
        cleanup = await prune_stale_records(
            db_client.db,
            chat_retention_days=args.retention_days,
            apply=args.cleanup,
        )
        print(json.dumps({"storage": storage, "cleanup": cleanup}, indent=2, default=str))
        return 1 if storage["warning"] and args.fail_on_warning else 0
    finally:
        db_client.disconnect()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Inspect Atlas M0 storage usage and optionally prune expired session history.")
    parser.add_argument("--cleanup", action="store_true", help="Delete expired refresh tokens, stale chat sessions, and old quota rows.")
    parser.add_argument("--retention-days", type=int, default=90, help="Days to retain inactive chat_sessions (default: 90, minimum: 7).")
    parser.add_argument("--fail-on-warning", action="store_true", help="Exit with code 1 when storage exceeds 80% of 512 MiB.")
    parsed = parser.parse_args()
    if not settings.MONGO_URI:
        raise SystemExit("Configure MONGO_URI before running db_maintenance.py")
    raise SystemExit(asyncio.run(run_maintenance(parsed)))
