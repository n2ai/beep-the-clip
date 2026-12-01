"""analysis job language code

Revision ID: 0003
Revises: 0002
Create Date: 2026-11-30

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0003"
down_revision: Union[str, None] = "0002"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # Existing jobs were all created before language selection existed, so they are English.
    op.add_column(
        "analysis_jobs",
        sa.Column("language_code", sa.String(16), nullable=False, server_default="en-US"),
    )


def downgrade() -> None:
    op.drop_column("analysis_jobs", "language_code")
