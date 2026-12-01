import uuid

from sqlalchemy.orm import Session

from app.models.user import User
from app.models.workspace import Workspace
from app.services.errors import LimitExceededError, NotFoundError

WORKSPACE_NOT_FOUND = "Workspace not found."


def get_workspace(
    db: Session, user: User, workspace_id: uuid.UUID, *, include_archived: bool = True
) -> Workspace:
    """A workspace owned by `user`. Raises NotFoundError otherwise, without saying whether it exists."""
    query = db.query(Workspace).filter(Workspace.id == workspace_id, Workspace.owner_id == user.id)
    if not include_archived:
        query = query.filter(Workspace.status != "archived")
    workspace = query.first()
    if workspace is None:
        raise NotFoundError(WORKSPACE_NOT_FOUND)
    return workspace


def list_workspaces(db: Session, user: User) -> list[Workspace]:
    return (
        db.query(Workspace)
        .filter(Workspace.owner_id == user.id, Workspace.status != "archived")
        .order_by(Workspace.updated_at.desc())
        .all()
    )


def create_workspace(db: Session, user: User, title: str) -> Workspace:
    """New workspaces start 'hidden' and become 'active' on their first uploaded video."""
    current_count = (
        db.query(Workspace)
        .filter(Workspace.owner_id == user.id, Workspace.status != "archived")
        .count()
    )
    if current_count >= user.workspace_limit:
        raise LimitExceededError(
            f"Workspace limit reached ({user.workspace_limit}). Upgrade your plan to create more."
        )

    workspace = Workspace(id=uuid.uuid4(), owner_id=user.id, title=title, status="hidden")
    db.add(workspace)
    db.commit()
    db.refresh(workspace)
    return workspace


def archive_workspace(db: Session, user: User, workspace_id: uuid.UUID) -> None:
    """Soft delete: the row stays, with status 'archived'."""
    workspace = get_workspace(db, user, workspace_id)
    workspace.status = "archived"
    db.commit()
