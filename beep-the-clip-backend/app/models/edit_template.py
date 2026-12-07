import uuid
from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import CheckConstraint, DateTime, Float, ForeignKey, Integer, String, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base

if TYPE_CHECKING:
    from app.models.audio_clip import AudioClip
    from app.models.video import Video


class EditTemplate(Base):
    """How a video's audio is replaced. One per video; the rendered Edited file is built from it."""

    __tablename__ = "edit_templates"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    video_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("videos.id", ondelete="CASCADE"), nullable=False, unique=True
    )
    # Incremented on every save. Detects stale renders and concurrent edits.
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    video: Mapped["Video"] = relationship("Video", back_populates="edit_template")
    items: Mapped[list["EditTemplateItem"]] = relationship(
        "EditTemplateItem",
        back_populates="template",
        cascade="all, delete-orphan",
        passive_deletes=True,
        order_by="EditTemplateItem.start_time",
    )


class EditTemplateItem(Base):
    """One span of the original audio, muted and replaced by a beep, a sound, or nothing."""

    __tablename__ = "edit_template_items"
    __table_args__ = (
        CheckConstraint("start_time >= 0 AND end_time > start_time", name="ck_edit_items_times"),
        CheckConstraint("sound_type IN ('beep', 'clip', 'mute')", name="ck_edit_items_sound_type"),
        CheckConstraint(
            "(sound_type = 'clip') = (audio_clip_id IS NOT NULL)", name="ck_edit_items_clip_id"
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    template_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("edit_templates.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # Seconds on the original video. Items never overlap (checked by the service).
    start_time: Mapped[float] = mapped_column(Float, nullable=False)
    end_time: Mapped[float] = mapped_column(Float, nullable=False)
    # beep | clip | mute. The original audio is always fully silenced inside the span.
    sound_type: Mapped[str] = mapped_column(String(16), nullable=False)
    # No ON DELETE action: a sound in use cannot be deleted (the service returns 409 first).
    audio_clip_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("audio_clips.id"), nullable=True, index=True
    )
    # Start playing the sound from this second of the sound. A shorter sound leaves silence.
    clip_offset: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    volume: Mapped[float] = mapped_column(Float, nullable=False, default=1.0)
    beep_frequency_hz: Mapped[int] = mapped_column(Integer, nullable=False, default=1000)
    # The flagged segment this item came from, if any. Reference only, no foreign key.
    segment_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)

    template: Mapped["EditTemplate"] = relationship("EditTemplate", back_populates="items")
    audio_clip: Mapped["AudioClip | None"] = relationship("AudioClip")
