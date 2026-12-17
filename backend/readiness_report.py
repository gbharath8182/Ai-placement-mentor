"""Generate an evidence-based learner readiness PDF using verified server records."""

from datetime import datetime, timezone
import hashlib
from html import escape
from io import BytesIO
import json
from pathlib import Path
import secrets

from bson import ObjectId
from pymongo.errors import PyMongoError
import reportlab
from reportlab.graphics.barcode.qr import QrCodeWidget
from reportlab.graphics.shapes import Drawing
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import HRFlowable, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from backend.database import get_collection
from backend.dsa import load_dsa_problems
from backend.fundamentals import load_cs_questions
from backend.mastery import summarize_mastery
from backend.routes.content import builtin_curriculum


HONESTY_STATEMENT = (
    "Evidence summary only: this report aggregates verified server-graded checks, "
    "completed exercises, and logged sessions. It intentionally omits synthetic "
    "'job ready' scores or hiring predictions."
)


async def _find_list(coll_name: str, query: dict, limit: int = 500) -> list[dict]:
    coll = get_collection(coll_name)
    if coll is None or not hasattr(coll, "find"):
        return []
    cursor = coll.find(query)
    if hasattr(cursor, "limit"):
        cursor = cursor.limit(limit)
    return [doc async for doc in cursor]


async def collect_readiness_evidence(current_user: dict) -> dict:
    """Gather verified progress, DSA, CS fundamentals, interview, and prep-plan facts for one learner."""
    user_id_str = str(current_user["id"])
    owner = ObjectId(user_id_str) if ObjectId.is_valid(user_id_str) else user_id_str
    id_query = {"user_id": {"$in": [owner, user_id_str]}} if owner != user_id_str else {"user_id": user_id_str}

    builtin = builtin_curriculum()
    topics_by_slug = {doc["slug"]: doc for doc in builtin["topics"]}

    progress_docs = await _find_list("user_progress", id_query)
    completed_slugs = {
        doc.get("topic_slug")
        for doc in progress_docs
        if doc.get("status") == "completed" and doc.get("topic_slug")
    }

    mastery_docs = await _find_list("user_mastery", id_query)
    mastered_count = 0
    weak_topics = []
    for doc in mastery_docs:
        slug = doc.get("topic_slug")
        topic_doc = topics_by_slug.get(slug)
        if not topic_doc:
            continue
        try:
            summary = summarize_mastery(topic_doc, doc)
        except (ValueError, TypeError, AttributeError):
            continue
        status = summary.get("status")
        if status == "mastered":
            mastered_count += 1
        elif status in {"needs_review", "weak", "in_progress"}:
            weak_topics.append(topic_doc.get("title", slug))

    dsa_docs = await _find_list("dsa_submissions", id_query)
    dsa_catalog = {p["slug"]: p for p in load_dsa_problems()}
    solved_slugs = {
        slug_val
        for doc in dsa_docs
        if doc.get("passed") is True
        and (slug_val := (doc.get("problem_slug") or doc.get("slug"))) in dsa_catalog
    }
    by_difficulty = {"easy": 0, "medium": 0, "hard": 0}
    for slug in solved_slugs:
        diff = dsa_catalog[slug].get("difficulty", "easy")
        if diff in by_difficulty:
            by_difficulty[diff] += 1

    fund_docs = await _find_list("fundamentals_attempts", id_query)
    cs_catalog = {q["id"]: q for q in load_cs_questions()}
    valid_fund = [d for d in fund_docs if d.get("question_id") in cs_catalog]
    fund_correct = sum(1 for d in valid_fund if d.get("correct") is True)

    text_interviews = await _find_list("interview_sessions", id_query)
    spoken_interviews = await _find_list("spoken_interview_sessions", id_query)

    plan_coll = get_collection("prep_plans")
    plan_doc = None
    if plan_coll is not None and hasattr(plan_coll, "find_one"):
        plan_doc = await plan_coll.find_one(id_query)

    plan_tasks = list((plan_doc or {}).get("tasks", []))
    if not plan_tasks and isinstance((plan_doc or {}).get("weeks"), list):
        plan_tasks = [t for w in plan_doc["weeks"] for t in (w.get("tasks") or [])]
    plan_completed = sum(1 for t in plan_tasks if t.get("completed"))

    return {
        "learner_name": current_user.get("name") or "Learner",
        "experience_level": (current_user.get("profile") or {}).get("experience_level", "fresher"),
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "lessons_completed": len(completed_slugs),
        "total_topics": len(topics_by_slug),
        "topics_mastered": mastered_count,
        "review_topics": sorted(set(weak_topics))[:6],
        "dsa_solved": len(solved_slugs),
        "dsa_total": len(dsa_catalog),
        "dsa_by_difficulty": by_difficulty,
        "fundamentals_answered": len(valid_fund),
        "fundamentals_correct": fund_correct,
        "fundamentals_total": len(cs_catalog),
        "text_interview_sessions": len(text_interviews),
        "spoken_interview_sessions": len(spoken_interviews),
        "prep_plan": {
            "configured": bool(plan_doc),
            "target_role": (plan_doc or {}).get("target_role", ""),
            "interview_date": (plan_doc or {}).get("interview_date", ""),
            "tasks_completed": plan_completed,
            "tasks_total": len(plan_tasks),
        },
        "honesty_statement": HONESTY_STATEMENT,
    }


