import uuid
from datetime import datetime

from pydantic import BaseModel, Field

from app.core.words import MAX_WORDS

# Rekognition Video needs H.264 in MP4/MOV, and Transcribe does not accept MOV,
# so MP4 is the only format that works for both.
ALLOWED_CONTENT_TYPES = {"video/mp4"}

# Max file size: 2 GB
MAX_FILE_SIZE_BYTES = 2 * 1024 * 1024 * 1024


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
