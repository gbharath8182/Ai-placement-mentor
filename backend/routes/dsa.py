"""Placement DSA track catalog and filtering endpoints."""

from typing import Optional

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Query

from backend.auth import get_optional_user
from backend.database import get_collection
from backend.dsa import DSA_PATTERNS, load_dsa_problems, public_dsa_problem

router = APIRouter(prefix="/dsa", tags=["dsa"])


@router.get("/problems")
async def list_dsa_problems(
    pattern: Optional[str] = Query(default=None, max_length=64),
    difficulty: Optional[str] = Query(default=None, pattern=r"^(easy|medium|hard)$"),
    company: Optional[str] = Query(default=None, max_length=64),
    q: Optional[str] = Query(default=None, max_length=80),
    current_user: Optional[dict] = Depends(get_optional_user),
):
    problems = load_dsa_problems()
    solved_ids: set[str] = set()
    if current_user and current_user.get("id"):
        cursor = get_collection("dsa_submissions").find(
            {"user_id": ObjectId(current_user["id"]), "passed": True},
            {"problem_id": 1},
        ).limit(200)
        async for doc in cursor:
            if doc.get("problem_id"):
                solved_ids.add(str(doc["problem_id"]))

    all_companies = sorted({c for item in problems for c in item.get("companies", [])})
    difficulty_counts = {
        level: sum(1 for item in problems if item.get("difficulty") == level)
        for level in ("easy", "medium", "hard")
    }

    filtered = []
    search_q = " ".join((q or "").split()).casefold()
    company_q = (company or "").strip().casefold()
    pattern_q = (pattern or "").strip()
    for item in problems:
        if pattern_q and item.get("pattern") != pattern_q:
            continue
        if difficulty and item.get("difficulty") != difficulty:
            continue
        if company_q and not any(c.casefold() == company_q for c in item.get("companies", [])):
            continue
        if search_q:
            hay = f"{item['title']} {item['pattern']} {' '.join(item.get('companies', []))}".casefold()
            if search_q not in hay:
                continue
        filtered.append(public_dsa_problem(item, solved=(item["id"] in solved_ids)))

    return {
        "problems": filtered,
        "total": len(problems),
        "filtered_count": len(filtered),
        "solved_count": len(solved_ids),
        "patterns": list(DSA_PATTERNS),
        "companies": all_companies,
        "difficulty_counts": difficulty_counts,
    }


@router.get("/problems/{slug}")
async def get_dsa_problem(slug: str, current_user: Optional[dict] = Depends(get_optional_user)):
    problems = load_dsa_problems()
    match = next((item for item in problems if item["slug"] == slug), None)
    if not match:
        raise HTTPException(status_code=404, detail="DSA problem not found")
    solved = False
    if current_user and current_user.get("id"):
        doc = await get_collection("dsa_submissions").find_one(
            {"user_id": ObjectId(current_user["id"]), "problem_id": match["id"], "passed": True}
        )
        solved = bool(doc)
    return public_dsa_problem(match, solved=solved)
