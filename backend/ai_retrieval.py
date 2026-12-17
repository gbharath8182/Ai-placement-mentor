"""Query preprocessing, intent classification, and pure-Python hybrid curriculum retrieval."""

from collections import Counter
from dataclasses import dataclass
from functools import lru_cache
import json
import math
from pathlib import Path
import re
import unicodedata

from backend.curriculum import load_curriculum, load_practice

SYNONYMS_PATH = Path(__file__).resolve().parents[1] / "curriculum" / "concept-synonyms.json"

TOKEN_RE = re.compile(r"[a-z0-9_]+")
INVISIBLE_RE = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\xad]")

STOPWORDS = frozenset({
    "a", "an", "and", "are", "as", "at", "be", "but", "by", "can", "could",
    "do", "does", "explain", "for", "from", "give", "help", "how", "i", "in",
    "into", "is", "it", "me", "my", "of", "on", "or", "please", "should",
    "tell", "that", "the", "their", "this", "to", "understand", "use", "using",
    "what", "when", "where", "which", "why", "with", "would", "you", "your",
})

ABBREVIATION_EXPANSIONS = {
    "oop": "object oriented programming class inheritance encapsulation polymorphism",
    "oops": "object oriented programming class inheritance encapsulation polymorphism",
    "dp": "dynamic programming memoization tabulation subproblem",
    "dsa": "data structures algorithms array linked list tree graph",
    "tc": "time complexity big o runtime",
    "sc": "space complexity memory auxiliary",
    "bfs": "breadth first search queue level order shortest path",
    "dfs": "depth first search stack recursion backtracking",
    "bst": "binary search tree inorder sorted lookup",
    "dbms": "database management system normalization acid sql",
    "sql": "structured query language join index query table",
    "os": "operating system process thread scheduling deadlock",
    "cn": "computer networks tcp udp http osi protocol",
    "gil": "global interpreter lock multithreading concurrency python",
    "gc": "garbage collection reference counting memory management",
    "lru": "least recently used cache eviction",
    "api": "application programming interface endpoint request response",
    "rest": "representational state transfer http endpoint",
    "jwt": "json web token authentication bearer token",
    "regex": "regular expression pattern matching",
    "async": "asynchronous coroutine event loop await asyncio",
    "py": "python",
    "diff": "difference compare versus",
    "btwn": "between difference compare",
    "fn": "function def return parameter",
    "func": "function def return parameter",
}

INTENT_PATTERNS = (
    ("debugging", re.compile(r"\b(bug|error|traceback|exception|fail(?:ing|ed)?|fix|wrong\s+output|debug|why\s+does(?:n't|\s+not)|broken|syntaxerror|typeerror|indexerror|keyerror|valueerror)\b")),
    ("interview_prep", re.compile(r"\b(interview|viva|placement|follow[\s-]?up|dry\s+run|complexity|edge\s+case|trade[\s-]?off|fresher|round)\b")),
    ("comparison", re.compile(r"\b(difference\s+between|diff\b|btwn\b|compare|comparison|versus|vs\.?|better\s+than|when\s+to\s+use|distinguish)\b")),
    ("quiz_practice", re.compile(r"\b(quiz|test\s+me|practice|mcq|question\s+on|challenge\s+me|drill)\b")),
    ("study_plan", re.compile(r"\b(roadmap|study\s+plan|prerequisite|where\s+to\s+start|learn\s+next|weak\s+area|revise)\b")),
)

INTENT_GUIDANCE = {
    "debugging": (
        "Response structure for debugging: pinpoint the exact bug or edge case first, explain why it happens concisely, "
        "show a minimal corrected snippet or targeted hint, and mention one edge case test to verify."
    ),
    "interview_prep": (
        "Response structure for interview preparation: give a crisp placement-ready explanation, state time and space complexity "
        "when algorithmic, highlight 1-2 common interviewer follow-ups or edge cases, and keep examples concise."
    ),
    "comparison": (
        "Response structure for comparison: contrast key differences cleanly across behavior, performance/complexity, "
        "and practical 'when to choose which' scenarios."
    ),
    "quiz_practice": (
        "Response structure for quiz/practice: ask ONE clear diagnostic or placement-style question matched to the learner's level "
        "and wait for their response before revealing the solution."
    ),
    "study_plan": (
        "Response structure for study planning: connect prerequisite topics logically, recommend what to solidify first based on mastery data, "
        "and suggest a concrete next exercise."
    ),
    "conceptual": (
        "Response structure for conceptual explanation: lead with core intuition, connect to lesson terminology, "
        "provide one short runnable example, and check understanding."
    ),
}


