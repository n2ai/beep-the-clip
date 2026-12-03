import uuid
from datetime import datetime

from pydantic import BaseModel, Field

from app.core.words import MAX_WORDS

# Allowed types and size limits are business rules: see app/services/video_service.py.


class UploadUrlRequest(BaseModel):
    workspace_id: uuid.UUID
    filename: str = Field(min_length=1, max_length=256)
    content_type: str
    file_size_bytes: int = Field(gt=0)


class UploadUrlResponse(BaseModel):
    video_id: uuid.UUID
    upload_url: str
    s3_key: str


class VideoConfirmRequest(BaseModel):
    # Presets of the same workspace whose words are censored in this video.
    preset_ids: list[uuid.UUID] = Field(default_factory=list, max_length=50)
    # One-off words for this video only; not saved as a preset.
    extra_words: list[str] = Field(default_factory=list, max_length=MAX_WORDS)


class SegmentResponse(BaseModel):
    id: uuid.UUID
    start_time: float
    end_time: float
    matched_text: str | None
    violation_type: str
    confidence: float
    source: str

    model_config = {"from_attributes": True}


class PlaybackUrlResponse(BaseModel):
    url: str
    expires_in: int


class VideoResponse(BaseModel):
    id: uuid.UUID
    workspace_id: uuid.UUID
    filename: str
    s3_key: str
    status: str
    duration_seconds: float | None
    file_size_bytes: int | None
    content_type: str
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}
