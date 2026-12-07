"""sound library, edit templates and renders

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-03

"""
from typing import Sequence, Union

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID
from alembic import op

revision: str = "0005"
down_revision: Union[str, None] = "0004"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _timestamps() -> list[sa.Column]:
    return [
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    ]


def upgrade() -> None:
    op.create_table(
        "audio_clips",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("workspace_id", UUID(as_uuid=True), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(60), nullable=False),
        sa.Column("source", sa.String(16), nullable=False),
        sa.Column("s3_key", sa.String(512), nullable=False),
        sa.Column("content_type", sa.String(64), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("duration_seconds", sa.Float(), nullable=True),
        sa.Column("status", sa.String(16), nullable=False, server_default="pending"),
        *_timestamps(),
    )
    op.create_index("ix_audio_clips_workspace_id", "audio_clips", ["workspace_id"])

    op.create_table(
        "edit_templates",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("video_id", UUID(as_uuid=True), sa.ForeignKey("videos.id", ondelete="CASCADE"), nullable=False, unique=True),
        sa.Column("revision", sa.Integer(), nullable=False, server_default="0"),
        *_timestamps(),
    )

    op.create_table(
        "edit_template_items",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("template_id", UUID(as_uuid=True), sa.ForeignKey("edit_templates.id", ondelete="CASCADE"), nullable=False),
        sa.Column("start_time", sa.Float(), nullable=False),
        sa.Column("end_time", sa.Float(), nullable=False),
        sa.Column("sound_type", sa.String(16), nullable=False),
        # No ON DELETE action: deleting a sound that an item uses is refused.
        sa.Column("audio_clip_id", UUID(as_uuid=True), sa.ForeignKey("audio_clips.id"), nullable=True),
        sa.Column("clip_offset", sa.Float(), nullable=False, server_default="0"),
        sa.Column("volume", sa.Float(), nullable=False, server_default="1"),
        sa.Column("beep_frequency_hz", sa.Integer(), nullable=False, server_default="1000"),
        sa.Column("segment_id", UUID(as_uuid=True), nullable=True),
        sa.CheckConstraint("start_time >= 0 AND end_time > start_time", name="ck_edit_items_times"),
        sa.CheckConstraint("sound_type IN ('beep', 'clip', 'mute')", name="ck_edit_items_sound_type"),
        sa.CheckConstraint("(sound_type = 'clip') = (audio_clip_id IS NOT NULL)", name="ck_edit_items_clip_id"),
    )
    op.create_index("ix_edit_template_items_template_id", "edit_template_items", ["template_id"])
    op.create_index("ix_edit_template_items_audio_clip_id", "edit_template_items", ["audio_clip_id"])

    op.create_table(
        "renders",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("video_id", UUID(as_uuid=True), sa.ForeignKey("videos.id", ondelete="CASCADE"), nullable=False),
        sa.Column("template_revision", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False, server_default="queued"),
        sa.Column("output_s3_key", sa.String(512), nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_renders_video_id", "renders", ["video_id"])


def downgrade() -> None:
    op.drop_index("ix_renders_video_id", table_name="renders")
    op.drop_table("renders")
    op.drop_index("ix_edit_template_items_audio_clip_id", table_name="edit_template_items")
    op.drop_index("ix_edit_template_items_template_id", table_name="edit_template_items")
    op.drop_table("edit_template_items")
    op.drop_table("edit_templates")
    op.drop_index("ix_audio_clips_workspace_id", table_name="audio_clips")
    op.drop_table("audio_clips")
