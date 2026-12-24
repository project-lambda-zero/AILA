"""Add archive state to objective conversation sessions.

Revision ID: 183_session_archive
Revises: 182_llm_pricing_status
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "183_session_archive"
down_revision: str | None = "182_llm_pricing_status"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("session_records", sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("session_records", "archived_at")
