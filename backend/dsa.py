"""Validated placement DSA problem bank loader and query helpers."""

from functools import lru_cache
import hashlib
import json
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

DEFAULT_DSA_PATH = Path(__file__).resolve().parents[1] / "curriculum" / "dsa-track.json"
Text = Annotated[str, StringConstraints(min_length=1, pattern=r"\S")]
Slug = Annotated[str, StringConstraints(min_length=1, max_length=128, pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")]
Difficulty = Literal["easy", "medium", "hard"]

DSA_PATTERNS = (
    "Arrays & Hashing",
    "Two Pointers",
    "Sliding Window",
    "Stack & Queue",
    "Binary Search",
    "Linked List",
    "Trees & BST",
    "Heaps & Intervals",
    "Graphs & Grids",
    "Dynamic Programming",
    "Greedy & Backtracking",
)


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class DSACase(StrictModel):
    input: str
    expected_output: str


class DSAProblem(StrictModel):
    id: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{24}$")]
    slug: Slug
    title: Text
    pattern: Text
    difficulty: Difficulty
    companies: list[Text] = Field(min_length=1, max_length=10)
    topic_slug: Slug
    description: Text
    constraints: list[Text] = Field(min_length=1)
    examples: list[Text] = Field(min_length=1)
    hints: list[Text] = Field(min_length=1)
    starter_code: Text
    starter_templates: dict[Literal["python", "javascript", "cpp", "c", "java"], Text]
    language: Literal["python"] = "python"
    test_cases: list[DSACase] = Field(min_length=3)
    reference_solution: Text
    track: Literal["dsa"] = "dsa"

    @model_validator(mode="after")
    def validate_identity_and_cases(self):
        expected_id = hashlib.sha256(f"dsa:{self.slug}".encode("utf-8")).hexdigest()[:24]
        if self.id != expected_id:
            raise ValueError(f"DSA id for {self.slug} must match SHA-256('dsa:' + slug)[:24]")
        if self.pattern not in DSA_PATTERNS:
            raise ValueError(f"Unsupported DSA pattern: {self.pattern}")
        if len({case.input for case in self.test_cases}) != len(self.test_cases):
            raise ValueError(f"DSA test inputs must be distinct for {self.slug}")
        return self


class DSACurriculum(StrictModel):
    schema_version: Literal[1]
    problems: list[DSAProblem] = Field(min_length=50)

    @model_validator(mode="after")
    def validate_uniqueness(self):
        if len({p.id for p in self.problems}) != len(self.problems):
            raise ValueError("DSA problem IDs must be unique")
        if len({p.slug for p in self.problems}) != len(self.problems):
            raise ValueError("DSA problem slugs must be unique")
        return self


@lru_cache(maxsize=2)
def _load_cached(resolved_path: str) -> tuple[dict, ...]:
    raw = json.loads(Path(resolved_path).read_text(encoding="utf-8"))
    validated = DSACurriculum.model_validate(raw)
    return tuple(problem.model_dump(mode="json") for problem in validated.problems)


def load_dsa_problems(path: Path | None = None) -> list[dict]:
    """Load validated DSA problems including private reference solutions."""
    source = str((DEFAULT_DSA_PATH if path is None else Path(path)).resolve())
    return [dict(item) for item in _load_cached(source)]


def public_dsa_problem(problem: dict, *, solved: bool = False) -> dict:
    """Return safe public projection without leaking reference_solution."""
    out = {
        key: problem[key]
        for key in (
            "id", "slug", "title", "pattern", "difficulty", "companies",
            "topic_slug", "description", "constraints", "examples", "hints",
            "starter_code", "starter_templates", "language", "test_cases", "track",
        )
    }
    out["solved"] = solved
    return out
