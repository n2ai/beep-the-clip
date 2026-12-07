import uuid

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.core.auth import get_current_user
from app.db.session import get_db
from app.models.user import User
from app.schemas.sound import (
    SoundConfirmRequest,
    SoundPlaybackResponse,
    SoundResponse,
    SoundUploadRequest,
    SoundUploadResponse,
)
from app.services import sound_service

router = APIRouter(tags=["sounds"])


def _to_response(sound, usage_count: int = 0) -> SoundResponse:
    response = SoundResponse.model_validate(sound)
    response.usage_count = usage_count
    return response


@router.get("/workspaces/{workspace_id}/sounds", response_model=list[SoundResponse])
def list_sounds(
    workspace_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return [_to_response(sound, count) for sound, count in sound_service.list_sounds(db, current_user, workspace_id)]


@router.post(
    "/workspaces/{workspace_id}/sounds/upload-url",
    response_model=SoundUploadResponse,
    status_code=status.HTTP_201_CREATED,
)
def request_sound_upload(
    workspace_id: uuid.UUID,
    body: SoundUploadRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ticket = sound_service.request_upload(
        db, current_user, workspace_id, body.name, body.source, body.content_type, body.size_bytes
    )
    return SoundUploadResponse(sound=_to_response(ticket.sound), upload_url=ticket.upload_url)


@router.patch("/sounds/{sound_id}/confirm", response_model=SoundResponse)
def confirm_sound_upload(
    sound_id: uuid.UUID,
    body: SoundConfirmRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return _to_response(sound_service.confirm_upload(db, current_user, sound_id, body.duration_seconds))


@router.get("/sounds/{sound_id}/playback-url", response_model=SoundPlaybackResponse)
def get_sound_playback_url(
    sound_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    url = sound_service.playback_url(db, current_user, sound_id)
    return SoundPlaybackResponse(url=url, expires_in=sound_service.PLAYBACK_URL_EXPIRY)


@router.delete("/sounds/{sound_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_sound(
    sound_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """409 while any edit uses the sound."""
    sound_service.delete_sound(db, current_user, sound_id)
