import logging
import uuid

import boto3
from botocore.exceptions import ClientError
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.core.auth import get_current_user
from app.core.config import settings
from app.core.queue import send_analysis_message
from app.core.words import normalize_words
from app.db.session import get_db
from app.models.analysis_job import AnalysisJob
from app.models.censor_preset import CensorPreset
from app.models.user import User
from app.models.video import Video
from app.models.workspace import Workspace
from app.schemas.video import (
    ALLOWED_CONTENT_TYPES,
    MAX_FILE_SIZE_BYTES,
    PlaybackUrlResponse,
    UploadUrlRequest,
    UploadUrlResponse,
    VideoConfirmRequest,
    VideoResponse,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/videos", tags=["videos"])

# Presigned URL lifetimes — 15 minutes
PRESIGNED_URL_EXPIRY = 900
PLAYBACK_URL_EXPIRY = 900


def _s3_client():
    return boto3.client("s3", region_name=settings.AWS_REGION)


def _get_owned_video(db: Session, video_id: uuid.UUID, user: User) -> Video:
    video = (
        db.query(Video)
        .join(Workspace, Video.workspace_id == Workspace.id)
        .filter(Video.id == video_id, Workspace.owner_id == user.id)
        .first()
    )
    if video is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Video not found.")
    return video


def _resolve_censor_words(db: Session, workspace_id: uuid.UUID, body: VideoConfirmRequest) -> list[str]:
    """Union of the chosen presets' words and the one-off words, normalized."""
    words: list[str] = []
    preset_ids = list(dict.fromkeys(body.preset_ids))
    if preset_ids:
        presets = (
            db.query(CensorPreset)
            .filter(CensorPreset.workspace_id == workspace_id, CensorPreset.id.in_(preset_ids))
            .all()
        )
        if len(presets) != len(preset_ids):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="One or more presets were not found in this workspace.",
            )
        by_id = {preset.id: preset for preset in presets}
        for preset_id in preset_ids:
            words.extend(by_id[preset_id].words)
    words.extend(body.extra_words)
    try:
        return normalize_words(words)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc))


@router.post("/upload-url", response_model=UploadUrlResponse, status_code=status.HTTP_201_CREATED)
def request_upload_url(
    body: UploadUrlRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    # Validate content type
    if body.content_type not in ALLOWED_CONTENT_TYPES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Unsupported file type. Only MP4 videos are supported.",
        )

    # Validate file size
    if body.file_size_bytes > MAX_FILE_SIZE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="File exceeds the 2 GB limit.",
        )

    # Verify workspace ownership
    workspace = (
        db.query(Workspace)
        .filter(
            Workspace.id == body.workspace_id,
            Workspace.owner_id == current_user.id,
            Workspace.status != "archived",
        )
        .first()
    )
    if workspace is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found.")

    # Determine S3 key before creating the DB record
    video_id = uuid.uuid4()
    s3_key = f"videos/{body.workspace_id}/{video_id}/{body.filename}"

    # Create video record with status=pending
    video = Video(
        id=video_id,
        workspace_id=body.workspace_id,
        filename=body.filename,
        s3_key=s3_key,
        status="pending",
        file_size_bytes=body.file_size_bytes,
        content_type=body.content_type,
    )
    db.add(video)
    db.commit()
    db.refresh(video)

    # Generate presigned PUT URL — frontend uploads directly to S3
    try:
        s3 = _s3_client()
        upload_url = s3.generate_presigned_url(
            "put_object",
            Params={
                "Bucket": settings.S3_BUCKET_NAME,
                "Key": s3_key,
                "ContentType": body.content_type,
                "ContentLength": body.file_size_bytes,
            },
            ExpiresIn=PRESIGNED_URL_EXPIRY,
        )
    except ClientError as exc:
        # Roll back the video record if we can't generate the URL
        db.delete(video)
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Could not generate upload URL: {exc}",
        )

    return UploadUrlResponse(video_id=video_id, upload_url=upload_url, s3_key=s3_key)


@router.patch("/{video_id}/confirm", response_model=VideoResponse)
def confirm_upload(
    video_id: uuid.UUID,
    body: VideoConfirmRequest | None = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Called by the frontend after S3 returns 200 on the PUT.

    1. Resolve the censor words (chosen presets + one-off words) and snapshot them on the job.
    2. Verify the object exists in S3 with the declared size.
    3. Mark the video 'uploaded', activate the workspace, create a queued analysis job.
    4. Send the job to SQS.

    Safe to call again if step 4 failed: the video is 'uploaded' with a 'queued' job,
    so the same job (and its word snapshot) is re-sent instead of creating a second one.
    """
    video = _get_owned_video(db, video_id, current_user)

    queued_job = (
        db.query(AnalysisJob)
        .filter(AnalysisJob.video_id == video.id, AnalysisJob.status == "queued")
        .first()
    )
    is_retry = video.status == "uploaded" and queued_job is not None

    if video.status != "pending" and not is_retry:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Video is already in status '{video.status}'.",
        )

    if not is_retry:
        censor_words = _resolve_censor_words(db, video.workspace_id, body or VideoConfirmRequest())

        # Do not trust the client: check the file really reached S3.
        try:
            head = _s3_client().head_object(Bucket=settings.S3_BUCKET_NAME, Key=video.s3_key)
        except ClientError as exc:
            code = exc.response.get("Error", {}).get("Code", "")
            if code in ("404", "NoSuchKey", "NotFound"):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="File not found in storage. The upload may not have finished.",
                )
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Could not verify the upload in storage.",
            )

        if video.file_size_bytes is not None and head["ContentLength"] != video.file_size_bytes:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Uploaded file size does not match the declared size.",
            )

        video.status = "uploaded"
        queued_job = AnalysisJob(video_id=video.id, status="queued", censor_words=censor_words)
        db.add(queued_job)

        # Promote workspace from hidden → active on first upload
        workspace = db.query(Workspace).filter(Workspace.id == video.workspace_id).first()
        if workspace and workspace.status == "hidden":
            workspace.status = "active"

        db.commit()
        db.refresh(video)
        db.refresh(queued_job)

    # Send after commit so a consumer never sees a message without its job row.
    try:
        send_analysis_message(queued_job.id, video.id, video.s3_key, list(queued_job.censor_words))
    except ClientError:
        logger.exception("Failed to send analysis message for job %s", queued_job.id)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Upload saved, but it could not be queued for analysis. Try again.",
        )

    return video


@router.get("/{video_id}/playback-url", response_model=PlaybackUrlResponse)
def get_playback_url(
    video_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Short-lived presigned GET URL so the browser's <video> can stream the private object
    straight from S3 (including range requests for seeking). Ownership is checked first.
    """
    video = _get_owned_video(db, video_id, current_user)
    if video.status == "pending":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="The upload has not finished.")

    try:
        url = _s3_client().generate_presigned_url(
            "get_object",
            Params={"Bucket": settings.S3_BUCKET_NAME, "Key": video.s3_key},
            ExpiresIn=PLAYBACK_URL_EXPIRY,
        )
    except ClientError:
        logger.exception("Could not sign playback URL for video %s", video.id)
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="Could not create a playback URL.")

    return PlaybackUrlResponse(url=url, expires_in=PLAYBACK_URL_EXPIRY)


@router.get("/{video_id}", response_model=VideoResponse)
def get_video(
    video_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return _get_owned_video(db, video_id, current_user)
