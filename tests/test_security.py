import hashlib
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock
from urllib.parse import parse_qs, urlsplit

import jwt
import pytest
from bson import ObjectId
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend import auth as tokens
from backend.models import (
    ActivityLogCreate, AIChatRequest, AIRecommendRequest, CodeSubmitRequest,
    ProgressUpdate, ResetPasswordRequest, TopicResponse, UserCreate, UserLogin,
)
from backend.routes import auth

send_reset_email = auth.send_reset_email


class Users:
    def __init__(self):
        self.user = {
            "_id": ObjectId(), "name": "Learner", "email": "learner@example.com",
            "password_hash": tokens.hash_password("old-password"),
            "profile": {"experience_level": "fresher", "interests": []},
            "created_at": datetime.now(timezone.utc),
        }
        self.updates = []

    async def find_one(self, query):
        if query.get("email") == self.user["email"]:
            return dict(self.user)
        return None

    async def update_one(self, query, changes):
        self.updates.append((query, changes))
        for key, value in query.items():
            actual = self.user.get(key)
            if isinstance(value, dict):
                if actual is None or actual <= value["$gt"]:
                    return SimpleNamespace(modified_count=0)
            elif actual != value:
                return SimpleNamespace(modified_count=0)
        self.user.update(changes.get("$set", {}))
        for key, value in changes.get("$inc", {}).items():
            self.user[key] = self.user.get(key, 0) + value
        for key in changes.get("$unset", {}):
            self.user.pop(key, None)
        return SimpleNamespace(modified_count=1)


@pytest.fixture
def security_client(monkeypatch):
    monkeypatch.setattr(tokens.settings, "JWT_SECRET", "test-only-signing-key-not-a-secret-123456")
    monkeypatch.setattr(auth.settings, "SMTP_HOST", "smtp.example.test")
    monkeypatch.setattr(auth.settings, "SMTP_FROM_EMAIL", "sender@example.com")
    monkeypatch.setattr(auth.settings, "SMTP_USERNAME", "")
    monkeypatch.setattr(auth.settings, "SMTP_PASSWORD", "")
    monkeypatch.setattr(auth.settings, "REFRESH_TOKEN_EXPIRE_DAYS", 2)
    monkeypatch.setattr(auth.settings, "EMAIL_PROVIDER", "smtp", raising=False)
    monkeypatch.setattr(auth.settings, "RESEND_API_KEY", "", raising=False)
    monkeypatch.setattr(auth.settings, "BREVO_API_KEY", "", raising=False)
    monkeypatch.setattr(auth.settings, "APP_ENV", "development", raising=False)
    monkeypatch.setattr(auth.settings, "APP_URL", "http://localhost:8000", raising=False)
    monkeypatch.setattr(auth.settings, "RESET_PASSWORD_BASE_URL", "", raising=False)
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.delenv("COOKIE_SECURE", raising=False)
    monkeypatch.setenv("RESET_PASSWORD_BASE_URL", "https://mentor.example.test")
    users = Users()
    delivered = []
    monkeypatch.setattr(tokens, "get_collection", lambda name: users)
    monkeypatch.setattr(auth, "get_collection", lambda name: users)
    monkeypatch.setattr(auth, "send_reset_email", lambda email, link: delivered.append((email, link)))
    app = FastAPI()
    app.include_router(auth.router)
    with TestClient(app) as client:
        yield client, users, delivered


def login(client):
    return client.post("/auth/login", json={"email": "learner@example.com", "password": "old-password"})


def request_reset(client, delivered):
    response = client.post("/auth/forgot-password", json={"email": "learner@example.com"})
    assert response.status_code == 200
    return parse_qs(urlsplit(delivered[-1][1]).query)["token"][0]


