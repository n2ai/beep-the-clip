import uuid

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.words import normalize_words
from app.models.censor_preset import CensorPreset
from app.models.user import User
from app.services import workspace_service
from app.services.errors import ConflictError, InvalidInputError, LimitExceededError, NotFoundError

MAX_PRESETS_PER_WORKSPACE = 50
DUPLICATE_NAME = "A preset with this name already exists in this workspace."


def _get_preset(db: Session, workspace_id: uuid.UUID, preset_id: uuid.UUID) -> CensorPreset:
    preset = (
        db.query(CensorPreset)
        .filter(CensorPreset.id == preset_id, CensorPreset.workspace_id == workspace_id)
        .first()
    )
    if preset is None:
        raise NotFoundError("Preset not found.")
    return preset


def _commit_or_duplicate(db: Session) -> None:
    """Commit; the unique (workspace_id, name) constraint turns a duplicate name into a conflict."""
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise ConflictError(DUPLICATE_NAME)


def list_presets(db: Session, user: User, workspace_id: uuid.UUID) -> list[CensorPreset]:
    workspace_service.get_workspace(db, user, workspace_id, include_archived=False)
    return (
        db.query(CensorPreset)
        .filter(CensorPreset.workspace_id == workspace_id)
        .order_by(CensorPreset.name)
        .all()
    )


def create_preset(
    db: Session, user: User, workspace_id: uuid.UUID, name: str, words: list[str]
) -> CensorPreset:
    """`name` and `words` arrive already cleaned by the Pydantic schema."""
    workspace_service.get_workspace(db, user, workspace_id, include_archived=False)

    count = db.query(CensorPreset).filter(CensorPreset.workspace_id == workspace_id).count()
    if count >= MAX_PRESETS_PER_WORKSPACE:
        raise LimitExceededError(f"A workspace can have at most {MAX_PRESETS_PER_WORKSPACE} presets.")

    preset = CensorPreset(workspace_id=workspace_id, name=name, words=words)
    db.add(preset)
    _commit_or_duplicate(db)
    db.refresh(preset)
    return preset


def update_preset(
    db: Session,
    user: User,
    workspace_id: uuid.UUID,
    preset_id: uuid.UUID,
    name: str | None,
    words: list[str] | None,
) -> CensorPreset:
    workspace_service.get_workspace(db, user, workspace_id, include_archived=False)
    preset = _get_preset(db, workspace_id, preset_id)
    if name is not None:
        preset.name = name
    if words is not None:
        preset.words = words
    _commit_or_duplicate(db)
    db.refresh(preset)
    return preset


def delete_preset(db: Session, user: User, workspace_id: uuid.UUID, preset_id: uuid.UUID) -> None:
    """Jobs keep their own word snapshot, so deleting a preset never changes past results."""
    workspace_service.get_workspace(db, user, workspace_id, include_archived=False)
    db.delete(_get_preset(db, workspace_id, preset_id))
    db.commit()


def resolve_censor_words(
    db: Session, workspace_id: uuid.UUID, preset_ids: list[uuid.UUID], extra_words: list[str]
) -> list[str]:
    """Words of the chosen presets (in the order given) plus one-off words, normalized and de-duplicated."""
    words: list[str] = []
    unique_ids = list(dict.fromkeys(preset_ids))
    if unique_ids:
        presets = (
            db.query(CensorPreset)
            .filter(CensorPreset.workspace_id == workspace_id, CensorPreset.id.in_(unique_ids))
            .all()
        )
        if len(presets) != len(unique_ids):
            raise InvalidInputError("One or more presets were not found in this workspace.")
        by_id = {preset.id: preset for preset in presets}
        for preset_id in unique_ids:
            words.extend(by_id[preset_id].words)
    words.extend(extra_words)
    try:
        return normalize_words(words)
    except ValueError as exc:
        raise InvalidInputError(str(exc))
