"""
Internal endpoints, called by AWS (a Lambda inside the Step Functions workflow), not by browsers.

The caller is a machine, so these use a shared secret in the X-Internal-Token header
instead of a Cognito JWT. While INTERNAL_API_TOKEN is unset, every call returns 401.
"""

import hmac
import uuid

from fastapi import APIRouter, Depends, Header, HTTPException, status
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.session import get_db
from app.schemas.job import JobStatusResponse, JobStatusUpdate
from app.services import job_service

router = APIRouter(prefix="/internal", tags=["internal"])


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
    job = job_service.update_job_status(db, job_id, body.status, body.error_message, body.execution_arn)
    return JobStatusResponse(job_id=job.id, job_status=job.status, video_status=job.video.status)
