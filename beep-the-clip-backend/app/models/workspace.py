import uuid
from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import DateTime, ForeignKey, String, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base

if TYPE_CHECKING:
    from app.models.audio_clip import AudioClip
    from app.models.censor_preset import CensorPreset
    from app.models.user import User
    from app.models.video import Video


class Workspace(Base):
    __tablename__ = "workspaces"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    owner_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    title: Mapped[str] = mapped_column(String(100), nullable=False)
    # hidden   → created but no video uploaded yet
    # active   → has at least one uploaded video
    # archived → soft deleted by user
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="hidden")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    owner: Mapped["User"] = relationship("User", back_populates="workspaces")
    videos: Mapped[list["Video"]] = relationship(
        "Video", back_populates="workspace", cascade="all, delete-orphan"
    )
    # The database deletes presets with the workspace (ON DELETE CASCADE).
    presets: Mapped[list["CensorPreset"]] = relationship(
        "CensorPreset", back_populates="workspace", cascade="all, delete-orphan", passive_deletes=True
    )
    # Sound library. Deleted by the database with the workspace (ON DELETE CASCADE).
    audio_clips: Mapped[list["AudioClip"]] = relationship(
        "AudioClip", back_populates="workspace", cascade="all, delete-orphan", passive_deletes=True
    )
