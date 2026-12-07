import uuid

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.auth import get_current_user
from app.db.session import get_db
from app.models.user import User
from app.schemas.template import TemplateItemResponse, TemplateResponse, TemplateUpdate
from app.services import template_service
from app.services.template_service import TemplateView

router = APIRouter(prefix="/videos/{video_id}/edit-template", tags=["edits"])


def _to_response(view: TemplateView) -> TemplateResponse:
    return TemplateResponse(
        video_id=view.video_id,
        revision=view.revision,
        persisted=view.persisted,
        items=[TemplateItemResponse.model_validate(item) for item in view.items],
    )


@router.get("", response_model=TemplateResponse)
def get_edit_template(
    video_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """The saved template, or (persisted=false) the default: one beep per flagged segment."""
    return _to_response(template_service.get_template(db, current_user, video_id))


@router.put("", response_model=TemplateResponse)
def save_edit_template(
    video_id: uuid.UUID,
    body: TemplateUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Replace all items. 409 when base_revision is not the current revision."""
    view = template_service.save_template(db, current_user, video_id, body.base_revision, body.items)
    return _to_response(view)