@dataclass(frozen=True)
class PreprocessedQuery:
    """Normalized, expanded, and intent-tagged learner query."""

    raw: str
    cleaned: str
    expanded: str
    tokens: tuple[str, ...]
    trigrams: dict[str, int]
    intent: str
    guidance: str


@dataclass(frozen=True)
class KnowledgeChunk:
    """Retrievable curriculum or practice snippet excluding answer keys."""

    chunk_id: str
    topic_slug: str
    topic_title: str
    subtopic_title: str | None
    kind: str
    text: str
    tokens: tuple[str, ...]
    token_counts: dict[str, int]
    trigrams: dict[str, int]


@dataclass(frozen=True)
class RetrievedChunk:
    """Ranked chunk returned from hybrid search."""

    chunk: KnowledgeChunk
    score: float


def tokenize_for_search(text: str, *, keep_stopwords: bool = False) -> list[str]:
    """Tokenize text while keeping snake_case/dunder identifiers and splitting sub-words."""
    cleaned = unicodedata.normalize("NFKC", text or "").lower()
    raw_tokens = TOKEN_RE.findall(cleaned)
    tokens: list[str] = []
    for tok in raw_tokens:
        if len(tok) < 2 and not tok.isdigit():
            continue
        if not keep_stopwords and tok in STOPWORDS:
            continue
        tokens.append(tok)
        if "_" in tok:
            for part in tok.split("_"):
                if len(part) >= 2 and (keep_stopwords or part not in STOPWORDS):
                    tokens.append(part)
    return tokens


def char_trigrams(text: str) -> dict[str, int]:
    """Build character 3-gram frequency map over normalized alphanumeric tokens."""
    compact = re.sub(r"[^a-z0-9_]+", " ", (text or "").lower()).strip()
    if len(compact) < 3:
        return {compact: 1} if compact else {}
    padded = f" {compact} "
    counts: Counter[str] = Counter()
    for i in range(len(padded) - 2):
        gram = padded[i : i + 3]
        if gram.strip():
            counts[gram] += 1
    return dict(counts)


def _cosine_similarity(a: dict[str, int], b: dict[str, int]) -> float:
    if not a or not b:
        return 0.0
    if len(a) > len(b):
        a, b = b, a
    dot = sum(val * b.get(key, 0) for key, val in a.items())
    if dot <= 0:
        return 0.0
    norm_a = math.sqrt(sum(val * val for val in a.values()))
    norm_b = math.sqrt(sum(val * val for val in b.values()))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    return dot / (norm_a * norm_b)


def classify_intent(cleaned_query: str, *, has_code: bool = False) -> str:
    """Classify learner intent for tailored response formatting."""
    lower = cleaned_query.lower()
    for intent, pattern in INTENT_PATTERNS:
        if pattern.search(lower):
            return intent
    if has_code:
        return "debugging"
    return "conceptual"


