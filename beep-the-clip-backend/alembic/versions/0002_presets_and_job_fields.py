"""censor presets, job censor word snapshot, job failure reason

Revision ID: 0002
Revises: 0001
Create Date: 2026-11-29

"""
from typing import Sequence, Union

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID
from alembic import op

revision: str = "0002"
down_revision: Union[str, None] = "0001"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "censor_presets",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "workspace_id",
            UUID(as_uuid=True),
            sa.ForeignKey("workspaces.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("name", sa.String(60), nullable=False),
        sa.Column("words", JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("workspace_id", "name", name="uq_censor_presets_workspace_name"),
    )
    op.create_index("ix_censor_presets_workspace_id", "censor_presets", ["workspace_id"])

    # Words in force when the job was created. Editing a preset later does not change old jobs.
    op.add_column(
        "analysis_jobs",
        sa.Column("censor_words", JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")),
    )
    # Short machine-readable cause: pipeline_error, stuck_running, stuck_queued.
    op.add_column("analysis_jobs", sa.Column("failure_reason", sa.String(32), nullable=True))


def downgrade() -> None:
    op.drop_column("analysis_jobs", "failure_reason")
    op.drop_column("analysis_jobs", "censor_words")
    op.drop_index("ix_censor_presets_workspace_id", table_name="censor_presets")
    op.drop_table("censor_presets")