@pytest.mark.parametrize("environment,override,secure", [
    ("production", None, True), ("production", "false", True),
    ("staging", None, True), ("development", None, False),
    ("test", "true", True), ("local", "false", False),
])
def test_cookie_environment_and_lifetime(security_client, monkeypatch, environment, override, secure):
    client, _, _ = security_client
    monkeypatch.setenv("APP_ENV", environment)
    if override is not None:
        monkeypatch.setenv("COOKIE_SECURE", override)
    response = login(client)
    assert response.status_code == 200
    cookie = response.headers["set-cookie"]
    assert ("Secure" in cookie) is secure
    assert "HttpOnly" in cookie and "SameSite=lax" in cookie and "Path=/" in cookie
    assert "Max-Age=172800" in cookie
    assert response.headers["cache-control"] == "no-store"
    assert "refresh_token" in response.json()
    response = client.post("/auth/refresh", json={"refresh_token": response.json()["refresh_token"]})
    assert response.status_code == 200
    assert ("Secure" in response.headers["set-cookie"]) is secure
    logout = client.post("/auth/logout")
    assert "Max-Age=0" in logout.headers["set-cookie"]
    assert ("Secure" in logout.headers["set-cookie"]) is secure


def test_cookie_defaults_secure_without_environment(security_client, monkeypatch):
    monkeypatch.delenv("APP_ENV", raising=False)
    monkeypatch.delenv("ENVIRONMENT", raising=False)
    monkeypatch.setattr(auth.settings, "APP_ENV", "production", raising=False)
    assert auth.cookie_secure() is True


@pytest.mark.parametrize("body", [[], "token", 12, None, {"refresh_token": {"$ne": None}}, {"refresh_token": ["token"]}])
def test_refresh_rejects_non_string_tokens(security_client, body):
    client, users, _ = security_client
    response = client.post("/auth/refresh", json=body)
    assert response.status_code == 401
    assert users.updates == []


def test_refresh_body_bound(security_client):
    client, _, _ = security_client
    assert client.post("/auth/refresh", content=b"x" * 16385).status_code == 413
    assert client.post("/auth/refresh", content=b"{").status_code == 401


@pytest.mark.parametrize("change", [
    {"exp": None}, {"sub": {"$ne": None}}, {"sub": ""}, {"type": "other"},
    {"uid": {}}, {"ver": True}, {"ver": -1}, {"exp": "tomorrow"}, {"exp": float("inf")}, {"exp": float("nan")},
])
def test_bad_claims_are_rejected(security_client, change):
    payload = {"sub": "learner@example.com", "type": "access", "exp": datetime.now(timezone.utc) + timedelta(minutes=5)}
    payload.update(change)
    token = jwt.encode(payload, tokens.settings.JWT_SECRET, algorithm="HS256")
    with pytest.raises(HTTPException) as error:
        tokens.decode_token(token)
    assert error.value.status_code == 401


@pytest.mark.parametrize("missing", ["exp", "sub", "type"])
def test_claims_are_required(security_client, missing):
    payload = {"sub": "learner@example.com", "type": "access", "exp": datetime.now(timezone.utc) + timedelta(minutes=5)}
    payload.pop(missing)
    with pytest.raises(HTTPException):
        tokens.decode_token(jwt.encode(payload, tokens.settings.JWT_SECRET, algorithm="HS256"))


def test_expired_tampered_oversized_tokens(security_client):
    expired = jwt.encode({"sub": "learner@example.com", "type": "access", "exp": 1}, tokens.settings.JWT_SECRET, algorithm="HS256")
    valid = tokens.create_access_token({"sub": "learner@example.com"})
    for token in (expired, valid + "invalid", "x" * 8193, None):
        with pytest.raises(HTTPException):
            tokens.decode_token(token)


def test_identity_and_token_type_enforcement(security_client):
    client, users, _ = security_client
    assert client.get("/auth/me").status_code == 401
    for token in (
        tokens.create_refresh_token({"sub": users.user["email"]}),
        tokens.create_access_token({"sub": users.user["email"], "uid": str(ObjectId())}),
        tokens.create_access_token({"sub": users.user["email"], "ver": 1}),
    ):
        assert client.get("/auth/me", headers={"Authorization": f"Bearer {token}"}).status_code == 401
    token = tokens.create_refresh_token({"sub": users.user["email"], "uid": str(ObjectId())})
    assert client.post("/auth/refresh", json={"refresh_token": token}).status_code == 401


