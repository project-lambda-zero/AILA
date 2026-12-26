"""Bind conversation sessions to their effective resource team.

Revision ID: 184_session_team_scope
Revises: 183_session_archive
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "184_session_team_scope"
down_revision: str | None = "183_session_archive"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("session_records", sa.Column("team_id", sa.Text(), nullable=True))
    # No historical effective-scope column exists, so current home-team or
    # API-key ownership cannot prove where a legacy session belonged. Preserve
    # every row in a nonselectable quarantine scope instead of potentially
    # exposing it after a team move or administrator promotion.
    op.execute(
        """
        UPDATE session_records
        SET team_id = '__legacy_scope_unknown__'
        """
    )
    op.create_index(
        "ix_sr_user_team_id",
        "session_records",
        ["user_id", "team_id"],
    )


def downgrade() -> None:
    op.drop_index("ix_sr_user_team_id", table_name="session_records")
    op.drop_column("session_records", "team_id")
