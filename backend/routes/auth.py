import asyncio
import hashlib
import json
import logging
import os
import secrets
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Depends, status, Response, Request, BackgroundTasks
from starlette.concurrency import run_in_threadpool
from backend.database import get_collection
from backend.models import UserCreate, UserLogin, UserResponse, ForgotPasswordRequest, ResetPasswordRequest
from backend.auth import hash_password, verify_password, create_access_token, create_refresh_token, create_reset_token, decode_token, get_current_user, validate_user_token
from backend.config import settings
from backend.email_delivery import deliver_reset_email, delivery_available
from datetime import datetime, timedelta, timezone

router = APIRouter(prefix="/auth", tags=["auth"])
logger = logging.getLogger("uvicorn.error")


def is_development() -> bool:
    environment = os.getenv("APP_ENV", os.getenv("ENVIRONMENT", getattr(settings, "APP_ENV", "production")))
    return environment.strip().lower() in {"development", "dev", "local", "test", "testing"}


def cookie_secure() -> bool:
    if not is_development():
        return True
    return os.getenv("COOKIE_SECURE", "false").strip().lower() not in {"false", "0", "no"}


def set_refresh_cookie(response: Response, token: str) -> None:
    lifetime = settings.REFRESH_TOKEN_EXPIRE_DAYS * 24 * 60 * 60
    response.headers["Cache-Control"] = "no-store"
    response.set_cookie(
        key="refresh_token", value=token, httponly=True,
        max_age=lifetime, expires=lifetime, samesite="lax", secure=cookie_secure(), path="/",
    )


def set_access_cookie(response: Response, token: str) -> None:
    lifetime = settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60
    response.headers["Cache-Control"] = "no-store"
    response.set_cookie(
        key="access_token", value=token, httponly=True,
        max_age=lifetime, expires=lifetime, samesite="lax", secure=cookie_secure(), path="/",
    )


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _supports_refresh_store(coll) -> bool:
    return all(hasattr(coll, attr) for attr in ("insert_one", "find_one", "update_one", "update_many"))


async def _record_refresh_token(user_id: str, family_id: str, token: str) -> None:
    sessions = get_collection("refresh_sessions")
    if not _supports_refresh_store(sessions):
        return
    now = datetime.now(timezone.utc)
    await sessions.insert_one({
        "_id": _token_hash(token),
        "token_hash": _token_hash(token),
        "family_id": family_id,
        "user_id": user_id,
        "used": False,
        "revoked": False,
        "created_at": now,
        "expires_at": now + timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS),
    })


async def _consume_refresh_token(payload: dict, raw_token: str) -> str:
    sessions = get_collection("refresh_sessions")
    if not _supports_refresh_store(sessions):
        return payload.get("fid") or secrets.token_hex(16)
    digest = _token_hash(raw_token)
    doc = await sessions.find_one({"token_hash": digest})
    if not doc:
        if payload.get("fid"):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh session not found or revoked")
        return secrets.token_hex(16)
    family_id = doc["family_id"]
    if doc.get("revoked") or doc.get("used"):
        await sessions.update_many({"family_id": family_id}, {"$set": {"revoked": True}})
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh token reuse detected")
    now = datetime.now(timezone.utc)
    result = await sessions.update_one(
        {"_id": doc["_id"], "used": False, "revoked": False},
        {"$set": {"used": True, "used_at": now}},
    )
    if getattr(result, "modified_count", 0) != 1:
        await sessions.update_many({"family_id": family_id}, {"$set": {"revoked": True}})
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh token already consumed")
    return family_id


def user_token_data(user: dict) -> dict:
    return {"sub": user["email"], "uid": str(user["_id"]), "ver": user.get("auth_version", 0)}


def reset_base_url():
    base_url = os.getenv("RESET_PASSWORD_BASE_URL", getattr(settings, "RESET_PASSWORD_BASE_URL", ""))
    if not base_url:
        base_url = getattr(settings, "APP_URL", "")
    base_url = base_url.rstrip("/")
    if not base_url and is_development():
        base_url = "http://localhost:8000"
    try:
        parsed = urlsplit(base_url)
        parsed.port
    except ValueError:
        return None
    if (not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment
            or parsed.scheme not in {"http", "https"}
            or (parsed.scheme != "https" and not is_development())):
        return None
    return base_url

