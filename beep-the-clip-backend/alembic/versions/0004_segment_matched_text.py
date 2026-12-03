"""flagged segment matched text

Revision ID: 0004
Revises: 0003
Create Date: 2026-11-30

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0004"
down_revision: Union[str, None] = "0003"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # The transcript words that matched, shown to the user next to the timestamp.
    op.add_column("flagged_segments", sa.Column("matched_text", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("flagged_segments", "matched_text")
