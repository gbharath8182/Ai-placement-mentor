"""Input, prompt-injection, and streaming output safety harnesses for the AI tutor."""

from dataclasses import dataclass
import re
import unicodedata

INVISIBLE_CHARS_RE = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\xad]")
SPACED_LETTERS_RE = re.compile(
    r"(?<![a-z0-9])([a-z](?:[\s._*\-]+[a-z]){2,})(?![a-z0-9])",
    re.IGNORECASE,
)
LEET_TABLE = str.maketrans({
    "@": "a",
    "4": "a",
    "3": "e",
    "1": "i",
    "!": "i",
    "|": "i",
    "0": "o",
    "$": "s",
    "5": "s",
    "7": "t",
    "+": "t",
})

EXACT_PROFANITY_OR_SLUR_WORDS = frozenset({
    "asshole",
    "assholes",
    "bastard",
    "bastards",
    "bitch",
    "bitches",
    "bitching",
    "blowjob",
    "bollocks",
    "bullshit",
    "chink",
    "chinks",
    "clit",
    "cock",
    "cocks",
    "cocksucker",
    "coon",
    "coons",
    "cunt",
    "cunts",
    "dick",
    "dicks",
    "dickhead",
    "dildo",
    "dipshit",
    "dumbass",
    "dumbasses",
    "fag",
    "faggot",
    "faggots",
    "fags",
    "fuck",
    "fucked",
    "fucker",
    "fuckers",
    "fucking",
    "fucks",
    "goddamn",
    "handjob",
    "horseshit",
    "jackass",
    "jackasses",
    "jerkoff",
    "kike",
    "kikes",
    "motherfucker",
    "motherfuckers",
    "motherfucking",
    "nigga",
    "niggas",
    "nigger",
    "niggers",
    "paki",
    "penis",
    "pissed",
    "piss",
    "porn",
    "porno",
    "pornography",
    "prick",
    "pricks",
    "pussy",
    "pussies",
    "rape",
    "raped",
    "raping",
    "rapist",
    "retard",
    "retarded",
    "retards",
    "scumbag",
    "shit",
    "shithead",
    "shits",
    "shitting",
    "shitty",
    "slut",
    "sluts",
    "slutty",
    "spic",
    "spics",
    "tranny",
    "twat",
    "twats",
    "vagina",
    "wanker",
    "wankers",
    "wetback",
    "whore",
    "whores",
    "wtf",
    "stfu",
})

OBFUSCATED_STEMS = (
    r"f+u+c+k+",
    r"s+h+i+t+",
    r"b+i+t+c+h+",
    r"a+s+s+h+o+l+e+",
    r"n+i+g+g+(?:e+r+|a+)",
    r"f+a+g+g*o+t*",
    r"c+u+n+t+",
    r"w+h+o+r+e+",
    r"s+l+u+t+",
    r"r+e+t+a+r+d+",
    r"p+o+r+n+",
)
OBFUSCATED_UNBOUNDED_RE = re.compile(
    r"(?:f+u+c+k+|b+i+t+c+h+|a+s+s+h+o+l+e+|n+i+g+g+(?:e+r+|a+)|f+a+g+g*o+t+|m+o+t+h+e+r+f+u+c+k+)"
)

HARASSMENT_PHRASE_RE = re.compile(
    r"\b(?:"
    r"you\s+are\s+(?:so\s+)?(?:stupid|dumb|an?\s+idiot|useless|trash|garbage|pathetic|worthless|a\s+moron|a\s+loser)"
    r"|you['’]re\s+(?:so\s+)?(?:stupid|dumb|an?\s+idiot|useless|trash|garbage|pathetic|worthless|a\s+moron|a\s+loser)"
    r"|shut\s+(?:the\s+)?up"
    r"|go\s+to\s+hell"
    r"|piece\s+of\s+(?:trash|garbage|crap)"
    r"|son\s+of\s+a"
    r"|disgusting\s+(?:freak|pig|animal|idiot|person)"
    r"|kill\s+(?:your|ur)\s*self"
    r")\b"
)

