import uuid
from typing import Literal

from pydantic import BaseModel, Field, model_validator

# One job can produce many segments; this caps the request size the Lambda can send.
MAX_SEGMENTS_PER_JOB = 20_000


class JobStatusUpdate(BaseModel):
    # "completed" is not accepted here: a job completes only through POST .../results,
    # so its segments and its status are saved together.
    status: Literal["running", "failed"]
    error_message: str | None = Field(default=None, max_length=2000)
    # Step Functions execution ARN, stored on the job for traceability.
    execution_arn: str | None = Field(default=None, max_length=512)


class JobStatusResponse(BaseModel):
    job_id: uuid.UUID
    job_status: str
    video_status: str


class SegmentIn(BaseModel):
    """One span to censor, as found by the analysis Lambda."""

    start_time: float = Field(ge=0)
    end_time: float = Field(ge=0)
    matched_text: str = Field(max_length=500)
    violation_type: Literal["censored_word", "masked_by_transcribe"]
    confidence: float = Field(ge=0, le=100)
    source: Literal["transcribe"] = "transcribe"

    @model_validator(mode="after")
    def check_order(self) -> "SegmentIn":
        if self.end_time < self.start_time:
            raise ValueError("end_time must not be before start_time.")
        return self


class JobResultsIn(BaseModel):
    segments: list[SegmentIn] = Field(default_factory=list, max_length=MAX_SEGMENTS_PER_JOB)
    execution_arn: str | None = Field(default=None, max_length=512)


class JobResultsResponse(JobStatusResponse):
    segment_count: int
