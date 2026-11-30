"""
Internal endpoints, called by AWS (a Lambda inside the Step Functions workflow), not by browsers.

The caller is a machine, so these use a shared secret in the X-Internal-Token header
instead of a Cognito JWT. While INTERNAL_API_TOKEN is unset, every call returns 401.
"""

import hmac
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Header, HTTPException, status
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.session import get_db
from app.models.analysis_job import AnalysisJob
from app.schemas.job import JobStatusResponse, JobStatusUpdate

router = APIRouter(prefix="/internal", tags=["internal"])

# Allowed job transitions. Repeating the current status is accepted as a no-op,
# because Step Functions retries can send the same update twice.
ALLOWED_TRANSITIONS: dict[str, set[str]] = {
    "queued": {"running", "failed"},
    "running": {"completed", "failed"},
    "completed": set(),
    "failed": set(),
}

# Video status that goes with each job status.
# Phase 2c has no analysis yet, so "completed" always means "ready".
# Phase 2d decides between "ready" and "flagged" from the segments found.
VIDEO_STATUS = {"running": "processing", "completed": "ready", "failed": "failed"}


def require_internal_token(x_internal_token: str | None = Header(default=None)) -> None:
    expected = settings.INTERNAL_API_TOKEN
    if (
        not expected
        or not x_internal_token
        or not hmac.compare_digest(x_internal_token.encode(), expected.encode())
    ):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid internal token.")


@router.post(
    "/jobs/{job_id}/status",
    response_model=JobStatusResponse,
    dependencies=[Depends(require_internal_token)],
)
def update_job_status(
    job_id: uuid.UUID,
    body: JobStatusUpdate,
    db: Session = Depends(get_db),
):
    # Lock the row so two concurrent updates for the same job cannot interleave.
    job = db.query(AnalysisJob).filter(AnalysisJob.id == job_id).with_for_update().first()
    if job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Job not found.")

    video = job.video

    if body.status != job.status:
        if body.status not in ALLOWED_TRANSITIONS.get(job.status, set()):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Cannot change job from '{job.status}' to '{body.status}'.",
            )

        now = datetime.now(timezone.utc)
        job.status = body.status
        if body.status == "running":
            job.started_at = now
        else:
            job.completed_at = now
        if body.status == "failed":
            job.error_message = body.error_message
            job.failure_reason = "pipeline_error"
        if body.execution_arn:
            job.step_function_arn = body.execution_arn
        video.status = VIDEO_STATUS[body.status]
        db.commit()

    return JobStatusResponse(job_id=job.id, job_status=job.status, video_status=video.status)
