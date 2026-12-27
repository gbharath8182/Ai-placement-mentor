import re
from html import escape
from io import BytesIO
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import quote, urlsplit, urlunsplit

import reportlab
from markdown_it import MarkdownIt
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4, LETTER
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import HRFlowable, Paragraph, SimpleDocTemplate, Spacer


UNICODE_REPLACEMENTS = str.maketrans({
    "\u2010": "-",  # hyphen
    "\u2011": "-",  # non-breaking hyphen (causes tofu box in Vera/Helvetica)
    "\u2012": "-",  # figure dash
    "\u2013": "-",  # en dash
    "\u2014": "-",  # em dash
    "\u2015": "-",  # horizontal bar
    "\u2212": "-",  # minus sign
    "\u2018": "'",
    "\u2019": "'",
    "\u2032": "'",
    "\u201c": '"',
    "\u201d": '"',
    "\u2033": '"',
    "\u2026": "...",
    "\u00a0": " ",
    "\u200b": "",
    "\u200c": "",
    "\u200d": "",
    "\ufeff": "",
})

_ASSUMED_MARKER_RE = re.compile(r"\s*[\(\[]\s*(?:assumed|placeholder|tbd|to be filled|if applicable|not supplied|not provided|estimated|unverified)\s*[\)\]]", re.IGNORECASE)
_PURE_PLACEHOLDER_LINE_RE = re.compile(
    r"^\s*(?:graduat(?:ed|ion)(?:\s+year)?|expected\s+graduation|cgpa|gpa|year)\s*[:\-]\s*(?:n/?a|tbd|none|unknown|\d{4}\s*[\(\[]assumed[\)\]])\s*$",
    re.IGNORECASE,
)
_KNOWN_UPPER_TOKENS = {"USA", "US", "UK", "UAE", "EU", "CA", "NY", "TX", "WA", "IL", "MA", "FL", "ON", "BC", "KA", "MH", "TN", "DL", "UP", "WB", "TS", "AP"}


def sanitize_resume_text(value: str) -> str:
    """Normalize Unicode dashes/quotes/spaces so built-in PDF fonts never emit missing-glyph boxes."""
    if not value:
        return ""
    cleaned = str(value).translate(UNICODE_REPLACEMENTS)
    cleaned = _ASSUMED_MARKER_RE.sub("", cleaned)
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
    return cleaned


def normalize_location(value: str) -> str:
    """Clean spaces around commas and capitalize lowercase city/state segments."""
    cleaned = sanitize_resume_text(value).strip()
    if not cleaned:
        return ""
    cleaned = re.sub(r"\s*,\s*", ", ", cleaned)
    cleaned = re.sub(r"\s{2,}", " ", cleaned)
    parts = []
    for seg in cleaned.split(","):
        token = seg.strip()
        if not token:
            continue
        words = []
        for word in token.split():
            upper = word.upper()
            if upper in _KNOWN_UPPER_TOKENS or (len(word) <= 3 and word.isupper()):
                words.append(upper)
            elif word.islower():
                words.append(word.capitalize())
            else:
                words.append(word)
        parts.append(" ".join(words))
    return ", ".join(parts)


def strip_assumed_markdown_lines(markdown: str) -> str:
    """Remove any hallucinated '(assumed)' lines/markers emitted by an LLM."""
    kept = []
    for line in str(markdown or "").splitlines():
        if re.search(r"[\(\[]\s*assumed\s*[\)\]]", line, re.IGNORECASE) and re.search(r"\bgraduat|\bexpected\b|\byear\b|\bcgpa\b|\bgpa\b", line, re.IGNORECASE):
            continue
        if _PURE_PLACEHOLDER_LINE_RE.match(line):
            continue
        cleaned = _ASSUMED_MARKER_RE.sub("", line)
        cleaned = re.sub(r"[ \t]+$", "", cleaned)
        kept.append(cleaned)
    return "\n".join(kept)


def normalize_web_url(value: str, domain: str = "") -> str:
    if not value:
        return ""
    if any(ord(character) < 32 for character in value) or "\\" in value:
        raise ValueError("Use a complete HTTP or HTTPS URL without control characters")
    parsed = urlsplit(value)
    if parsed.scheme.lower() not in {"https", "http"} or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("Use a complete HTTP or HTTPS URL")
    hostname = parsed.hostname.encode("idna").decode("ascii").lower()
    if domain and hostname not in {domain, "www." + domain}:
        raise ValueError(f"Use your actual {domain} profile or repository URL")
    port = parsed.port
    host = f"[{hostname}]" if ":" in hostname else hostname
    if port:
        host += f":{port}"
    return urlunsplit((parsed.scheme.lower(), host, quote(parsed.path, safe="/%:@-._~!$&'()*+,;="),
                      quote(parsed.query, safe="%=&/?@-._~!$'()*+,;:"), quote(parsed.fragment, safe="%/?@-._~!$&'()*+,;=:")))