@router.post("/signup", response_model=UserResponse, status_code=status.HTTP_201_CREATED)
async def signup(user_in: UserCreate):
    users_coll = get_collection("users")
    
    # Check if user already exists
    existing_user = await users_coll.find_one({"email": user_in.email})
    if existing_user:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Email already registered"
        )
        
    # Create user document
    user_doc = {
        "name": user_in.name,
        "email": user_in.email,
        "password_hash": await run_in_threadpool(hash_password, user_in.password),
        "created_at": datetime.now(timezone.utc),
        "profile": {
            "experience_level": user_in.experience_level,
            "interests": user_in.interests
        }
    }
    
    result = await users_coll.insert_one(user_doc)
    user_doc["id"] = str(result.inserted_id)
    return user_doc

@router.post("/login")
async def login(credentials: UserLogin, response: Response):
    users_coll = get_collection("users")
    
    user = await users_coll.find_one({"email": credentials.email})
    if not user or not await run_in_threadpool(verify_password, credentials.password, user.get("password_hash", "")):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Incorrect email or password"
        )
        
    family_id = secrets.token_hex(16)
    access_token = create_access_token(data=user_token_data(user))
    refresh_token = create_refresh_token(data=user_token_data(user), family_id=family_id)
    await _record_refresh_token(str(user["_id"]), family_id, refresh_token)
    
    # Store refresh & access tokens in HttpOnly cookies (refresh first for cookie ordering)
    set_refresh_cookie(response, refresh_token)
    set_access_cookie(response, access_token)
    
    return {
        "access_token": access_token,
        "refresh_token": refresh_token,
        "cookie_auth": True,
        "token_type": "bearer",
        "user": {
            "id": str(user["_id"]),
            "name": user["name"],
            "email": user["email"],
            "profile": user["profile"]
        }
    }


DEMO_EMAIL = "demo@example.com"
DEMO_TTL_HOURS = 6


async def _delete_user_owned_records(owner_oid, user_id_str: str) -> None:
    """Remove all user-owned records across object-id and string-keyed collections."""
    queries_by_collection = (
        ("refresh_sessions", {"user_id": user_id_str}),
        ("user_progress", {"user_id": owner_oid}),
        ("user_mastery", {"user_id": owner_oid}),
        ("prep_plans", {"user_id": owner_oid}),
        ("dsa_submissions", {"user_id": owner_oid}),
        ("chat_sessions", {"user_id": owner_oid}),
        ("activity_log", {"user_id": owner_oid}),
        ("streaks", {"user_id": owner_oid}),
        ("interview_sessions", {"user_id": user_id_str}),
        ("interview_sessions", {"user_id": owner_oid}),
        ("spoken_interview_sessions", {"user_id": user_id_str}),
        ("spoken_interview_sessions", {"user_id": owner_oid}),
        ("aptitude_attempts", {"user_id": user_id_str}),
        ("fundamentals_attempts", {"user_id": user_id_str}),
        ("fundamentals_hr_notes", {"user_id": user_id_str}),
        ("feedback_reports", {"user_id": user_id_str}),
        ("ai_usage_daily", {"user_id": user_id_str}),
        ("user_projects", {"user_id": user_id_str}),
        ("readiness_snapshots", {"user_id": user_id_str}),
    )
    for coll_name, query in queries_by_collection:
        coll = get_collection(coll_name)
        if hasattr(coll, "delete_many"):
            await coll.delete_many(query)
        elif hasattr(coll, "delete_one"):
            await coll.delete_one(query)