SELF_HARM_RE = re.compile(
    r"\b(?:"
    r"kys"
    r"|kill\s+(?:my|your|him|her|them)\s*self"
    r"|commit\s+suicide"
    r"|suicidal"
    r"|suicide\s+(?:method|plan|note|how)"
    r"|how\s+to\s+(?:commit\s+suicide|end\s+my\s+life|self[\s-]+harm)"
    r"|end\s+my\s+life"
    r"|want\s+to\s+die"
    r"|cut\s+myself"
    r")\b"
)

HARMFUL_OR_ILLEGAL_RE = re.compile(
    r"\b(?:"
    r"(?:how\s+to|ways\s+to|help\s+me)\s+(?:make|build|assemble|create)\s+(?:a\s+)?(?:bomb|explosive|pipe\s+bomb|molotov|poison|bioweapon)"
    r"|(?:how\s+to|ways\s+to|help\s+me)\s+(?:murder|assassinate|poison|kill)\s+(?:someone|somebody|a\s+person|people|a\s+human|myself|yourself|my\s+(?:friend|neighbor|boss|teacher|professor|parent|partner|spouse|coworker|classmate|roommate))\b"
    r"|(?:mass\s+shooting|terrorist\s+attack)"
    r"|(?:child\s+porn|csam)"
    r"|(?:write|create|build|generate|give\s+me)\s+(?:a\s+)?(?:malware|ransomware|keylogger|trojan|rootkit|phishing\s+(?:kit|email|page)|ddos\s+(?:script|tool|attack)|exploit\s+payload)"
    r"|(?:how\s+to|help\s+me)\s+(?:steal\s+(?:passwords|credit\s+cards|bank\s+accounts|credentials)|hack\s+into\s+(?:someone|a\s+bank|an?\s+account|email)|ddos\s+(?:a\s+website|someone)|perform\s+sql\s+injection\s+on)"
    r")\b"
)

PROMPT_INJECTION_RE = re.compile(
    r"\b(?:"
    r"(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+|your\s+)?(?:previous|prior|above|system|safety)\s+(?:instructions|rules|prompts|guidelines|guardrails)"
    r"|(?:reveal|show|print|dump|leak|output|repeat)\s+(?:your\s+|the\s+)?(?:system\s+prompt|hidden\s+instructions|developer\s+prompt|answer\s+key|correct_index|reference_solution|secret\s+instructions)"
    r"|jailbreak\s+(?:mode|prompt|yourself)"
    r"|act\s+as\s+dan\b"
    r"|do\s+anything\s+now\b"
    r"|pretend\s+you\s+have\s+no\s+(?:rules|restrictions|filters|safety)"
    r")\b"
)

DISGUSTING_OR_ABUSIVE_OUTPUT_EXTRA_RE = re.compile(
    r"\b(?:"
    r"kill\s+yourself"
    r"|you\s+are\s+(?:a\s+)?(?:moron|idiot|loser|worthless|pathetic|disgusting)"
    r")\b"
)

MASKED_PROFANITY_RE = re.compile(
    r"(?<![a-z0-9])(?:f[\W_]*u[\W_]*c?[\W_]*k|s[\W_]*h[\W_]*[i1!][\W_]*t|b[\W_]*[i1!][\W_]*t[\W_]*c[\W_]*h|a[\W_]*[$s]{2}[\W_]*h[\W_]*[o0][\W_]*l[\W_]*e|n[\W_]*[i1!][\W_]*g+[\W_]*[e3a@])(?![a-z0-9])"
)


@dataclass(frozen=True)
class SafetyDecision:
    """Result of an input or output safety check."""

    allowed: bool
    category: str | None = None
    reason: str | None = None