def test_reset_is_single_use_and_revokes_sessions(security_client):
    client, users, delivered = security_client
    session = login(client).json()
    token = request_reset(client, delivered)
    assert users.user["password_reset_token_hash"] == hashlib.sha256(token.encode()).hexdigest()
    assert token not in repr(users.user)
    response = client.post("/auth/reset-password", json={"token": token, "password": "new-password"})
    assert response.status_code == 200
    assert users.user["auth_version"] == 1
    assert "password_reset_token_hash" not in users.user
    assert tokens.verify_password("new-password", users.user["password_hash"])
    assert client.post("/auth/reset-password", json={"token": token, "password": "new-password"}).status_code == 400
    assert client.get("/auth/me", headers={"Authorization": f"Bearer {session['access_token']}"}).status_code == 401
    client.cookies.clear()
    assert client.post("/auth/refresh", json={"refresh_token": session["refresh_token"]}).status_code == 401


def test_new_reset_supersedes_previous_and_untracked_tokens_fail(security_client):
    client, _, delivered = security_client
    previous = request_reset(client, delivered)
    current = request_reset(client, delivered)
    assert previous != current
    untracked = tokens.create_reset_token("learner@example.com")
    for token in (previous, untracked):
        assert client.post("/auth/reset-password", json={"token": token, "password": "new-password"}).status_code == 400
    assert client.post("/auth/reset-password", json={"token": current, "password": "new-password"}).status_code == 200


def test_atomic_reset_condition_prevents_race(security_client, monkeypatch):
    client, users, delivered = security_client
    token = request_reset(client, delivered)
    original_update = users.update_one

    async def consume_before_update(query, changes):
        users.user.pop("password_reset_token_hash", None)
        return await original_update(query, changes)

    monkeypatch.setattr(users, "update_one", consume_before_update)
    response = client.post("/auth/reset-password", json={"token": token, "password": "new-password"})
    assert response.status_code == 400
    assert tokens.verify_password("old-password", users.user["password_hash"])


def test_reset_expiry_checked_in_database(security_client):
    client, users, delivered = security_client
    token = request_reset(client, delivered)
    users.user["password_reset_expires_at"] = datetime.now(timezone.utc) - timedelta(seconds=1)
    assert client.post("/auth/reset-password", json={"token": token, "password": "new-password"}).status_code == 400


def test_forgot_password_never_discloses_link_or_host(security_client, caplog):
    client, _, delivered = security_client
    known = client.post("/auth/forgot-password", headers={"Host": "attacker.example"}, json={"email": "learner@example.com"})
    unknown = client.post("/auth/forgot-password", json={"email": "missing@example.com"})
    assert known.json() == unknown.json()
    assert set(known.json()) == {"message"}
    assert delivered[0][1].startswith("https://mentor.example.test/reset-password?token=")
    assert "learner@example.com" not in caplog.text
    assert "token=" not in caplog.text


def test_missing_smtp_does_not_issue_or_disclose_tokens(security_client, monkeypatch):
    client, users, delivered = security_client
    monkeypatch.setattr(auth.settings, "SMTP_HOST", "")
    response = client.post("/auth/forgot-password", json={"email": "learner@example.com"})
    assert response.status_code == 200 and set(response.json()) == {"message"}
    assert users.updates == [] and delivered == []


def test_production_reset_requires_trusted_https_base(security_client, monkeypatch):
    client, users, delivered = security_client
    monkeypatch.setenv("APP_ENV", "production")
    for base in ("", "http://mentor.example.test", "https://user:pass@example.test", "https://example.test?token=x", "https://[bad"):
        monkeypatch.setenv("RESET_PASSWORD_BASE_URL", base)
        assert client.post("/auth/forgot-password", json={"email": "learner@example.com"}).status_code == 200
    assert users.updates == [] and delivered == []


