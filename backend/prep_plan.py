"""Deterministic personalized weekly placement preparation schedule generator."""

from datetime import date, datetime, timezone
import hashlib
import math
from typing import Iterable

from backend.curriculum import load_curriculum
from backend.dsa import load_dsa_problems
from backend.mastery import summarize_mastery

ROLE_PROFILES = {
    "global_swe": {
        "label": "Global SWE / Self-Taught",
        "patterns": (
            "Arrays & Hashing", "Two Pointers", "Sliding Window", "Stack & Queue",
            "Binary Search", "Trees & BST", "Heaps & Intervals", "Graphs & Grids",
            "Dynamic Programming", "Linked List", "Greedy & Backtracking",
        ),
        "interview_mode": "technical",
    },
    "sde_backend": {
        "label": "SDE / Backend Engineer",
        "patterns": (
            "Arrays & Hashing", "Two Pointers", "Sliding Window", "Stack & Queue",
            "Binary Search", "Linked List", "Trees & BST", "Heaps & Intervals",
            "Graphs & Grids", "Dynamic Programming", "Greedy & Backtracking",
        ),
        "interview_mode": "technical",
    },
    "fullstack": {
        "label": "Full-Stack Developer",
        "patterns": (
            "Arrays & Hashing", "Two Pointers", "Sliding Window", "Stack & Queue",
            "Binary Search", "Trees & BST", "Graphs & Grids", "Heaps & Intervals",
            "Linked List", "Greedy & Backtracking", "Dynamic Programming",
        ),
        "interview_mode": "mixed",
    },
    "data_ml": {
        "label": "Data / ML Engineer",
        "patterns": (
            "Arrays & Hashing", "Binary Search", "Sliding Window", "Heaps & Intervals",
            "Graphs & Grids", "Dynamic Programming", "Trees & BST", "Two Pointers",
            "Stack & Queue", "Greedy & Backtracking", "Linked List",
        ),
        "interview_mode": "technical",
    },
    "campus_general": {
        "label": "Campus Placement (Product & Service)",
        "patterns": (
            "Arrays & Hashing", "Two Pointers", "Sliding Window", "Stack & Queue",
            "Binary Search", "Linked List", "Trees & BST", "Greedy & Backtracking",
            "Graphs & Grids", "Dynamic Programming", "Heaps & Intervals",
        ),
        "interview_mode": "mixed",
    },
}


def _task_id(kind: str, ref: str) -> str:
    return hashlib.sha256(f"{kind}:{ref}".encode("utf-8")).hexdigest()[:16]


def _classify_lessons(
    topics: list[dict],
    mastery_docs: dict[str, dict],
    progress_docs: dict[str, dict],
    now: datetime,
) -> list[dict]:
    """Order unfinished/weak lessons by weak mastery first, then prerequisite order."""
    weak_items = []
    review_items = []
    unseen_items = []
    mastered_slugs = set()

    for topic in sorted(topics, key=lambda t: t.get("order", 999)):
        slug = topic["slug"]
        mdoc = mastery_docs.get(slug)
        pdoc = progress_docs.get(slug)
        summary = summarize_mastery(topic, mdoc, now=now) if mdoc else None

        if summary and summary["status"] == "mastered":
            mastered_slugs.add(slug)
            continue

        if summary and summary["status"] == "weak" and summary.get("retained_evidence_count", 0) > 0:
            weak_concepts = [c["concept_id"] for c in summary.get("concepts", []) if c.get("status") != "mastered"]
            reason = (
                f"Weak mastery score ({summary.get('score', 0):.0f}%) — focus on {', '.join(weak_concepts[:2])}"
                if weak_concepts else f"Weak mastery score ({summary.get('score', 0):.0f}%)"
            )
            weak_items.append({"topic": topic, "priority": 1, "reason": reason})
        elif summary and summary["status"] == "review":
            review_items.append({
                "topic": topic,
                "priority": 2,
                "reason": summary["next_activity"]["reason"],
            })
        elif pdoc and pdoc.get("status") == "in_progress":
            review_items.append({
                "topic": topic,
                "priority": 2,
                "reason": "Started previously — finish checks and coding task",
            })
        elif not (pdoc and pdoc.get("status") == "completed"):
            unseen_items.append({
                "topic": topic,
                "priority": 3,
                "reason": "Core foundation in prerequisite order",
            })

    # Respect prerequisite ordering inside unseen_items while prioritizing weak/review first.
    ordered = weak_items + review_items + unseen_items
    seen_slugs = set()
    final_list = []
    for entry in ordered:
        slug = entry["topic"]["slug"]
        if slug in seen_slugs or slug in mastered_slugs:
            continue
        seen_slugs.add(slug)
        final_list.append({
            "task_id": _task_id("lesson", slug),
            "kind": "lesson",
            "title": entry["topic"]["title"],
            "topic_slug": slug,
            "target_url": f"/topic/{slug}",
            "reason": entry["reason"],
            "estimated_hours": 1.5,
            "priority": entry["priority"],
        })
    return final_list