def _ensure_fonts():
    font_directory = Path(reportlab.__file__).parent / "fonts"
    if "ResumeSans" not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont("ResumeSans", str(font_directory / "Vera.ttf")))
        pdfmetrics.registerFont(TTFont("ResumeSans-Bold", str(font_directory / "VeraBd.ttf")))
        pdfmetrics.registerFontFamily(
            "ResumeSans",
            normal="ResumeSans",
            bold="ResumeSans-Bold",
            italic="ResumeSans",
            boldItalic="ResumeSans-Bold",
        )


def build_verification_snapshot(user_id: str, evidence: dict, app_url: str = "") -> dict:
    """Create a tamper-evident read-only public snapshot record without exposing PII."""
    snapshot_id = secrets.token_urlsafe(12)
    canonical_payload = {
        "learner_name": evidence.get("learner_name", "Learner"),
        "experience_level": evidence.get("experience_level", "fresher"),
        "generated_at": evidence.get("generated_at", ""),
        "lessons_completed": int(evidence.get("lessons_completed", 0)),
        "total_topics": int(evidence.get("total_topics", 0)),
        "topics_mastered": int(evidence.get("topics_mastered", 0)),
        "dsa_solved": int(evidence.get("dsa_solved", 0)),
        "dsa_total": int(evidence.get("dsa_total", 0)),
        "fundamentals_answered": int(evidence.get("fundamentals_answered", 0)),
        "fundamentals_correct": int(evidence.get("fundamentals_correct", 0)),
        "text_interview_sessions": int(evidence.get("text_interview_sessions", 0)),
        "spoken_interview_sessions": int(evidence.get("spoken_interview_sessions", 0)),
    }
    digest = hashlib.sha256(json.dumps(canonical_payload, sort_keys=True).encode("utf-8")).hexdigest()[:16]
    base = (app_url or "").rstrip("/")
    verify_url = f"{base}/verify/{snapshot_id}" if base else f"/verify/{snapshot_id}"
    return {
        "_id": snapshot_id,
        "snapshot_id": snapshot_id,
        "user_id": str(user_id),
        **canonical_payload,
        "sha256_short": digest,
        "verify_url": verify_url,
        "created_at": datetime.now(timezone.utc),
    }


async def persist_verification_snapshot(snapshot: dict) -> bool:
    """Best-effort store verification snapshot without breaking offline/mocked exports."""
    try:
        coll = get_collection("readiness_snapshots")
        if coll is not None and hasattr(coll, "insert_one"):
            await coll.insert_one(dict(snapshot))
            return True
    except (RuntimeError, PyMongoError):
        return False
    return False


async def lookup_verification_snapshot(snapshot_id: str) -> dict | None:
    """Load public verification fields for one immutable snapshot ID."""
    try:
        coll = get_collection("readiness_snapshots")
        if coll is None or not hasattr(coll, "find_one"):
            return None
        doc = await coll.find_one({"snapshot_id": snapshot_id})
        if not doc:
            return None
        return {k: v for k, v in doc.items() if k not in {"_id", "user_id", "created_at"}}
    except (RuntimeError, PyMongoError):
        return None


def _qr_drawing(value: str, size: int = 68) -> Drawing:
    widget = QrCodeWidget(value)
    bounds = widget.getBounds()
    w = max(1.0, bounds[2] - bounds[0])
    h = max(1.0, bounds[3] - bounds[1])
    drawing = Drawing(size, size, transform=[size / w, 0, 0, size / h, 0, 0])
    drawing.add(widget)
    return drawing