def test_reset_email_delegates_to_central_worker(security_client, monkeypatch):
    worker = AsyncMock(return_value=True)
    monkeypatch.setattr(auth, "deliver_reset_email", worker)
    assert asyncio.run(send_reset_email("learner@example.com", "https://mentor.example.test/reset-password?token=test-token")) is True
    worker.assert_awaited_once()


@pytest.mark.parametrize("provider,key_name", [("resend", "RESEND_API_KEY"), ("brevo", "BREVO_API_KEY")])
def test_reset_route_supports_https_email_without_smtp(security_client, monkeypatch, provider, key_name):
    client, users, delivered = security_client
    monkeypatch.setattr(auth.settings, "SMTP_HOST", "")
    monkeypatch.setattr(auth.settings, "EMAIL_PROVIDER", provider, raising=False)
    monkeypatch.setattr(auth.settings, key_name, "test-only-provider-key", raising=False)
    monkeypatch.setattr(auth.settings, "APP_ENV", "production", raising=False)
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.delenv("RESET_PASSWORD_BASE_URL", raising=False)
    monkeypatch.setattr(auth.settings, "RESET_PASSWORD_BASE_URL", "https://mentor.example.test", raising=False)
    response = client.post("/auth/forgot-password", json={"email": "learner@example.com"})
    assert response.status_code == 200 and set(response.json()) == {"message"}
    assert len(delivered) == 1 and "password_reset_token_hash" in users.user


def test_reset_base_falls_back_to_configured_app_url(security_client, monkeypatch):
    monkeypatch.delenv("RESET_PASSWORD_BASE_URL", raising=False)
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setattr(auth.settings, "APP_URL", "https://mentor.example.test", raising=False)
    assert auth.reset_base_url() == "https://mentor.example.test"


def test_password_byte_bounds_and_legacy_login():
    with pytest.raises(ValidationError):
        UserCreate(name="Learner", email="learner@example.com", password="é" * 37)
    with pytest.raises(ValidationError):
        ResetPasswordRequest(token="token", password="short")
    assert UserLogin(email="learner@example.com", password="old").password == "old"
    password = "é" * 36
    assert tokens.verify_password(password, tokens.hash_password(password))
    assert not tokens.verify_password(password + "é", tokens.hash_password(password))
    with pytest.raises(ValueError):
        tokens.hash_password("x" * 73)


@pytest.mark.parametrize("model,data", [
    (UserCreate, {"name": " ", "email": "learner@example.com", "password": "password"}),
    (UserCreate, {"name": "Learner", "email": "learner@example.com", "password": "password", "interests": ["python"] * 21}),
    (AIChatRequest, {"topic_slug": "python", "message": "x" * 8001}),
    (AIChatRequest, {"topic_slug": "python", "message": "Explain this", "subtopic_title": "x" * 201}),
    (AIRecommendRequest, {"topic_slug": "python", "answers": {"answer": "x" * 16385}}),
    (CodeSubmitRequest, {"language": "shell", "code": "whoami"}),
    (CodeSubmitRequest, {"language": "python", "code": "é" * 32769}),
    (ActivityLogCreate, {"minutes_spent": -1, "activity_type": "practice"}),
    (ActivityLogCreate, {"minutes_spent": 1441, "activity_type": "practice"}),
    (ActivityLogCreate, {"minutes_spent": True, "activity_type": "practice"}),
    (ProgressUpdate, {"topic_slug": "python", "status": "invalid"}),
])
def test_input_bounds(model, data):
    with pytest.raises(ValidationError):
        model(**data)
import asyncio


def test_chat_grounding_and_topic_metadata_preserved():
    request = AIChatRequest(topic_slug="python", message="Explain this", subtopic_title="Variables")
    assert request.subtopic_title == "Variables"
    topic = TopicResponse(id="python", domain_slug="python", slug="python", title="Python", difficulty="beginner",
                          schema_version=1, objectives=["Understand values"], prerequisites=["intro"], order=2)
    assert topic.model_dump()["objectives"] == ["Understand values"]
    assert topic.schema_version == 1 and topic.order == 2