def _select_dsa_tasks(
    role_key: str,
    focus_companies: Iterable[str],
    solved_dsa_ids: set[str],
    total_weeks: int,
) -> list[dict]:
    profile = ROLE_PROFILES.get(role_key, ROLE_PROFILES["campus_general"])
    pattern_rank = {p: idx for idx, p in enumerate(profile["patterns"])}
    diff_rank = {"easy": 0, "medium": 1, "hard": 2}
    company_set = {c.strip().casefold() for c in focus_companies if c.strip()}

    candidates = []
    for prob in load_dsa_problems():
        if prob["id"] in solved_dsa_ids:
            continue
        prob_companies = {c.casefold() for c in prob.get("companies", [])}
        company_match = bool(company_set & prob_companies)
        candidates.append((
            0 if company_match else 1,
            diff_rank.get(prob["difficulty"], 1),
            pattern_rank.get(prob["pattern"], 99),
            prob,
            company_match,
        ))

    candidates.sort(key=lambda item: (item[0], item[1], item[2], item[3]["title"]))
    # Cap DSA tasks cleanly to realistic workload across available weeks
    max_dsa = min(len(candidates), max(6, total_weeks * 4))
    tasks = []
    for _, _, _, prob, company_match in candidates[:max_dsa]:
        tags = ", ".join(prob["companies"][:2])
        reason = (
            f"Company match ({tags}) · {prob['pattern']} ({prob['difficulty']})"
            if company_match
            else f"High-yield {prob['pattern']} ({prob['difficulty']}) · {tags}"
        )
        tasks.append({
            "task_id": _task_id("dsa", prob["slug"]),
            "kind": "dsa",
            "title": f"DSA: {prob['title']}",
            "topic_slug": prob["topic_slug"],
            "target_url": f"/dsa?slug={prob['slug']}",
            "reason": reason,
            "estimated_hours": 1.0 if prob["difficulty"] == "easy" else 1.5,
            "difficulty": prob["difficulty"],
            "pattern": prob["pattern"],
        })
    return tasks