class ResumeSpan(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    text: Annotated[str, Field(min_length=1, max_length=12000)]
    bold: bool = False
    href: Annotated[str, Field(max_length=1500)] = ""

    @field_validator("href")
    @classmethod
    def safe_href(cls, value):
        if value.startswith("mailto:"):
            if not re.fullmatch(r"mailto:[A-Za-z0-9.!#$%&'*+/=^_`{|}~-]+@[A-Za-z0-9.-]+", value):
                raise ValueError("Invalid email link")
            return value
        return normalize_web_url(value)


class ResumeBlock(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    kind: Literal["heading", "subheading", "paragraph", "bullet"]
    spans: Annotated[list[ResumeSpan], Field(min_length=1, max_length=150)]


class ResumeDocument(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    full_name: Annotated[str, Field(min_length=1, max_length=200)]
    target_role: Annotated[str, Field(max_length=200)] = ""
    contacts: Annotated[list[ResumeSpan], Field(max_length=8)] = Field(default_factory=list)
    blocks: Annotated[list[ResumeBlock], Field(min_length=1, max_length=200)]
    page_size: Literal["A4", "LETTER"] = "A4"

    @model_validator(mode="after")
    def bounded_size(self):
        if len(self.model_dump_json()) > 100000:
            raise ValueError("Resume document exceeds the export limit")
        return self


def inline_spans(tokens, allowed_links):
    spans = []
    bold = False
    href = ""
    for token in tokens:
        if token.type == "strong_open":
            bold = True
        elif token.type == "strong_close":
            bold = False
        elif token.type == "link_open":
            try:
                destination = normalize_web_url(token.attrGet("href") or "")
            except ValueError:
                destination = ""
            href = destination if destination in allowed_links else ""
        elif token.type == "link_close":
            href = ""
        elif token.type in {"text", "code_inline", "softbreak", "hardbreak"}:
            content = " " if token.type.endswith("break") else sanitize_resume_text(token.content)
            for part in re.split(r"(https?://[^\s<>]+)", content):
                if not part:
                    continue
                destination = href
                if not href and part.startswith(("http://", "https://")):
                    try:
                        candidate = normalize_web_url(part.rstrip(".,;"))
                        destination = candidate if candidate in allowed_links else ""
                    except ValueError:
                        pass
                spans.append(ResumeSpan(text=part, bold=bold, href=destination))
    return spans


def build_resume_document(markdown, facts):
    if not isinstance(markdown, str) or len(markdown) > 60000:
        raise ValueError("Resume content exceeds the supported size")
    clean_markdown = sanitize_resume_text(strip_assumed_markdown_lines(markdown))
    contacts = []
    for field in ("email", "phone", "location"):
        raw_val = getattr(facts, field)
        if raw_val:
            display_val = normalize_location(raw_val) if field == "location" else sanitize_resume_text(raw_val).strip()
            destination = "mailto:" + facts.email if field == "email" else ""
            if display_val:
                contacts.append(ResumeSpan(text=display_val, href=destination))
    for field, label in (("github_url", "GitHub"), ("linkedin_url", "LinkedIn"), ("portfolio_url", "Portfolio")):
        if getattr(facts, field):
            contacts.append(ResumeSpan(text=label, href=getattr(facts, field)))
    project_links = [(project.title, label, getattr(project, field)) for project in facts.projects
                     for field, label in (("github_url", "Source"), ("live_url", "Live demo")) if getattr(project, field)]
    allowed_links = {contact.href for contact in contacts if contact.href}
    allowed_links.update(destination for title, label, destination in project_links)
    tokens = MarkdownIt("commonmark", {"html": False}).parse(clean_markdown)
    has_sections = any(token.type == "heading_open" and token.tag == "h2" for token in tokens)
    started = not has_sections
    heading = ""
    list_depth = 0
    blocks = []
    for token in tokens:
        if token.type == "heading_open":
            heading = token.tag
            if token.tag == "h2":
                started = True
        elif token.type == "heading_close":
            heading = ""
        elif token.type == "list_item_open":
            list_depth += 1
        elif token.type == "list_item_close":
            list_depth -= 1
        elif token.type == "inline" and started and heading != "h1":
            spans = inline_spans(token.children or [], allowed_links)
            if spans:
                kind = "heading" if heading == "h2" else "subheading" if heading else "bullet" if list_depth else "paragraph"
                blocks.append(ResumeBlock(kind=kind, spans=spans))
    if not blocks:
        raise ValueError("The generated resume has no formatted body")
    present_links = {span.href for block in blocks for span in block.spans if span.href}
    missing_links = [(title, label, destination) for title, label, destination in project_links if destination not in present_links]
    if missing_links:
        blocks.append(ResumeBlock(kind="heading", spans=[ResumeSpan(text="Project links")]))
        for title, label, destination in missing_links:
            blocks.append(ResumeBlock(kind="paragraph", spans=[ResumeSpan(text=title + " / " + label, href=destination)]))
    return ResumeDocument(
        full_name=sanitize_resume_text(facts.full_name).strip(),
        target_role=sanitize_resume_text(facts.target_role).strip(),
        contacts=contacts,
        blocks=blocks,
    )


def paragraph_markup(spans):
    pieces = []
    for span in spans:
        content = escape(sanitize_resume_text(span.text)).replace("\n", "<br/>")
        if span.bold:
            content = "<b>" + content + "</b>"
        if span.href:
            content = '<link href="' + escape(span.href, quote=True) + '" color="#28475C">' + content + "</link>"
        pieces.append(content)
    return "".join(pieces)


def render_resume_pdf(document):
    font_directory = Path(reportlab.__file__).parent / "fonts"
    if "ResumeSans" not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont("ResumeSans", str(font_directory / "Vera.ttf")))
        pdfmetrics.registerFont(TTFont("ResumeSans-Bold", str(font_directory / "VeraBd.ttf")))
        pdfmetrics.registerFontFamily("ResumeSans", normal="ResumeSans", bold="ResumeSans-Bold", italic="ResumeSans", boldItalic="ResumeSans-Bold")
    output = BytesIO()
    styles = {
        "name": ParagraphStyle("name", fontName="ResumeSans-Bold", fontSize=22, leading=26, alignment=TA_CENTER, spaceAfter=4, textColor=colors.HexColor("#142632")),
        "role": ParagraphStyle("role", fontName="ResumeSans", fontSize=10.5, leading=14.5, alignment=TA_CENTER, spaceAfter=5, textColor=colors.HexColor("#28475C")),
        "contacts": ParagraphStyle("contacts", fontName="ResumeSans", fontSize=8.7, leading=13, alignment=TA_CENTER, spaceAfter=6, textColor=colors.HexColor("#455966")),
        "heading": ParagraphStyle("heading", fontName="ResumeSans-Bold", fontSize=9.8, leading=13.5, spaceBefore=13, spaceAfter=3, keepWithNext=True, textColor=colors.HexColor("#142632")),
        "subheading": ParagraphStyle("subheading", fontName="ResumeSans-Bold", fontSize=9.8, leading=14.5, spaceBefore=6, spaceAfter=3, keepWithNext=True, textColor=colors.HexColor("#1F3746")),
        "paragraph": ParagraphStyle("paragraph", fontName="ResumeSans", fontSize=9.5, leading=14, spaceAfter=4.5, splitLongWords=True, textColor=colors.HexColor("#1A2024")),
        "bullet": ParagraphStyle("bullet", fontName="ResumeSans", fontSize=9.5, leading=14, leftIndent=12, firstLineIndent=0, bulletIndent=1, spaceAfter=3.5, textColor=colors.HexColor("#1A2024")),
    }
    story = [Paragraph(escape(sanitize_resume_text(document.full_name)), styles["name"])]
    if document.target_role:
        story.append(Paragraph(escape(sanitize_resume_text(document.target_role)), styles["role"]))
    if document.contacts:
        story.append(Paragraph(" &nbsp; | &nbsp; ".join(paragraph_markup([contact]) for contact in document.contacts), styles["contacts"]))
    story.append(HRFlowable(width="100%", thickness=0.9, color=colors.HexColor("#28475C"), spaceAfter=6))
    for block in document.blocks:
        raw_heading = sanitize_resume_text("".join(span.text for span in block.spans)).upper()
        content = escape(raw_heading) if block.kind == "heading" else paragraph_markup(block.spans)
        story.append(Paragraph(content, styles[block.kind], bulletText="-" if block.kind == "bullet" else None))
        if block.kind == "heading":
            rule = HRFlowable(width="100%", thickness=.5, color=colors.HexColor("#CBD4DA"), spaceAfter=5)
            rule.keepWithNext = True
            story.append(rule)

    pagesize = LETTER if getattr(document, "page_size", "A4") == "LETTER" else A4

    def page_footer(canvas, template):
        canvas.saveState()
        canvas.setFont("ResumeSans", 7)
        canvas.setFillColor(colors.HexColor("#64717A"))
        canvas.drawRightString(pagesize[0] - 42, 23, str(template.page))
        canvas.restoreState()

    template = SimpleDocTemplate(output, pagesize=pagesize, rightMargin=42, leftMargin=42, topMargin=38, bottomMargin=38,
                                 title=document.full_name + " - Resume", author=document.full_name)
    template.build(story, onFirstPage=page_footer, onLaterPages=page_footer)
    return output.getvalue()