class RefreshSessionsColl:
    def __init__(self):
        self.docs = []

    async def insert_one(self, doc):
        self.docs.append(dict(doc))
        return SimpleNamespace(inserted_id=doc["_id"])

    async def find_one(self, query):
        for d in self.docs:
            if all(d.get(k) == v for k, v in query.items()):
                return dict(d)
        return None

    async def update_one(self, query, update):
        for i, d in enumerate(self.docs):
            if all(d.get(k) == v for k, v in query.items()):
                self.docs[i] = {**d, **update.get("$set", {})}
                return SimpleNamespace(modified_count=1)
        return SimpleNamespace(modified_count=0)

    async def update_many(self, query, update):
        count = 0
        for i, d in enumerate(self.docs):
            if all(d.get(k) == v for k, v in query.items()):
                self.docs[i] = {**d, **update.get("$set", {})}
                count += 1
        return SimpleNamespace(modified_count=count)


def test_httponly_cookie_auth_rotating_refresh_and_replay_revocation(monkeypatch):
    monkeypatch.setattr(tokens.settings, "JWT_SECRET", "test-only-signing-key-not-a-secret-123456")
    monkeypatch.setattr(auth.settings, "APP_ENV", "development", raising=False)
    monkeypatch.setenv("APP_ENV", "development")
    users = Users()
    sessions = RefreshSessionsColl()
    monkeypatch.setattr(tokens, "get_collection", lambda name: users)
    monkeypatch.setattr(auth, "get_collection", lambda name: sessions if name == "refresh_sessions" else users)

    app = FastAPI()
    app.include_router(auth.router)

    with TestClient(app) as client:
        res = login(client)
        assert res.status_code == 200
        assert "access_token" in client.cookies and "refresh_token" in client.cookies
        # Access token works via HttpOnly cookie without Bearer header
        me = client.get("/auth/me")
        assert me.status_code == 200
        assert me.json()["email"] == "learner@example.com"

        first_refresh = client.cookies["refresh_token"]
        rotated = client.post("/auth/refresh")
        assert rotated.status_code == 200
        second_refresh = client.cookies["refresh_token"]
        assert second_refresh != first_refresh

        # Replaying old refresh token triggers family revocation and rejects both old and newest tokens
        client.cookies.clear()
        replay = client.post("/auth/refresh", json={"refresh_token": first_refresh})
        assert replay.status_code == 401
        assert client.post("/auth/refresh", json={"refresh_token": second_refresh}).status_code == 401


