import uuid
from typing import Literal

from pydantic import BaseModel, Field, model_validator

MAX_TEMPLATE_ITEMS = 2000

SoundType = Literal["beep", "clip", "mute"]


class TemplateItemIn(BaseModel):
    start_time: float = Field(ge=0)
    end_time: float = Field(ge=0)
    sound_type: SoundType
    # Required for "clip", ignored otherwise.
    audio_clip_id: uuid.UUID | None = None
    clip_offset: float = Field(default=0.0, ge=0)
    volume: float = Field(default=1.0, ge=0, le=2)
    beep_frequency_hz: int = Field(default=1000, ge=200, le=4000)
    segment_id: uuid.UUID | None = None

    @model_validator(mode="after")
    def check(self) -> "TemplateItemIn":
        if self.end_time <= self.start_time:
            raise ValueError("end_time must be after start_time.")
        if self.sound_type == "clip" and self.audio_clip_id is None:
            raise ValueError("A clip item needs audio_clip_id.")
        if self.sound_type != "clip":
            self.audio_clip_id = None
            self.clip_offset = 0.0
        return self


class TemplateUpdate(BaseModel):
    # The revision the editor loaded. A mismatch means someone saved in between (409).
    base_revision: int = Field(ge=0)
    items: list[TemplateItemIn] = Field(default_factory=list, max_length=MAX_TEMPLATE_ITEMS)


class TemplateItemResponse(BaseModel):
    # None for items of a default template that has not been saved yet.
    id: uuid.UUID | None = None
    start_time: float
    end_time: float
    sound_type: str
    audio_clip_id: uuid.UUID | None
    clip_offset: float
    volume: float
    beep_frequency_hz: int
    segment_id: uuid.UUID | None

    model_config = {"from_attributes": True}


class TemplateResponse(BaseModel):
    video_id: uuid.UUID
    revision: int
    # False: nothing saved yet; items are the default built from the latest analysis.
    persisted: bool
    items: list[TemplateItemResponse]
