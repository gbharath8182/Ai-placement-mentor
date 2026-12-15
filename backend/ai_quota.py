"""Section-level AI answer caching and per-user daily quota enforcement."""

from collections import OrderedDict
from datetime import datetime, timezone
import hashlib
import time

from pymongo import ReturnDocument
from pymongo.errors import PyMongoError

from backend.config import settings
from backend.database import get_collection

MAX_CACHE_ENTRIES = 512
_memory_cache: OrderedDict[str, tuple[float, str]] = OrderedDict()
_memory_daily_usage: OrderedDict[tuple[str, str], int] = OrderedDict()


def make_cache_key(*parts: str) -> str:
    joined = "\0".join(str(p or "").strip().lower() for p in parts)
    return hashlib.sha256(joined.encode("utf-8")).hexdigest()


def get_cached_reply(cache_key: str) -> str | None:
    ttl = getattr(settings, "AI_CACHE_TTL_SECONDS", 21600)
    if ttl <= 0:
        return None
    entry = _memory_cache.get(cache_key)
    if not entry:
        return None
    expires_at, text = entry
    if time.monotonic() >= expires_at:
        _memory_cache.pop(cache_key, None)
        return None
    _memory_cache.move_to_end(cache_key)
    return text


def set_cached_reply(cache_key: str, text: str) -> None:
    ttl = getattr(settings, "AI_CACHE_TTL_SECONDS", 21600)
    if ttl <= 0 or not text or not text.strip():
        return
    _memory_cache[cache_key] = (time.monotonic() + ttl, text)
    _memory_cache.move_to_end(cache_key)
    while len(_memory_cache) > MAX_CACHE_ENTRIES:
        _memory_cache.popitem(last=False)


def reset_ai_quota_memory() -> None:
    """Clear in-process cache and counters (for isolated unit tests)."""
    _memory_cache.clear()
    _memory_daily_usage.clear()


async def check_and_consume_daily_quota(user_id: str) -> tuple[bool, int, int]:
    """Increment and enforce per-user UTC daily AI call quota. Returns (allowed, used, limit)."""
    limit = getattr(settings, "AI_DAILY_USER_LIMIT", 40)
    if limit <= 0:
        return True, 0, 0
    day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    uid = str(user_id)

    try:
        coll = get_collection("ai_usage_daily")
        if hasattr(coll, "find_one_and_update"):
            doc = await coll.find_one_and_update(
                {"_id": f"{uid}:{day}"},
                {
                    "$inc": {"count": 1},
                    "$setOnInsert": {"user_id": uid, "date": day},
                    "$set": {"updated_at": datetime.now(timezone.utc)},
                },
                upsert=True,
                return_document=ReturnDocument.AFTER,
            )
            used = int((doc or {}).get("count", 1))
            return used <= limit, used, limit
    except (PyMongoError, RuntimeError, KeyError, TypeError):
        pass

    key = (uid, day)
    used = _memory_daily_usage.get(key, 0) + 1
    _memory_daily_usage[key] = used
    _memory_daily_usage.move_to_end(key)
    while len(_memory_daily_usage) > 4096:
        _memory_daily_usage.popitem(last=False)
    return used <= limit, used, limit