def render_readiness_pdf(evidence: dict, *, verify_url: str = "", sha256_short: str = "") -> bytes:
    """Render an evidence summary PDF for the signed-in learner."""
    _ensure_fonts()
    output = BytesIO()
    styles = {
        "title": ParagraphStyle("rep_title", fontName="ResumeSans-Bold", fontSize=19, leading=24, alignment=TA_LEFT, spaceAfter=4),
        "subtitle": ParagraphStyle("rep_sub", fontName="ResumeSans", fontSize=9.5, leading=14, textColor=colors.HexColor("#4B5563"), spaceAfter=10),
        "heading": ParagraphStyle("rep_h", fontName="ResumeSans-Bold", fontSize=10.5, leading=14, spaceBefore=12, spaceAfter=4, keepWithNext=True),
        "body": ParagraphStyle("rep_body", fontName="ResumeSans", fontSize=9.5, leading=14, spaceAfter=4),
        "bullet": ParagraphStyle("rep_bullet", fontName="ResumeSans", fontSize=9.5, leading=14, leftIndent=12, spaceAfter=3),
        "note": ParagraphStyle("rep_note", fontName="ResumeSans", fontSize=8.5, leading=13, textColor=colors.HexColor("#374151"), spaceBefore=10),
    }

    name = escape(str(evidence.get("learner_name") or "Learner"))
    level = escape(str(evidence.get("experience_level") or "fresher"))
    generated = escape(str(evidence.get("generated_at") or ""))

    story = [
        Paragraph(f"Placement Practice Evidence Report — {name}", styles["title"]),
        Paragraph(f"Track level: {level}  |  Generated: {generated}", styles["subtitle"]),
        HRFlowable(width="100%", thickness=0.6, color=colors.HexColor("#CBD5E1"), spaceAfter=8),
    ]

    def add_section(heading_text: str, bullets: list[str]):
        story.append(Paragraph(escape(heading_text.upper()), styles["heading"]))
        rule = HRFlowable(width="100%", thickness=0.4, color=colors.HexColor("#E2E8F0"), spaceAfter=5)
        rule.keepWithNext = True
        story.append(rule)
        for line in bullets:
            story.append(Paragraph(escape(line), styles["bullet"], bulletText="•"))

    add_section(
        "Curriculum & Concept Checks",
        [
            f"Completed lessons: {evidence['lessons_completed']} of {evidence['total_topics']} curated topics",
            f"Verified mastered topics: {evidence['topics_mastered']}",
            "Topics queued for spaced review: "
            + (", ".join(evidence["review_topics"]) if evidence["review_topics"] else "None flagged yet"),
        ],
    )

    diff = evidence["dsa_by_difficulty"]
    add_section(
        "DSA Coding Track (Server & Sandbox Verified)",
        [
            f"Solved problems: {evidence['dsa_solved']} of {evidence['dsa_total']}",
            f"Difficulty breakdown — Easy: {diff['easy']}, Medium: {diff['medium']}, Hard: {diff['hard']}",
        ],
    )

    fund_ans = evidence["fundamentals_answered"]
    fund_acc = f"{round(100 * evidence['fundamentals_correct'] / fund_ans)}%" if fund_ans else "No attempts yet"
    add_section(
        "CS Fundamentals (OS, DBMS, Networks, OOP)",
        [
            f"Questions checked: {fund_ans} of {evidence['fundamentals_total']} (Accuracy: {fund_acc})",
        ],
    )

    plan = evidence["prep_plan"]
    plan_line = (
        f"Active plan for {plan['target_role']} (target {plan['interview_date']}): "
        f"{plan['tasks_completed']} of {plan['tasks_total']} weekly tasks completed"
        if plan["configured"]
        else "No personalized prep schedule configured yet"
    )
    add_section(
        "Interviews & Weekly Study Plan",
        [
            f"Text mock interview sessions started: {evidence['text_interview_sessions']}",
            f"Spoken interview sessions recorded: {evidence['spoken_interview_sessions']}",
            plan_line,
        ],
    )

    story.append(Spacer(1, 8))
    honesty = Paragraph(escape(evidence.get("honesty_statement") or HONESTY_STATEMENT), styles["note"])
    if verify_url:
        qr_value = verify_url
        verify_copy = Paragraph(
            f"<b>Verified Snapshot:</b> {escape(verify_url)}<br/>"
            f"<b>Integrity Hash:</b> {escape(sha256_short or '—')}<br/>"
            + escape(evidence.get("honesty_statement") or HONESTY_STATEMENT),
            styles["note"],
        )
        qr_table = Table([[verify_copy, _qr_drawing(qr_value, 64)]], colWidths=[430, 74])
        qr_table.setStyle(TableStyle([
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("LEFTPADDING", (0, 0), (-1, -1), 0),
            ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ]))
        story.append(qr_table)
    else:
        story.append(honesty)

    def page_footer(canvas, template):
        canvas.saveState()
        canvas.setFont("ResumeSans", 7)
        canvas.setFillColor(colors.HexColor("#64717A"))
        canvas.drawRightString(A4[0] - 42, 24, f"AI Placement Mentor · Page {template.page}")
        canvas.restoreState()

    doc = SimpleDocTemplate(
        output,
        pagesize=A4,
        rightMargin=42,
        leftMargin=42,
        topMargin=38,
        bottomMargin=38,
        title=f"{evidence.get('learner_name', 'Learner')} - Practice Evidence Report",
        author="AI Placement Mentor",
    )
    doc.build(story, onFirstPage=page_footer, onLaterPages=page_footer)
    return output.getvalue()
