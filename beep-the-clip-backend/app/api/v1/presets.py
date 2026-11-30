import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.auth import get_current_user
from app.db.session import get_db
from app.models.censor_preset import CensorPreset
from app.models.user import User
from app.models.workspace import Workspace
from app.schemas.preset import PresetCreate, PresetResponse, PresetUpdate

router = APIRouter(prefix="/workspaces/{workspace_id}/presets", tags=["presets"])

MAX_PRESETS_PER_WORKSPACE = 50
DUPLICATE_NAME = "A preset with this name already exists in this workspace."


def _get_owned_workspace(db: Session, workspace_id: uuid.UUID, user: User) -> Workspace:
    workspace = (
        db.query(Workspace)
        .filter(
            Workspace.id == workspace_id,
            Workspace.owner_id == user.id,
            Workspace.status != "archived",
        )
        .first()
    )
    if workspace is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found.")
    return workspace


def _get_preset(db: Session, workspace_id: uuid.UUID, preset_id: uuid.UUID) -> CensorPreset:
    preset = (
        db.query(CensorPreset)
        .filter(CensorPreset.id == preset_id, CensorPreset.workspace_id == workspace_id)
        .first()
    )
    if preset is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Preset not found.")
    return preset


@router.get("", response_model=list[PresetResponse])
def list_presets(
    workspace_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _get_owned_workspace(db, workspace_id, current_user)
    return (
        db.query(CensorPreset)
        .filter(CensorPreset.workspace_id == workspace_id)
        .order_by(CensorPreset.name)
        .all()
    )


@router.post("", response_model=PresetResponse, status_code=status.HTTP_201_CREATED)
def create_preset(
    workspace_id: uuid.UUID,
    body: PresetCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _get_owned_workspace(db, workspace_id, current_user)

    count = db.query(CensorPreset).filter(CensorPreset.workspace_id == workspace_id).count()
    if count >= MAX_PRESETS_PER_WORKSPACE:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"A workspace can have at most {MAX_PRESETS_PER_WORKSPACE} presets.",
        )

    preset = CensorPreset(workspace_id=workspace_id, name=body.name, words=body.words)
    db.add(preset)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=DUPLICATE_NAME)
    db.refresh(preset)
    return preset


@router.patch("/{preset_id}", response_model=PresetResponse)
def update_preset(
    workspace_id: uuid.UUID,
    preset_id: uuid.UUID,
    body: PresetUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _get_owned_workspace(db, workspace_id, current_user)
    preset = _get_preset(db, workspace_id, preset_id)

    if body.name is not None:
        preset.name = body.name
    if body.words is not None:
        preset.words = body.words
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=DUPLICATE_NAME)
    db.refresh(preset)
    return preset


@router.delete("/{preset_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_preset(
    workspace_id: uuid.UUID,
    preset_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    # Jobs keep their own word snapshot, so deleting a preset never changes past results.
    _get_owned_workspace(db, workspace_id, current_user)
    preset = _get_preset(db, workspace_id, preset_id)
    db.delete(preset)
    db.commit()