@lru_cache(maxsize=1)
def load_concept_synonyms() -> dict[str, str]:
    """Load pure-Python conceptual synonym bridges for zero-dependency semantic retrieval."""
    try:
        raw = json.loads(SYNONYMS_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    concepts = raw.get("concepts") if isinstance(raw, dict) else {}
    if not isinstance(concepts, dict):
        return {}
    return {
        str(k).strip().casefold(): str(v).strip()
        for k, v in concepts.items()
        if isinstance(k, str) and isinstance(v, str) and k.strip() and v.strip()
    }


def preprocess_query(message: str, *, topic_title: str | None = None, has_code: bool = False) -> PreprocessedQuery:
    """Clean, normalize, expand CS abbreviations & concept bridges, and classify learner intent."""
    cleaned = unicodedata.normalize("NFKC", message or "")
    cleaned = INVISIBLE_RE.sub("", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()

    base_tokens = tokenize_for_search(cleaned)
    expanded_parts = [cleaned]
    seen_expansions: set[str] = set()
    for tok in base_tokens:
        expansion = ABBREVIATION_EXPANSIONS.get(tok)
        if expansion and tok not in seen_expansions:
            seen_expansions.add(tok)
            expanded_parts.append(expansion)
    normalized_lower = cleaned.casefold()
    for phrase, bridge in load_concept_synonyms().items():
        if phrase in normalized_lower and phrase not in seen_expansions:
            seen_expansions.add(phrase)
            expanded_parts.append(bridge)
    if topic_title and len(base_tokens) <= 4:
        expanded_parts.append(topic_title)

    expanded = " ".join(expanded_parts)
    query_tokens = tuple(dict.fromkeys(tokenize_for_search(expanded)))
    trigrams = char_trigrams(cleaned)
    intent = classify_intent(cleaned, has_code=has_code)
    if intent == "conceptual":
        intent = classify_intent(expanded, has_code=has_code)
    guidance = INTENT_GUIDANCE.get(intent, INTENT_GUIDANCE["conceptual"])
    return PreprocessedQuery(
        raw=message,
        cleaned=cleaned,
        expanded=expanded,
        tokens=query_tokens,
        trigrams=trigrams,
        intent=intent,
        guidance=guidance,
    )


def _safe_subtopic_text(topic: dict, subtopic: dict) -> str:
    parts = [f"{topic.get('title', '')} - {subtopic.get('title', '')}"]
    for block in subtopic.get("content_blocks", []):
        btype = block.get("type")
        if btype == "knowledge_check":
            # Never index answer keys (`correct_index`) or hidden quiz explanations.
            question = str(block.get("question", "")).strip()
            if question:
                parts.append(question)
        elif btype == "list":
            items = "; ".join(str(item) for item in block.get("items", []))
            if items:
                parts.append(items)
        else:
            val = str(block.get("value", "")).strip()
            if val:
                parts.append(val)
    return "\n".join(parts)[:1800]


def _make_chunk(
    chunk_id: str,
    topic_slug: str,
    topic_title: str,
    subtopic_title: str | None,
    kind: str,
    text: str,
) -> KnowledgeChunk:
    toks = tokenize_for_search(text)
    counts = dict(Counter(toks))
    return KnowledgeChunk(
        chunk_id=chunk_id,
        topic_slug=topic_slug,
        topic_title=topic_title,
        subtopic_title=subtopic_title,
        kind=kind,
        text=text,
        tokens=tuple(toks),
        token_counts=counts,
        trigrams=char_trigrams(text),
    )


class HybridCurriculumIndex:
    """In-process BM25 + character n-gram hybrid retriever over safe curriculum chunks."""

    def __init__(self, chunks: list[KnowledgeChunk]):
        self.chunks = chunks
        self.doc_count = len(chunks)
        self.avg_dl = (sum(len(c.tokens) for c in chunks) / self.doc_count) if self.doc_count else 1.0
        df: Counter[str] = Counter()
        for chunk in chunks:
            for tok in chunk.token_counts:
                df[tok] += 1
        self.idf = {
            tok: math.log(1.0 + (self.doc_count - freq + 0.5) / (freq + 0.5))
            for tok, freq in df.items()
        }

    def search(
        self,
        query: PreprocessedQuery,
        *,
        current_topic_slug: str,
        selected_subtopic_title: str | None = None,
        prerequisites: tuple[str, ...] = (),
        top_k: int = 3,
        min_score: float = 0.65,
    ) -> list[RetrievedChunk]:
        """Rank relevant chunks while keeping unselected current-topic subtopics isolated."""
        if not self.chunks or not query.tokens:
            return []

        k1 = 1.5
        b = 0.75
        prereq_set = set(prerequisites)
        scored: list[RetrievedChunk] = []

        for chunk in self.chunks:
            # Preserve strict selected-subtopic boundary for current lesson!
            if (
                selected_subtopic_title
                and chunk.topic_slug == current_topic_slug
                and chunk.subtopic_title != selected_subtopic_title
            ):
                continue
            # Also avoid redundant retrieval of the exact currently injected subtopic.
            if (
                selected_subtopic_title
                and chunk.topic_slug == current_topic_slug
                and chunk.subtopic_title == selected_subtopic_title
                and chunk.kind == "subtopic"
            ):
                continue

            dl = max(len(chunk.tokens), 1)
            bm25 = 0.0
            for tok in query.tokens:
                tf = chunk.token_counts.get(tok, 0)
                if tf == 0:
                    continue
                idf = self.idf.get(tok, 0.5)
                denom = tf + k1 * (1.0 - b + b * (dl / self.avg_dl))
                bm25 += idf * ((tf * (k1 + 1.0)) / denom)

            trigram_sim = _cosine_similarity(query.trigrams, chunk.trigrams)
            base_score = bm25 + (2.5 * trigram_sim)
            if base_score <= 0.15:
                continue

            if chunk.topic_slug == current_topic_slug:
                base_score += 0.35
            elif chunk.topic_slug in prereq_set:
                base_score += 0.30

            if base_score >= min_score:
                scored.append(RetrievedChunk(chunk=chunk, score=round(base_score, 4)))

        scored.sort(key=lambda item: item.score, reverse=True)
        return scored[:top_k]


def build_chunks_from_data(topics: list[dict], practice_items: list[dict]) -> list[KnowledgeChunk]:
    """Convert raw topics and practice descriptions into safe KnowledgeChunks."""
    chunks: list[KnowledgeChunk] = []
    for topic in topics:
        slug = str(topic.get("slug", "")).strip()
        title = str(topic.get("title", "")).strip()
        if not slug or not title:
            continue
        objectives = [str(obj).strip() for obj in topic.get("objectives", []) if str(obj).strip()]
        if objectives:
            overview = f"{title} Objectives: " + "; ".join(objectives)
            chunks.append(_make_chunk(f"{slug}::overview", slug, title, None, "overview", overview))
        subtopics = topic.get("subtopics") or []
        if subtopics:
            for idx, sub in enumerate(subtopics):
                sub_title = str(sub.get("title", "")).strip() or None
                text = _safe_subtopic_text(topic, sub)
                if text:
                    chunks.append(_make_chunk(f"{slug}::sub::{idx}", slug, title, sub_title, "subtopic", text))
        else:
            blocks = topic.get("content_blocks") or []
            text = _safe_subtopic_text(topic, {"title": title, "content_blocks": blocks})
            if text:
                chunks.append(_make_chunk(f"{slug}::lesson", slug, title, None, "lesson", text))

    for prob in practice_items:
        pid = str(prob.get("id", "")).strip()
        slug = str(prob.get("topic_slug", "")).strip()
        title = str(prob.get("title", "")).strip()
        desc = str(prob.get("description", "")).strip()
        if not pid or not title:
            continue
        text = f"Practice Problem ({slug}): {title}\n{desc}"[:1200]
        chunks.append(_make_chunk(f"practice::{pid}", slug, title, None, "practice", text))
    return chunks


@lru_cache(maxsize=1)
def get_curriculum_index() -> HybridCurriculumIndex:
    """Build and cache the in-process hybrid RAG index from curriculum and practice banks."""
    try:
        topics = list(load_curriculum().get("topics", []))
    except Exception:
        topics = []
    try:
        practice = list(load_practice())
    except Exception:
        practice = []
    return HybridCurriculumIndex(build_chunks_from_data(topics, practice))


def retrieve_relevant_context(
    message: str,
    *,
    current_topic_slug: str,
    topic_title: str | None = None,
    selected_subtopic_title: str | None = None,
    prerequisites: tuple[str, ...] = (),
    has_code: bool = False,
    top_k: int = 3,
) -> tuple[PreprocessedQuery, list[RetrievedChunk]]:
    """Preprocess query and retrieve top-k safe curriculum/practice snippets."""
    pq = preprocess_query(message, topic_title=topic_title, has_code=has_code)
    index = get_curriculum_index()
    hits = index.search(
        pq,
        current_topic_slug=current_topic_slug,
        selected_subtopic_title=selected_subtopic_title,
        prerequisites=prerequisites,
        top_k=top_k,
    )
    return pq, hits