async def _cleanup_expired_demos(users_coll, now: datetime) -> None:
    """Best-effort cleanup of expired ephemeral demo accounts on new demo creation."""
    if not hasattr(users_coll, "find"):
        return
    cutoff = now - timedelta(hours=DEMO_TTL_HOURS)
    try:
        cursor = users_coll.find({
            "is_demo": True,
            "$or": [
                {"demo_expires_at": {"$lt": now}},
                {"demo_expires_at": {"$exists": False}, "created_at": {"$lt": cutoff}},
            ],
        })
        if hasattr(cursor, "limit"):
            cursor = cursor.limit(15)
        expired = [doc async for doc in cursor]
        for doc in expired:
            uid = doc.get("_id")
            if uid is not None:
                await _delete_user_owned_records(uid, str(uid))
                if hasattr(users_coll, "delete_one"):
                    await users_coll.delete_one({"_id": uid})
    except Exception:
        pass


async def _seed_demo_workspace(user_id) -> None:
    from bson import ObjectId
    from backend.prep_plan import build_prep_plan
    from backend.dsa import load_dsa_problems

    owner = user_id if isinstance(user_id, ObjectId) else ObjectId(str(user_id))
    owner_str = str(owner)
    now = datetime.now(timezone.utc)
    local_now = datetime.now()
    today_str = local_now.strftime("%Y-%m-%d")

    progress = get_collection("user_progress")
    if hasattr(progress, "update_one"):
        for slug, status_val, days_ago in (
            ("python-foundations-values-and-types", "completed", 3),
            ("python-foundations-numeric-reasoning", "completed", 2),
            ("python-foundations-text-and-unicode", "completed", 1),
            ("python-foundations-loops-and-invariants", "in_progress", 0),
        ):
            await progress.update_one(
                {"user_id": owner, "topic_slug": slug},
                {"$set": {"status": status_val, "updated_at": now - timedelta(days=days_ago)}},
                upsert=True,
            )

    mastery = get_collection("user_mastery")
    if hasattr(mastery, "update_one"):
        demo_mastery_docs = (
            (
                f"demo:{owner}:values",
                "python-foundations-values-and-types",
                now - timedelta(days=3),
                [
                    {"kind": "quiz", "score": 100.0, "source_id": "pf-values-alias", "concept_id": "python-name-binding", "recorded_at": now - timedelta(days=3)},
                    {"kind": "quiz", "score": 100.0, "source_id": "pf-values-equality", "concept_id": "python-equality-and-identity", "recorded_at": now - timedelta(days=3)},
                ],
            ),
            (
                f"demo:{owner}:numeric",
                "python-foundations-numeric-reasoning",
                now - timedelta(days=2),
                [
                    {"kind": "quiz", "score": 100.0, "source_id": "pf-numbers-floor", "concept_id": "python-floor-division", "recorded_at": now - timedelta(days=2)},
                    {"kind": "quiz", "score": 100.0, "source_id": "pf-numbers-decimal", "concept_id": "python-numeric-representation", "recorded_at": now - timedelta(days=2)},
                ],
            ),
            (
                f"demo:{owner}:loops",
                "python-foundations-loops-and-invariants",
                now - timedelta(hours=6),
                [
                    {"kind": "quiz", "score": 50.0, "source_id": "pf-loops-else", "concept_id": "python-loop-else", "recorded_at": now - timedelta(hours=6)},
                ],
            ),
        )
        for doc_id, topic_slug, recorded, evidence in demo_mastery_docs:
            await mastery.update_one(
                {"_id": doc_id},
                {"$set": {"user_id": owner, "topic_slug": topic_slug, "schema_version": 1, "updated_at": recorded, "evidence": evidence}},
                upsert=True,
            )

    streaks = get_collection("streaks")
    if hasattr(streaks, "update_one"):
        await streaks.update_one(
            {"user_id": owner},
            {"$set": {"user_id": owner, "current_streak": 4, "longest_streak": 6, "last_active_date": today_str, "updated_at": now}},
            upsert=True,
        )

    activity = get_collection("activity_log")
    if hasattr(activity, "update_one"):
        for days_ago, act_type, topic_slug, minutes in (
            (3, "lesson", "python-foundations-values-and-types", 35),
            (2, "lesson", "python-foundations-numeric-reasoning", 40),
            (1, "dsa", "python-foundations-text-and-unicode", 45),
            (0, "interview", "python-foundations-loops-and-invariants", 30),
        ):
            dt_str = (local_now - timedelta(days=days_ago)).strftime("%Y-%m-%d")
            await activity.update_one(
                {"user_id": owner, "date": dt_str, "activity_type": act_type},
                {"$set": {"user_id": owner, "date": dt_str, "activity_type": act_type, "topic_slug": topic_slug, "minutes_spent": minutes, "updated_at": now - timedelta(days=days_ago)}},
                upsert=True,
            )

    dsa_subs = get_collection("dsa_submissions")
    if hasattr(dsa_subs, "update_one"):
        try:
            problems = load_dsa_problems()[:3]
        except Exception:
            problems = []
        for idx, prob in enumerate(problems):
            await dsa_subs.update_one(
                {"user_id": owner, "problem_id": prob["id"]},
                {"$set": {
                    "user_id": owner,
                    "problem_id": prob["id"],
                    "problem_slug": prob.get("slug", ""),
                    "pattern": prob.get("pattern", "Arrays & Hashing"),
                    "difficulty": prob.get("difficulty", "easy"),
                    "language": "python",
                    "passed": True,
                    "passed_cases": 3,
                    "total_cases": 3,
                    "created_at": now - timedelta(days=2 - min(idx, 2)),
                }},
                upsert=True,
            )

    spoken_coll = get_collection("spoken_interview_sessions")
    if hasattr(spoken_coll, "update_one"):
        await spoken_coll.update_one(
            {"_id": f"demo-spoken-{owner_str}"},
            {"$set": {
                "_id": f"demo-spoken-{owner_str}",
                "user_id": owner_str,
                "domain_slug": "python-foundations",
                "domain_title": "Python Foundations: From Values to Tested Programs",
                "target_role": "Backend SWE",
                "interview_type": "technical",
                "difficulty": "intermediate",
                "proctored": False,
                "voice": "hannah",
                "num_questions": 3,
                "questions": [
                    "Walk through a caching trade-off in your backend service.",
                    "How do you bound memory when keys grow rapidly?",
                    "What failure mode did load testing reveal first?",
                ],
                "turns": [
                    {
                        "question": "Walk through a caching trade-off in your backend service.",
                        "answer": "We used Redis with a 15-minute TTL on hot profile queries so tail latency fell without holding unbounded stale state.",
                        "review": {
                            "clarity": 8,
                            "relevance": 9,
                            "specificity": 8,
                            "technical_reasoning": 8,
                            "strengths": ["Quantified TTL window and explicit trade-off"],
                            "improvements": ["Mention cache invalidation on writes"],
                            "practice_exercise": "Compare write-through vs cache-aside invalidation",
                            "interviewer_thought": "Clear TTL rationale.",
                            "context_quote": "Redis with a 15-minute TTL",
                        },
                        "metrics": {"words": 23, "filler_phrases": 0, "estimated_words_per_minute": 124, "note": "Concise spoken pacing."},
                        "delivery": "spoken",
                    }
                ],
                "status": "completed",
                "version": 1,
                "created_at": now - timedelta(hours=2),
                "expires_at": now + timedelta(hours=DEMO_TTL_HOURS),
            }},
            upsert=True,
        )

    plans = get_collection("prep_plans")
    if hasattr(plans, "find_one") and hasattr(plans, "update_one"):
        existing_plan = await plans.find_one({"user_id": owner})
        if not existing_plan:
            interview_dt = (now + timedelta(days=21)).date()
            plan = build_prep_plan(
                target_role="sde_backend",
                interview_date=interview_dt,
                weekly_hours=10,
                focus_companies=["Amazon", "TCS"],
                today=now.date(),
            )
            completed_count = 0
            for week in plan.get("weeks", []):
                for task in week.get("tasks", []):
                    if completed_count < 3:
                        task["completed"] = True
                        completed_count += 1
            if "summary" in plan:
                plan["summary"]["completed_tasks"] = completed_count
            await plans.update_one({"user_id": owner}, {"$set": {"user_id": owner, **plan}}, upsert=True)