def build_prep_plan(
    *,
    target_role: str,
    interview_date: date,
    weekly_hours: int,
    focus_companies: list[str] | None = None,
    include_aptitude: bool = True,
    mastery_docs: dict[str, dict] | None = None,
    progress_docs: dict[str, dict] | None = None,
    solved_dsa_ids: set[str] | None = None,
    completed_task_ids: set[str] | None = None,
    today: date | None = None,
) -> dict:
    """Build a realistic week-by-week schedule anchored on learner mastery and deadline."""
    now_dt = datetime.now(timezone.utc)
    base_today = today or now_dt.date()
    days_remaining = max(1, (interview_date - base_today).days)
    total_weeks = max(1, min(16, math.ceil(days_remaining / 7)))

    role_key = target_role if target_role in ROLE_PROFILES else "campus_general"
    role_label = ROLE_PROFILES[role_key]["label"] if target_role in ROLE_PROFILES else target_role.strip()
    companies = [c.strip() for c in (focus_companies or []) if c.strip()][:8]
    completed_set = set(completed_task_ids or set())

    topics = load_curriculum()["topics"]
    lesson_tasks = _classify_lessons(topics, mastery_docs or {}, progress_docs or {}, now_dt)
    dsa_tasks = _select_dsa_tasks(role_key, companies, solved_dsa_ids or set(), total_weeks)

    # Interleave lessons, DSA problems, aptitude, mock interviews, and resume review across weeks.
    weeks = []
    lesson_idx = 0
    dsa_idx = 0

    for week_num in range(1, total_weeks + 1):
        week_tasks = []
        used_hours = 0.0
        budget = float(weekly_hours)

        # Always schedule at least 1 weak/core lesson early if available
        while lesson_idx < len(lesson_tasks) and (used_hours + lesson_tasks[lesson_idx]["estimated_hours"] <= budget or not week_tasks):
            if len([t for t in week_tasks if t["kind"] == "lesson"]) >= 2 and dsa_idx < len(dsa_tasks):
                break
            task = dict(lesson_tasks[lesson_idx])
            task["completed"] = task["task_id"] in completed_set
            week_tasks.append(task)
            used_hours += task["estimated_hours"]
            lesson_idx += 1
            if used_hours >= budget * 0.55 and dsa_idx < len(dsa_tasks):
                break

        # Fill remaining weekly hours with DSA practice
        while dsa_idx < len(dsa_tasks) and used_hours + dsa_tasks[dsa_idx]["estimated_hours"] <= budget:
            task = dict(dsa_tasks[dsa_idx])
            task["completed"] = task["task_id"] in completed_set
            week_tasks.append(task)
            used_hours += task["estimated_hours"]
            dsa_idx += 1

        # Add milestone tasks (aptitude early when enabled, mock interviews & resume in later weeks)
        if include_aptitude and week_num == 1 and used_hours + 1.0 <= budget + 0.5:
            tid = _task_id("aptitude", "baseline-drill")
            week_tasks.append({
                "task_id": tid,
                "kind": "aptitude",
                "title": "Aptitude & Reasoning Timed Drill",
                "topic_slug": "general-mentor",
                "target_url": "/aptitude",
                "reason": "Establish placement speed and accuracy baseline",
                "estimated_hours": 1.0,
                "completed": tid in completed_set,
            })
            used_hours += 1.0

        if week_num >= max(1, total_weeks - 1):
            tid_resume = _task_id("resume", f"week-{week_num}")
            if used_hours + 1.0 <= budget + 1.0:
                week_tasks.append({
                    "task_id": tid_resume,
                    "kind": "resume",
                    "title": "ATS Resume & Project Story Polish",
                    "topic_slug": "general-mentor",
                    "target_url": "/resume",
                    "reason": f"Tailor projects and keywords for {role_label}",
                    "estimated_hours": 1.0,
                    "completed": tid_resume in completed_set,
                })
                used_hours += 1.0

        if week_num == total_weeks or week_num % 2 == 0:
            tid_int = _task_id("interview", f"week-{week_num}")
            if used_hours + 1.0 <= budget + 1.0:
                week_tasks.append({
                    "task_id": tid_int,
                    "kind": "interview",
                    "title": f"Timed Mock Interview ({ROLE_PROFILES[role_key]['interview_mode'].title()})",
                    "topic_slug": "general-mentor",
                    "target_url": "/mock-interview",
                    "reason": "Practice spoken/technical explanations under rubric grading",
                    "estimated_hours": 1.0,
                    "completed": tid_int in completed_set,
                })
                used_hours += 1.0

        focus_theme = (
            "Foundations & Weak Concept Repair" if week_num == 1
            else ("Final Interview Simulation & Resume Lock" if week_num == total_weeks
                  else "Pattern Fluency & Problem Solving")
        )
        weeks.append({
            "week": week_num,
            "theme": focus_theme,
            "planned_hours": round(used_hours, 1),
            "tasks": week_tasks,
        })

    all_tasks = [t for w in weeks for t in w["tasks"]]
    completed_count = sum(1 for t in all_tasks if t["completed"])
    weak_count = sum(1 for item in lesson_tasks if item["priority"] == 1)
    return {
        "target_role": target_role,
        "target_role_label": role_label,
        "interview_date": interview_date.isoformat(),
        "days_remaining": days_remaining,
        "total_weeks": total_weeks,
        "weekly_hours": weekly_hours,
        "include_aptitude": include_aptitude,
        "focus_companies": companies,
        "summary": {
            "total_tasks": len(all_tasks),
            "completed_tasks": completed_count,
            "weak_topics_prioritized": weak_count,
            "dsa_problems_scheduled": sum(1 for t in all_tasks if t["kind"] == "dsa"),
            "disclaimer": "Heuristic schedule built from your mastery evidence, solved DSA track, and prerequisite order. Adjust weekly hours anytime.",
        },
        "weeks": weeks,
        "updated_at": now_dt.isoformat(),
    }
