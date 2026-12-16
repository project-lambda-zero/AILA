"""Track whether LLM cost pricing was configured without guessing legacy rows.

Revision ID: 182_llm_pricing_status
Revises: 181_session_operations
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "182_llm_pricing_status"
down_revision: str | None = "181_session_operations"
branch_labels = None
depends_on = None

_TABLE = "llm_cost_records"
_COLUMN = "pricing_status"


def upgrade() -> None:
    # New rows write "configured" or "unpriced". Historical rows deliberately
    # stay NULL: their original zeroes cannot establish free vs unpriced work.
    op.add_column(_TABLE, sa.Column(_COLUMN, sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column(_TABLE, _COLUMN)