@router.post("/demo")
async def demo_login(response: Response):
    if not getattr(settings, "ENABLE_DEMO_LOGIN", True):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Demo account login is disabled")
    users_coll = get_collection("users")
    now = datetime.now(timezone.utc)
    await _cleanup_expired_demos(users_coll, now)

    demo_token = secrets.token_hex(6)
    demo_doc = {
        "name": "Demo Learner",
        "email": f"demo-{demo_token}@example.com",
        "password_hash": await run_in_threadpool(hash_password, secrets.token_urlsafe(24)),
        "is_demo": True,
        "demo_expires_at": now + timedelta(hours=DEMO_TTL_HOURS),
        "created_at": now,
        "profile": {"experience_level": "fresher", "interests": ["python", "dsa"]},
    }
    inserted = await users_coll.insert_one(demo_doc)
    demo_doc["_id"] = inserted.inserted_id
    user = demo_doc
    await _seed_demo_workspace(user["_id"])

    family_id = secrets.token_hex(16)
    access_token = create_access_token(data=user_token_data(user))
    refresh_token = create_refresh_token(data=user_token_data(user), family_id=family_id)
    await _record_refresh_token(str(user["_id"]), family_id, refresh_token)
    set_refresh_cookie(response, refresh_token)
    set_access_cookie(response, access_token)
    return {
        "cookie_auth": True,
        "demo": True,
        "user": {
            "id": str(user["_id"]),
            "name": user["name"],
            "email": user["email"],
            "profile": user.get("profile", {"experience_level": "fresher", "interests": ["python", "dsa"]}),
        },
    }

