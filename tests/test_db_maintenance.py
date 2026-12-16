import asyncio
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from scripts.db_maintenance import inspect_storage, prune_stale_records


class FakeColl:
    def __init__(self, docs):
        self.docs = list(docs)

    def _matches(self, doc, query):
        for k, v in (query or {}).items():
            if isinstance(v, dict) and "$lt" in v:
                val = doc.get(k)
                if val is None or not (val < v["$lt"]):
                    return False
            elif doc.get(k) != v:
                return False
        return True

    async def count_documents(self, query):
        return sum(1 for d in self.docs if self._matches(d, query))

    async def delete_many(self, query):
        before = len(self.docs)
        self.docs = [d for d in self.docs if not self._matches(d, query)]
        return SimpleNamespace(deleted_count=before - len(self.docs))


def test_inspect_storage_reports_warning_over_80_pct():
    class FakeDB:
        async def command(self, cmd):
            assert cmd == "dbStats"
            return {
                "db": "placement_mentor",
                "collections": 8,
                "objects": 1200,
                "dataSize": int(420 * 1024 * 1024),
                "indexSize": int(10 * 1024 * 1024),
                "storageSize": int(420 * 1024 * 1024),
            }

    report = asyncio.run(inspect_storage(FakeDB()))
    assert report["atlas_m0_limit_mb"] == 512.0
    assert report["utilization_pct"] > 80.0
    assert report["warning"] is True


def test_prune_stale_records_dry_run_and_apply():
    now = datetime.now(timezone.utc)
    colls = {
        "refresh_sessions": FakeColl([
            {"_id": "expired", "expires_at": now - timedelta(days=1)},
            {"_id": "active", "expires_at": now + timedelta(days=3)},
        ]),
        "ai_usage_daily": FakeColl([
            {"_id": "old", "date": (now - timedelta(days=20)).strftime("%Y-%m-%d")},
            {"_id": "today", "date": now.strftime("%Y-%m-%d")},
        ]),
        "chat_sessions": FakeColl([
            {"_id": "stale", "updated_at": now - timedelta(days=120)},
            {"_id": "recent", "updated_at": now - timedelta(days=5)},
        ]),
        "spoken_interview_sessions": FakeColl([
            {"_id": "old_spoken", "expires_at": now - timedelta(days=45)},
        ]),
        "users": FakeColl([
            {"_id": "expired_demo", "is_demo": True, "created_at": now - timedelta(hours=10)},
            {"_id": "fresh_demo", "is_demo": True, "created_at": now - timedelta(minutes=30)},
            {"_id": "regular_old", "is_demo": False, "created_at": now - timedelta(days=200)},
        ]),
    }

    dry = asyncio.run(prune_stale_records(colls, chat_retention_days=90, apply=False))
    assert dry["mode"] == "dry_run"
    assert dry["collections"]["refresh_sessions"] == {"matched": 1, "deleted": 0}
    assert dry["collections"]["users"] == {"matched": 1, "deleted": 0}
    assert len(colls["refresh_sessions"].docs) == 2

    applied = asyncio.run(prune_stale_records(colls, chat_retention_days=90, apply=True))
    assert applied["mode"] == "apply"
    assert applied["collections"]["refresh_sessions"] == {"matched": 1, "deleted": 1}
    assert applied["collections"]["chat_sessions"] == {"matched": 1, "deleted": 1}
    assert applied["collections"]["users"] == {"matched": 1, "deleted": 1}
    assert [d["_id"] for d in colls["refresh_sessions"].docs] == ["active"]
    assert [d["_id"] for d in colls["chat_sessions"].docs] == ["recent"]
    assert [d["_id"] for d in colls["users"].docs] == ["fresh_demo", "regular_old"]
