"""Strict, database-independent validation for CS fundamentals and HR behavioral banks."""

from copy import deepcopy
from functools import lru_cache
import json
from pathlib import Path
from typing import Annotated, Dict, List, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator


ROOT_CURRICULUM = Path(__file__).resolve().parents[1] / "curriculum"
DEFAULT_CS_PATH = ROOT_CURRICULUM / "cs-fundamentals.json"
DEFAULT_HR_PATH = ROOT_CURRICULUM / "hr-questions.json"

NonEmpty = Annotated[str, StringConstraints(min_length=1, pattern=r"\S")]
ItemId = Annotated[str, StringConstraints(min_length=1, max_length=64, pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")]
SubjectSlug = Literal["os", "dbms", "cn", "oop"]
OptionLetter = Literal["A", "B", "C", "D"]
Difficulty = Literal["easy", "medium", "hard"]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class CSSubject(StrictModel):
    slug: SubjectSlug
    title: NonEmpty
    summary: NonEmpty
    key_notes: List[NonEmpty] = Field(min_length=1, max_length=8)


class CSQuestion(StrictModel):
    id: ItemId
    subject: SubjectSlug
    topic: NonEmpty
    difficulty: Difficulty
    question: NonEmpty
    options: Dict[OptionLetter, NonEmpty]
    correct: OptionLetter
    explanation: NonEmpty

    @model_validator(mode="after")
    def validate_options(self):
        if set(self.options.keys()) != {"A", "B", "C", "D"}:
            raise ValueError(f"CS question {self.id} must define options A, B, C, and D")
        normalized = [value.strip().casefold() for value in self.options.values()]
        if len(set(normalized)) != 4:
            raise ValueError(f"CS question {self.id} has duplicate option values")
        return self


class CSFundamentalsBank(StrictModel):
    schema_version: Literal[1]
    subjects: List[CSSubject] = Field(min_length=4, max_length=8)
    questions: List[CSQuestion] = Field(min_length=1)

    @model_validator(mode="after")
    def validate_integrity(self):
        subject_slugs = set()
        for subject in self.subjects:
            if subject.slug in subject_slugs:
                raise ValueError(f"Duplicate CS subject slug: {subject.slug}")
            subject_slugs.add(subject.slug)

        seen_ids = set()
        for question in self.questions:
            if question.id in seen_ids:
                raise ValueError(f"Duplicate CS question id: {question.id}")
            seen_ids.add(question.id)
            if question.subject not in subject_slugs:
                raise ValueError(f"CS question {question.id} references unknown subject {question.subject}")
        return self


class STARPrompts(StrictModel):
    situation: NonEmpty
    task: NonEmpty
    action: NonEmpty
    result: NonEmpty


class HRQuestion(StrictModel):
    id: ItemId
    category: NonEmpty
    question: NonEmpty
    what_interviewers_look_for: List[NonEmpty] = Field(min_length=1, max_length=6)
    star_prompts: STARPrompts
    common_pitfalls: List[NonEmpty] = Field(min_length=1, max_length=6)


class HRQuestionBank(StrictModel):
    schema_version: Literal[1]
    categories: List[NonEmpty] = Field(min_length=1, max_length=12)
    questions: List[HRQuestion] = Field(min_length=1)

    @model_validator(mode="after")
    def validate_integrity(self):
        allowed = set(self.categories)
        seen_ids = set()
        for question in self.questions:
            if question.id in seen_ids:
                raise ValueError(f"Duplicate HR question id: {question.id}")
            seen_ids.add(question.id)
            if question.category not in allowed:
                raise ValueError(f"HR question {question.id} uses unknown category {question.category}")
        return self


def _reject_duplicate_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate JSON key: {key}")
        result[key] = value
    return result


@lru_cache(maxsize=1)
def _load_cached_cs_bank(path_str: str) -> dict:
    raw = json.loads(Path(path_str).read_text(encoding="utf-8"), object_pairs_hook=_reject_duplicate_keys)
    return CSFundamentalsBank.model_validate(raw).model_dump()


@lru_cache(maxsize=1)
def _load_cached_hr_bank(path_str: str) -> dict:
    raw = json.loads(Path(path_str).read_text(encoding="utf-8"), object_pairs_hook=_reject_duplicate_keys)
    return HRQuestionBank.model_validate(raw).model_dump()


def load_cs_bank(path: Path = DEFAULT_CS_PATH) -> dict:
    return deepcopy(_load_cached_cs_bank(str(Path(path).resolve())))


def load_cs_subjects(path: Path = DEFAULT_CS_PATH) -> list[dict]:
    return load_cs_bank(path)["subjects"]


def load_cs_questions(path: Path = DEFAULT_CS_PATH) -> list[dict]:
    return load_cs_bank(path)["questions"]


def load_hr_bank(path: Path = DEFAULT_HR_PATH) -> dict:
    return deepcopy(_load_cached_hr_bank(str(Path(path).resolve())))


def load_hr_questions(path: Path = DEFAULT_HR_PATH) -> list[dict]:
    return load_hr_bank(path)["questions"]


def public_cs_question(question: dict) -> dict:
    """Return a CS Fundamentals MCQ stripped of server answer key and explanation."""
    return {
        "id": question["id"],
        "subject": question["subject"],
        "topic": question["topic"],
        "difficulty": question["difficulty"],
        "question": question["question"],
        "options": deepcopy(question["options"]),
    }
