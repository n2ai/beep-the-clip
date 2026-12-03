import uuid
from collections.abc import Sequence
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.models.analysis_job import AnalysisJob
from app.models.flagged_segment import FlaggedSegment
from app.schemas.job import SegmentIn
from app.services.errors import ConflictError, NotFoundError

# Status changes reported by the pipeline through POST .../status.
# Completion goes through record_results instead, so segments and status are saved together.
# Repeating the current status is a no-op, because Step Functions retries can send it twice.
ALLOWED_TRANSITIONS: dict[str, set[str]] = {
    "queued": {"running", "failed"},
    "running": {"failed"},
    "completed": set(),
    "failed": set(),
}

VIDEO_STATUS = {"running": "processing", "failed": "failed"}


def _lock_job(db: Session, job_id: uuid.UUID) -> AnalysisJob:
    # Lock the row so two concurrent updates for the same job cannot interleave.
    job = db.query(AnalysisJob).filter(AnalysisJob.id == job_id).with_for_update().first()
    if job is None:
        raise NotFoundError("Job not found.")
    return job


def update_job_status(
    db: Session,
    job_id: uuid.UUID,
    new_status: str,
    error_message: str | None = None,
    execution_arn: str | None = None,
) -> AnalysisJob:
    """Apply a status reported by the analysis pipeline (running or failed)."""
    job = _lock_job(db, job_id)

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
        job.error_message = error_message
        job.failure_reason = "pipeline_error"
    if execution_arn:
        job.step_function_arn = execution_arn
    job.video.status = VIDEO_STATUS[new_status]
    db.commit()
    db.refresh(job)
    return job


def record_results(
    db: Session,
    job_id: uuid.UUID,
    segments: Sequence[SegmentIn],
    execution_arn: str | None = None,
) -> AnalysisJob:
    """
    Save the job's flagged segments and complete it, in one transaction.
    The video becomes 'flagged' when there is at least one segment, otherwise 'ready'.

    Idempotent: results for a job that is already completed are ignored, so a retried
    or duplicated Lambda call cannot double the segments.
    """
    job = _lock_job(db, job_id)

    if job.status == "completed":
        db.rollback()
        return job
    if job.status != "running":
        db.rollback()
        raise ConflictError(f"Cannot record results for a job in status '{job.status}'.")

    # A job is completed at most once, but clear leftovers in case a previous attempt failed mid-way.
    db.query(FlaggedSegment).filter(FlaggedSegment.job_id == job.id).delete(synchronize_session=False)
    db.add_all(
        FlaggedSegment(
            video_id=job.video_id,
            job_id=job.id,
            start_time=segment.start_time,
            end_time=segment.end_time,
            source=segment.source,
            violation_type=segment.violation_type,
            confidence=segment.confidence,
            matched_text=segment.matched_text,
        )
        for segment in segments
    )

    job.status = "completed"
    job.completed_at = datetime.now(timezone.utc)
    if execution_arn:
        job.step_function_arn = execution_arn
    job.video.status = "flagged" if segments else "ready"
    db.commit()
    db.refresh(job)
    return job
