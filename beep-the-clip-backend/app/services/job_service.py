import uuid
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.models.analysis_job import AnalysisJob
from app.services.errors import ConflictError, NotFoundError

# Allowed job transitions. Repeating the current status is accepted as a no-op,
# because Step Functions retries can send the same update twice.
ALLOWED_TRANSITIONS: dict[str, set[str]] = {
    "queued": {"running", "failed"},
    "running": {"completed", "failed"},
    "completed": set(),
    "failed": set(),
}

# Video status that goes with each job status.
# There is no detection yet, so "completed" always means "ready".
# Phase 2d decides between "ready" and "flagged" from the segments found.
VIDEO_STATUS = {"running": "processing", "completed": "ready", "failed": "failed"}


def update_job_status(
    db: Session,
    job_id: uuid.UUID,
    new_status: str,
    error_message: str | None = None,
    execution_arn: str | None = None,
) -> AnalysisJob:
    """Apply a status reported by the analysis pipeline. Called through the internal endpoint."""
    # Lock the row so two concurrent updates for the same job cannot interleave.
    job = db.query(AnalysisJob).filter(AnalysisJob.id == job_id).with_for_update().first()
    if job is None:
        raise NotFoundError("Job not found.")

    if new_status == job.status:
        db.rollback()  # release the row lock
        return job

    if new_status not in ALLOWED_TRANSITIONS.get(job.status, set()):
        db.rollback()
        raise ConflictError(f"Cannot change job from '{job.status}' to '{new_status}'.")

    now = datetime.now(timezone.utc)
    job.status = new_status
    if new_status == "running":
        job.started_at = now
    else:
        job.completed_at = now
    if new_status == "failed":
        job.error_message = error_message
        job.failure_reason = "pipeline_error"
    if execution_arn:
        job.step_function_arn = execution_arn
    job.video.status = VIDEO_STATUS[new_status]
    db.commit()
    db.refresh(job)
    return job