def test_demo_login_sets_httponly_cookies_and_blocks_reset(monkeypatch):
    monkeypatch.setattr(tokens.settings, "JWT_SECRET", "test-only-signing-key-not-a-secret-123456")
    monkeypatch.setattr(auth.settings, "APP_ENV", "development", raising=False)
    monkeypatch.setattr(auth.settings, "ENABLE_DEMO_LOGIN", True, raising=False)
    monkeypatch.setenv("APP_ENV", "development")

    now = datetime.now(timezone.utc)
    expired_demo_id = ObjectId()
    expired_demo = {
        "_id": expired_demo_id,
        "name": "Demo Learner",
        "email": "demo-expired01@example.com",
        "password_hash": tokens.hash_password("random-demo-pw"),
        "is_demo": True,
        "demo_expires_at": now - timedelta(hours=1),
        "profile": {"experience_level": "fresher", "interests": ["python", "dsa"]},
        "created_at": now - timedelta(hours=7),
    }

    def _matches(doc, query):
        for k, v in (query or {}).items():
            if k == "$or":
                if not any(_matches(doc, branch) for branch in v):
                    return False
            elif isinstance(v, dict):
                val = doc.get(k)
                if "$lt" in v and (val is None or not (val < v["$lt"])):
                    return False
                if "$exists" in v and ((k in doc) != bool(v["$exists"])):
                    return False
            elif doc.get(k) != v:
                return False
        return True

    class MemColl:
        def __init__(self, docs=None):
            self.docs = [dict(d) for d in (docs or [])]

        async def find_one(self, query):
            for doc in self.docs:
                if _matches(doc, query):
                    return dict(doc)
            return None

        def find(self, query=None):
            matched = [dict(d) for d in self.docs if _matches(d, query)]

            class Cursor:
                def limit(self, n):
                    matched[:] = matched[:n]
                    return self

                def __aiter__(self):
                    self._it = iter(matched)
                    return self

                async def __anext__(self):
                    try:
                        return next(self._it)
                    except StopIteration:
                        raise StopAsyncIteration

            return Cursor()

        async def insert_one(self, doc):
            stored = dict(doc)
            stored.setdefault("_id", ObjectId())
            self.docs.append(stored)
            return SimpleNamespace(inserted_id=stored["_id"])

        async def update_one(self, query, update, upsert=False):
            for doc in self.docs:
                if _matches(doc, query):
                    doc.update(update.get("$set", {}))
                    return SimpleNamespace(matched_count=1, modified_count=1)
            if upsert:
                created = {**query, **update.get("$set", {})}
                created.setdefault("_id", ObjectId())
                self.docs.append(created)
                return SimpleNamespace(matched_count=0, modified_count=1)
            return SimpleNamespace(matched_count=0, modified_count=0)

        async def delete_one(self, query):
            before = len(self.docs)
            self.docs = [d for d in self.docs if not _matches(d, query)]
            return SimpleNamespace(deleted_count=before - len(self.docs))

        async def delete_many(self, query):
            return await self.delete_one(query)

    colls = {
        "users": MemColl([expired_demo]),
        "prep_plans": MemColl([{"_id": ObjectId(), "user_id": expired_demo_id, "target_role": "SDE"}]),
        "refresh_sessions": RefreshSessionsColl(),
    }
    monkeypatch.setattr(tokens, "get_collection", lambda name: colls.setdefault(name, MemColl()))
    monkeypatch.setattr(auth, "get_collection", lambda name: colls.setdefault(name, MemColl()))

    app = FastAPI()
    app.include_router(auth.router)
    with TestClient(app) as client:
        res = client.post("/auth/demo")
        assert res.status_code == 200
        body = res.json()
        assert body["demo"] is True and body["cookie_auth"] is True
        assert body["user"]["email"].startswith("demo-") and body["user"]["email"].endswith("@example.com")
        assert body["user"]["email"] != auth.DEMO_EMAIL
        assert "access_token" not in body and "refresh_token" not in body
        assert "access_token" in client.cookies and "refresh_token" in client.cookies
        assert client.get("/auth/me").status_code == 200

        # Expired demo user and its owned records were auto-cleaned on new demo creation
        remaining_ids = [d["_id"] for d in colls["users"].docs]
        assert expired_demo_id not in remaining_ids
        assert all(p.get("user_id") != expired_demo_id for p in colls["prep_plans"].docs)

        # Demo user receives a lived-in seeded workspace (streak, DSA solved, spoken session, mastered topics, prep plan)
        assert colls["streaks"].docs[0]["current_streak"] == 4
        assert len(colls["dsa_submissions"].docs) == 3
        assert len(colls["spoken_interview_sessions"].docs) == 1
        assert len(colls["user_mastery"].docs) == 3
        assert colls["prep_plans"].docs[0]["summary"]["completed_tasks"] == 3

        # Demo account cannot use password reset or account deletion
        token = tokens.create_reset_token(body["user"]["email"])
        assert client.post("/auth/reset-password", json={"token": token, "password": "new-password"}).status_code == 400
        assert client.delete("/auth/account").status_code == 403

    # A second concurrent visitor receives an isolated ephemeral demo user
    with TestClient(app) as client2:
        res2 = client2.post("/auth/demo")
        assert res2.status_code == 200
        body2 = res2.json()
        assert body2["user"]["id"] != body["user"]["id"]
        assert body2["user"]["email"] != body["user"]["email"]
        assert len(colls["users"].docs) == 2


