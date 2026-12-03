import uuid

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.core.auth import get_current_user
from app.db.session import get_db
from app.models.user import User
from app.schemas.video import (
    PlaybackUrlResponse,
    SegmentResponse,
    UploadUrlRequest,
    UploadUrlResponse,
    VideoConfirmRequest,
    VideoResponse,
)
from app.services import video_service

router = APIRouter(prefix="/videos", tags=["videos"])


@router.post("/upload-url", response_model=UploadUrlResponse, status_code=status.HTTP_201_CREATED)
def request_upload_url(
    body: UploadUrlRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ticket = video_service.request_upload(
        db, current_user, body.workspace_id, body.filename, body.content_type, body.file_size_bytes
    )
    return UploadUrlResponse(
        video_id=ticket.video.id, upload_url=ticket.upload_url, s3_key=ticket.video.s3_key
    )


@router.patch("/{video_id}/confirm", response_model=VideoResponse)
def confirm_upload(
    video_id: uuid.UUID,
    body: VideoConfirmRequest | None = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    body = body or VideoConfirmRequest()
    return video_service.confirm_upload(db, current_user, video_id, body.preset_ids, body.extra_words)


@router.get("/{video_id}/playback-url", response_model=PlaybackUrlResponse)
def get_playback_url(
    video_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    url = video_service.playback_url(db, current_user, video_id)
    return PlaybackUrlResponse(url=url, expires_in=video_service.PLAYBACK_URL_EXPIRY)


@router.get("/{video_id}/segments", response_model=list[SegmentResponse])
def list_segments(
    video_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return video_service.list_segments(db, current_user, video_id)


@router.get("/{video_id}", response_model=VideoResponse)
def get_video(
    video_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return video_service.get_video(db, current_user, video_id)
