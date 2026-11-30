import uuid
from typing import Literal

from pydantic import BaseModel, Field


class JobStatusUpdate(BaseModel):
    status: Literal["running", "completed", "failed"]
    error_message: str | None = Field(default=None, max_length=2000)
    # Step Functions execution ARN, stored on the job for traceability.
    execution_arn: str | None = Field(default=None, max_length=512)


class JobStatusResponse(BaseModel):
    job_id: uuid.UUID
    job_status: str
    video_status: str