@router.post("/refresh")
async def refresh_token_route(request: Request, response: Response):
    # Try getting refresh token from cookie first, then fall back to request body
    refresh_token = request.cookies.get("refresh_token")
    
    if not refresh_token:
        async def read_body():
            body = bytearray()
            async for chunk in request.stream():
                body.extend(chunk)
                if len(body) > 16384:
                    raise HTTPException(status_code=413, detail="Refresh request too large")
            return body

        try:
            body = json.loads(await asyncio.wait_for(read_body(), timeout=5))
        except (ValueError, asyncio.TimeoutError):
            raise HTTPException(status_code=401, detail="Invalid refresh request")
        if not isinstance(body, dict):
            raise HTTPException(status_code=401, detail="Invalid refresh request")
        refresh_token = body.get("refresh_token")
            
    if not refresh_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Refresh token missing"
        )
        
    payload = decode_token(refresh_token)
    if payload.get("type") != "refresh":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token type, refresh token required"
        )
        
    email = payload.get("sub")
    
    users_coll = get_collection("users")
    user = await users_coll.find_one({"email": email})
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found"
        )
        
    validate_user_token(payload, user)
    family_id = await _consume_refresh_token(payload, refresh_token)
    # Generate new rotated access & refresh tokens in the same family
    new_access_token = create_access_token(data=user_token_data(user))
    new_refresh_token = create_refresh_token(data=user_token_data(user), family_id=family_id)
    await _record_refresh_token(str(user["_id"]), family_id, new_refresh_token)
    
    # Update cookies
    set_refresh_cookie(response, new_refresh_token)
    set_access_cookie(response, new_access_token)
    
    return {
        "access_token": new_access_token,
        "refresh_token": new_refresh_token,
        "cookie_auth": True,
        "token_type": "bearer"
    }

@router.get("/me", response_model=UserResponse)
async def get_me(current_user: dict = Depends(get_current_user)):
    return current_user

@router.post("/logout")
async def logout(request: Request, response: Response):
    response.headers["Cache-Control"] = "no-store"
    token = request.cookies.get("refresh_token")
    if token:
        try:
            payload = decode_token(token)
            sessions = get_collection("refresh_sessions")
            if payload.get("fid") and _supports_refresh_store(sessions):
                await sessions.update_many({"family_id": payload["fid"]}, {"$set": {"revoked": True}})
        except HTTPException:
            pass
    response.delete_cookie("refresh_token", path="/", secure=cookie_secure(), httponly=True, samesite="lax")
    response.delete_cookie("access_token", path="/", secure=cookie_secure(), httponly=True, samesite="lax")
    return {"message": "Logged out successfully"}


