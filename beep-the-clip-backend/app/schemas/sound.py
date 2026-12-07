import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator


class SoundUploadRequest(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    source: Literal["upload", "recording"]
    content_type: str = Field(min_length=1, max_length=100)
    size_bytes: int = Field(gt=0)

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        name = " ".join(value.split())
        if not name:
            raise ValueError("Name must not be empty.")
        return name


class SoundConfirmRequest(BaseModel):
    # Measured by the browser from the uploaded file.
    duration_seconds: float = Field(gt=0)


class SoundResponse(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    name: str
    source: str
    content_type: str
    size_bytes: int
    duration_seconds: float | None
    status: str
    created_at: datetime
    # Template items that use this sound. A sound in use cannot be deleted.
    usage_count: int = 0

    model_config = {"from_attributes": True}


class SoundUploadResponse(BaseModel):
    sound: SoundResponse
    upload_url: str


class SoundPlaybackResponse(BaseModel):
    url: str
    expires_in: int
