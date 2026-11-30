import uuid
from datetime import datetime

from pydantic import BaseModel, Field, field_validator

from app.core.words import MAX_WORDS, normalize_words


def _clean_name(value: str) -> str:
    name = " ".join(value.split())
    if not name:
        raise ValueError("Name must not be empty.")
    return name


def _clean_words(value: list[str]) -> list[str]:
    words = normalize_words(value)
    if not words:
        raise ValueError("Add at least one word.")
    return words


class PresetCreate(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    words: list[str] = Field(min_length=1, max_length=MAX_WORDS)

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        return _clean_name(value)

    @field_validator("words")
    @classmethod
    def clean_words(cls, value: list[str]) -> list[str]:
        return _clean_words(value)


class PresetUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=60)
    words: list[str] | None = Field(default=None, min_length=1, max_length=MAX_WORDS)

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str | None) -> str | None:
        return None if value is None else _clean_name(value)

    @field_validator("words")
    @classmethod
    def clean_words(cls, value: list[str] | None) -> list[str] | None:
        return None if value is None else _clean_words(value)


class PresetResponse(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    name: str
    words: list[str]
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}
