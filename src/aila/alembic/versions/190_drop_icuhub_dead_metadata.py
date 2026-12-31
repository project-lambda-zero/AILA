"""Remove unused ICUHUB connection metadata projections.

Revision ID: 190_drop_icuhub_dead_metadata
Revises: 189_session_turn_alternatives
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "190_drop_icuhub_dead_metadata"
down_revision: str | None = "189_session_turn_alternatives"
branch_labels = None
depends_on = None

_CONNECTIONS = "icuhub_connection_metadata"


def upgrade() -> None:
    op.drop_column(_CONNECTIONS, "enrollment_status")
    op.drop_column(_CONNECTIONS, "configured_secrets_json")


def downgrade() -> None:
    op.add_column(
        _CONNECTIONS,
        sa.Column("enrollment_status", sa.Text(), nullable=True),
    )
    op.add_column(
        _CONNECTIONS,
        sa.Column(
            "configured_secrets_json",
            sa.Text(),
            server_default=sa.text("'[]'"),
            nullable=False,
        ),
    )
