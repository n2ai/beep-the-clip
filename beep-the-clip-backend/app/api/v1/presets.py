import uuid

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.core.auth import get_current_user
from app.db.session import get_db
from app.models.user import User
from app.schemas.preset import PresetCreate, PresetResponse, PresetUpdate
from app.services import preset_service

router = APIRouter(prefix="/workspaces/{workspace_id}/presets", tags=["presets"])


@router.get("", response_model=list[PresetResponse])
def list_presets(
    workspace_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return preset_service.list_presets(db, current_user, workspace_id)


@router.post("", response_model=PresetResponse, status_code=status.HTTP_201_CREATED)
def create_preset(
    workspace_id: uuid.UUID,
    body: PresetCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return preset_service.create_preset(db, current_user, workspace_id, body.name, body.words)


@router.patch("/{preset_id}", response_model=PresetResponse)
def update_preset(
    workspace_id: uuid.UUID,
    preset_id: uuid.UUID,
    body: PresetUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return preset_service.update_preset(db, current_user, workspace_id, preset_id, body.name, body.words)


@router.delete("/{preset_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_preset(
    workspace_id: uuid.UUID,
    preset_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    preset_service.delete_preset(db, current_user, workspace_id, preset_id)