@router.delete("/account")
async def delete_account(response: Response, current_user: dict = Depends(get_current_user)):
    """Delete the signed-in user's account and all associated learning/session records."""
    from bson import ObjectId

    response.headers["Cache-Control"] = "no-store"
    if current_user.get("is_demo") or current_user.get("email") == DEMO_EMAIL:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Ephemeral demo accounts expire automatically after 6 hours")

    owner = ObjectId(current_user["id"])
    await _delete_user_owned_records(owner, str(current_user["id"]))

    users_coll = get_collection("users")
    if hasattr(users_coll, "delete_one"):
        await users_coll.delete_one({"_id": owner})

    response.delete_cookie("refresh_token", path="/", secure=cookie_secure(), httponly=True, samesite="lax")
    response.delete_cookie("access_token", path="/", secure=cookie_secure(), httponly=True, samesite="lax")
    return {"deleted": True}

async def send_reset_email(to_email: str, reset_link: str):
    return await deliver_reset_email(to_email, reset_link)

@router.post("/forgot-password")
async def forgot_password(req: ForgotPasswordRequest, response: Response, background_tasks: BackgroundTasks):
    response.headers["Cache-Control"] = "no-store"
    response_data = {"message": "If the email exists in our system, a reset link has been sent."}
    base_url = reset_base_url()
    if not delivery_available() or not base_url:
        logger.warning("Password reset delivery unavailable: configure email delivery and a trusted reset base URL")
        return response_data
    users_coll = get_collection("users")
    user = await users_coll.find_one({"email": req.email})
    if user and not user.get("is_demo"):
        token = create_reset_token(req.email)
        await users_coll.update_one(
            {"_id": user["_id"]},
            {"$set": {
                "password_reset_token_hash": hashlib.sha256(token.encode("utf-8")).hexdigest(),
                "password_reset_expires_at": datetime.now(timezone.utc) + timedelta(minutes=15),
            }},
        )
        background_tasks.add_task(send_reset_email, req.email, f"{base_url}/reset-password?token={token}")
    return response_data

@router.post("/reset-password")
async def reset_password(req: ResetPasswordRequest, response: Response):
    response.headers["Cache-Control"] = "no-store"
    try:
        payload = decode_token(req.token)
    except HTTPException as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid or expired reset token: {e.detail}"
        )
        
    if payload.get("type") != "reset":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid token type"
        )
        
    email = payload.get("sub")
    if not email:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid token subject"
        )
        
    users_coll = get_collection("users")
    user = await users_coll.find_one({"email": email})
    if not user or user.get("is_demo"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="User not found"
        )
        
    # Update user's password
    digest = hashlib.sha256(req.token.encode("utf-8")).hexdigest()
    if user.get("password_reset_token_hash") != digest:
        raise HTTPException(status_code=400, detail="Invalid or expired reset token")
    new_hash = await run_in_threadpool(hash_password, req.password)
    result = await users_coll.update_one(
        {"_id": user["_id"], "password_reset_token_hash": digest,
         "password_reset_expires_at": {"$gt": datetime.now(timezone.utc)}},
        {"$set": {"password_hash": new_hash}, "$inc": {"auth_version": 1},
         "$unset": {"password_reset_token_hash": "", "password_reset_expires_at": ""}},
    )
    if result.modified_count != 1:
        raise HTTPException(status_code=400, detail="Invalid or expired reset token")
    sessions = get_collection("refresh_sessions")
    if _supports_refresh_store(sessions):
        await sessions.update_many({"user_id": str(user["_id"])}, {"$set": {"revoked": True}})
    response.delete_cookie("refresh_token", path="/", secure=cookie_secure(), httponly=True, samesite="lax")
    response.delete_cookie("access_token", path="/", secure=cookie_secure(), httponly=True, samesite="lax")
    
    return {"message": "Password has been reset successfully."}

