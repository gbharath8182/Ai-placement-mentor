"""Strict, database-independent validation for the aptitude question bank."""

from copy import deepcopy
from functools import lru_cache
import json
from pathlib import Path
from typing import Annotated, Dict, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator


DEFAULT_APTITUDE_PATH = Path(__file__).resolve().parents[1] / "curriculum" / "aptitude-questions.json"
NonEmpty = Annotated[str, StringConstraints(min_length=1, pattern=r"\S")]
QuestionId = Annotated[str, StringConstraints(min_length=1, max_length=64, pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")]
OptionLetter = Literal["A", "B", "C", "D"]
Difficulty = Literal["easy", "medium", "hard"]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class AptitudeQuestion(StrictModel):
    id: QuestionId
    company: NonEmpty
    category: NonEmpty
    topic: NonEmpty
    difficulty: Difficulty
    question: NonEmpty
    options: Dict[OptionLetter, NonEmpty]
    correct: OptionLetter
    explanation: NonEmpty

    @model_validator(mode="after")
    def validate_options_and_answer(self):
        if set(self.options.keys()) != {"A", "B", "C", "D"}:
            raise ValueError("Aptitude questions must define options A, B, C, and D")
        normalized = [value.strip().casefold() for value in self.options.values()]
        if len(set(normalized)) != 4:
            raise ValueError(f"Aptitude question {self.id} has duplicate option values")
        if self.correct not in self.options:
            raise ValueError(f"Aptitude question {self.id} has invalid correct option")
        return self


class AptitudeBank(StrictModel):
    schema_version: Literal[1]
    questions: list[AptitudeQuestion] = Field(min_length=1)

    @model_validator(mode="after")
    def validate_unique_ids(self):
        seen = set()
        for question in self.questions:
            if question.id in seen:
                raise ValueError(f"Duplicate aptitude question id: {question.id}")
            seen.add(question.id)
        return self


def _reject_duplicate_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate JSON key: {key}")
        result[key] = value
    return result


@lru_cache(maxsize=1)
def _load_cached_bank(path_str: str) -> dict:
    raw = Path(path_str).read_text(encoding="utf-8")
    parsed = json.loads(raw, object_pairs_hook=_reject_duplicate_keys)
    return AptitudeBank.model_validate(parsed).model_dump()


def load_aptitude_questions(path: Path = DEFAULT_APTITUDE_PATH) -> list[dict]:
    """Return validated aptitude questions without exposing shared mutable state."""
    return deepcopy(_load_cached_bank(str(Path(path).resolve()))["questions"])


def public_aptitude_question(question: dict) -> dict:
    """Return safe question fields without answer key or explanation."""
    return {
        "id": question["id"],
        "company": question["company"],
        "category": question["category"],
        "topic": question["topic"],
        "difficulty": question["difficulty"],
        "question": question["question"],
        "options": dict(question["options"]),
    }