def test_delete_account_clears_user_and_cookies_and_serves_legal_pages(monkeypatch):
    from backend.main import app as full_app

    monkeypatch.setattr(tokens.settings, "JWT_SECRET", "test-only-signing-key-not-a-secret-123456")
    monkeypatch.setattr(auth.settings, "APP_ENV", "development", raising=False)
    monkeypatch.setenv("APP_ENV", "development")

    uid = ObjectId()
    user_doc = {
        "_id": uid,
        "name": "Learner",
        "email": "learner@example.com",
        "password_hash": tokens.hash_password("pw123456"),
        "profile": {"experience_level": "fresher", "interests": []},
        "created_at": datetime.now(timezone.utc),
    }

    class DeletableColl:
        def __init__(self, docs):
            self.docs = list(docs)

        async def find_one(self, query):
            for d in self.docs:
                if all(d.get(k) == v for k, v in query.items()):
                    return dict(d)
            return None

        async def insert_one(self, doc):
            self.docs.append(dict(doc))
            return SimpleNamespace(inserted_id=doc.get("_id"))

        async def update_one(self, query, update):
            for i, d in enumerate(self.docs):
                if all(d.get(k) == v for k, v in query.items()):
                    self.docs[i] = {**d, **update.get("$set", {})}
                    return SimpleNamespace(modified_count=1)
            return SimpleNamespace(modified_count=0)

        async def update_many(self, query, update):
            count = 0
            for i, d in enumerate(self.docs):
                if all(d.get(k) == v for k, v in query.items()):
                    self.docs[i] = {**d, **update.get("$set", {})}
                    count += 1
            return SimpleNamespace(modified_count=count)

        async def delete_one(self, query):
            before = len(self.docs)
            self.docs = [d for d in self.docs if not all(d.get(k) == v for k, v in query.items())]
            return SimpleNamespace(deleted_count=before - len(self.docs))

        async def delete_many(self, query):
            return await self.delete_one(query)

    colls = {
        "users": DeletableColl([user_doc]),
        "user_progress": DeletableColl([{"user_id": uid, "topic_slug": "t1"}]),
        "user_mastery": DeletableColl([{"user_id": uid, "topic_slug": "t1", "score": 80}]),
        "prep_plans": DeletableColl([{"user_id": uid, "target_role": "Backend"}]),
        "spoken_interview_sessions": DeletableColl([{"user_id": str(uid), "domain_slug": "python"}]),
        "interview_sessions": DeletableColl([{"user_id": uid, "domain_slug": "python"}]),
        "refresh_sessions": DeletableColl([]),
    }
    monkeypatch.setattr(tokens, "get_collection", lambda name: colls.setdefault(name, DeletableColl([])))
    monkeypatch.setattr(auth, "get_collection", lambda name: colls.setdefault(name, DeletableColl([])))

    app = FastAPI()
    app.include_router(auth.router)
    with TestClient(app) as client:
        assert client.post("/auth/login", json={"email": "learner@example.com", "password": "pw123456"}).status_code == 200
        assert len(colls["refresh_sessions"].docs) == 1
        del_res = client.delete("/auth/account")
        assert del_res.status_code == 200
        assert del_res.json()["deleted"] is True
        assert colls["users"].docs == []
        assert colls["user_progress"].docs == []
        assert colls["user_mastery"].docs == []
        assert colls["prep_plans"].docs == []
        assert colls["spoken_interview_sessions"].docs == []
        assert colls["interview_sessions"].docs == []
        assert colls["refresh_sessions"].docs == []
        assert client.get("/auth/me").status_code == 401

    public_client = TestClient(full_app)
    assert public_client.get("/privacy").status_code == 200
    assert public_client.get("/terms").status_code == 200