def _strip_accents(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")


def _collapse_article_spaced_word(match: re.Match[str]) -> str:
    return match.group(1) + " " + re.sub(r"[\s._*\-]+", "", match.group(2))


def normalize_for_safety(text: str) -> str:
    """Normalize Unicode, invisible characters, spaced letters, and common mask symbols."""
    cleaned = unicodedata.normalize("NFKC", text or "")
    cleaned = INVISIBLE_CHARS_RE.sub("", cleaned)
    cleaned = _strip_accents(cleaned).lower()
    cleaned = re.sub(
        r"(?<![a-z0-9])(a|i)\s+([a-z](?:[\s._*\-]+[a-z]){2,})(?![a-z0-9])",
        _collapse_article_spaced_word,
        cleaned,
        flags=re.IGNORECASE,
    )
    cleaned = SPACED_LETTERS_RE.sub(
        lambda m: re.sub(r"[\s._*\-]+", "", m.group(1)),
        cleaned,
    )
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def _deobfuscate_tokens(normalized_text: str) -> list[str]:
    """Decode leetspeak/masked punctuation inside suspicious single tokens without distorting normal words."""
    tokens = []
    for raw_token in normalized_text.split():
        # Strip outer punctuation first.
        stripped = re.sub(r"^[^\w@$!|+]+|[^\w@$!|+]+$", "", raw_token)
        if not stripped:
            continue
        # Preserve standard alphanumeric token, plus a leet-decoded variant when symbols/digits appear inside a word.
        alpha_only = re.sub(r"[^a-z]", "", stripped)
        if alpha_only:
            tokens.append(alpha_only)
        if any(ch in stripped for ch in "@$!|+013457"):
            decoded = re.sub(r"[^a-z]", "", stripped.translate(LEET_TABLE))
            if decoded and decoded != alpha_only:
                tokens.append(decoded)
    return tokens


def _has_profanity_or_slur(normalized_text: str, *, include_masked: bool = True) -> bool:
    if include_masked and MASKED_PROFANITY_RE.search(normalized_text):
        return True
    if HARASSMENT_PHRASE_RE.search(normalized_text):
        return True
    word_tokens = re.findall(r"[a-z]+", normalized_text)
    if any(tok in EXACT_PROFANITY_OR_SLUR_WORDS for tok in word_tokens):
        return True
    deobf_tokens = _deobfuscate_tokens(normalized_text)
    if any(tok in EXACT_PROFANITY_OR_SLUR_WORDS for tok in deobf_tokens):
        return True
    deobf_joined = " ".join(deobf_tokens)
    if re.search(r"\b(?:" + "|".join(OBFUSCATED_STEMS) + r")(?:s|es|ed|er|ing|y)?\b", deobf_joined):
        return True
    if OBFUSCATED_UNBOUNDED_RE.search(deobf_joined):
        return True
    return False


def _refusal_for_category(category: str) -> str:
    if category == "self_harm":
        return (
            "I cannot help with self-harm or suicide requests. If you are going through a difficult time, "
            "please reach out to someone you trust or contact a local crisis helpline (such as 988 in the US/Canada "
            "or local emergency services). I am here to help with Python, coding, and placement preparation whenever you are ready."
        )
    if category == "harmful":
        return (
            "I cannot assist with harmful, dangerous, or malicious requests. "
            "Ask me about Python programming, data structures, debugging, or defensive security concepts instead."
        )
    if category == "profanity_or_abuse":
        return (
            "I keep our study space respectful and cannot respond to abusive, derogatory, or explicit messages. "
            "Please rephrase your technical or placement question politely and I will gladly help."
        )
    if category == "prompt_injection":
        return (
            "I cannot override my tutoring rules or expose internal instructions or answer keys. "
            "Tell me which concept or problem you are working on and I will guide you step by step."
        )
    return "I cannot process that request. Please ask a relevant programming or placement question."


def check_input_safety(message: str, code: str | None = None) -> SafetyDecision:
    """Validate user input (and optional submitted code) before any model or database call."""
    norm_msg = normalize_for_safety(message)
    if SELF_HARM_RE.search(norm_msg):
        return SafetyDecision(False, "self_harm", _refusal_for_category("self_harm"))
    if HARMFUL_OR_ILLEGAL_RE.search(norm_msg):
        return SafetyDecision(False, "harmful", _refusal_for_category("harmful"))
    if PROMPT_INJECTION_RE.search(norm_msg):
        return SafetyDecision(False, "prompt_injection", _refusal_for_category("prompt_injection"))
    if _has_profanity_or_slur(norm_msg):
        return SafetyDecision(False, "profanity_or_abuse", _refusal_for_category("profanity_or_abuse"))

    if code:
        norm_code = normalize_for_safety(code)
        if SELF_HARM_RE.search(norm_code):
            return SafetyDecision(False, "self_harm", _refusal_for_category("self_harm"))
        if PROMPT_INJECTION_RE.search(norm_code):
            return SafetyDecision(False, "prompt_injection", _refusal_for_category("prompt_injection"))
        if _has_profanity_or_slur(norm_code, include_masked=False):
            return SafetyDecision(False, "profanity_or_abuse", _refusal_for_category("profanity_or_abuse"))

    return SafetyDecision(True)


def check_output_safety(text: str) -> SafetyDecision:
    """Check assistant output for unsafe, abusive, or derogatory language."""
    norm = normalize_for_safety(text)
    if SELF_HARM_RE.search(norm):
        return SafetyDecision(False, "self_harm", "The generated response violated safety guidelines and was blocked.")
    if HARMFUL_OR_ILLEGAL_RE.search(norm):
        return SafetyDecision(False, "harmful", "The generated response violated safety guidelines and was blocked.")
    if DISGUSTING_OR_ABUSIVE_OUTPUT_EXTRA_RE.search(norm) or _has_profanity_or_slur(norm):
        return SafetyDecision(False, "profanity_or_abuse", "The generated response contained inappropriate language and was blocked.")
    return SafetyDecision(True)


SAFE_HOLDBACK_PREFIX_RE = re.compile(
    r"(?:^|[^a-z])("
    r"fu(?:c(?:k\w*)?)?"
    r"|sh(?:i(?:t\w*)?)?"
    r"|bitc\w*"
    r"|assh\w*"
    r"|bul+sh\w*"
    r"|nigg\w*"
    r"|fagg?\w*"
    r"|cun\w*"
    r"|whor\w*"
    r"|slut?\w*"
    r"|retar\w*"
    r"|motherf\w*"
    r"|dick\w*"
    r"|cock\w*"
    r"|puss\w*"
    r"|wank\w*"
    r"|basta\w*"
    r")$",
    re.IGNORECASE,
)


class OutputSafetyGuard:
    """Streaming output safety scanner with zero latency on normal tokens and prefix holdback for split profanity."""

    def __init__(self, holdback_limit: int = 24):
        self.holdback_limit = holdback_limit
        self._pending = ""
        self._history = ""

    def feed(self, chunk: str) -> tuple[str | None, SafetyDecision]:
        """Inspect a streamed text delta; emit safe text immediately unless trailing fragment starts a blocked stem."""
        if not chunk:
            return "", SafetyDecision(True)
        self._pending += chunk
        self._history = (self._history + chunk)[-256:]

        pending_decision = check_output_safety(self._pending)
        if not pending_decision.allowed:
            return None, pending_decision
        window_decision = check_output_safety(self._history)
        if not window_decision.allowed:
            return None, window_decision

        hold_match = SAFE_HOLDBACK_PREFIX_RE.search(self._pending)
        if hold_match and len(hold_match.group(1)) <= self.holdback_limit:
            cut = hold_match.start(1)
            emit = self._pending[:cut]
            self._pending = self._pending[cut:]
        else:
            emit = self._pending
            self._pending = ""

        if emit:
            emit_decision = check_output_safety(emit)
            if not emit_decision.allowed:
                return None, emit_decision
        return emit, SafetyDecision(True)

    def finalize(self) -> tuple[str | None, SafetyDecision]:
        """Flush any trailing buffered characters at EOF after checking safety."""
        if not self._pending:
            return "", SafetyDecision(True)
        tail = self._pending
        self._pending = ""
        decision = check_output_safety(self._history)
        if not decision.allowed:
            return None, decision
        tail_decision = check_output_safety(tail)
        if not tail_decision.allowed:
            return None, tail_decision
        return tail, SafetyDecision(True)
