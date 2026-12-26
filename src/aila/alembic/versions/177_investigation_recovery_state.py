"""Persist investigation recovery brakes and immutable lifetime origin.

Revision ID: 177_investigation_recovery_state
Revises: 176_outcome_content_signature
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "177_investigation_recovery_state"
down_revision: str | None = "176_outcome_content_signature"
branch_labels = None
depends_on = None

_BRANCH_TABLES = (
    "vr_investigation_branches",
    "malware_investigation_branches",
    "template_investigation_branches",
    "forensics_investigation_branches",
    "pentest_live_agent_branches",
)
_INVESTIGATION_TABLES = (
    "vr_investigations",
    "malware_investigations",
    "template_investigations",
)


def upgrade() -> None:
    for table in _BRANCH_TABLES:
        op.add_column(
            table,
            sa.Column(
                "auto_continue_count", sa.Integer(),
                server_default="0", nullable=False,
            ),
        )
        op.add_column(
            table,
            sa.Column(
                "stagnation_count", sa.Integer(),
                server_default="0", nullable=False,
            ),
        )
        op.add_column(
            table,
            sa.Column(
                "stagnation_prev_signature", sa.Text(),
                server_default="", nullable=False,
            ),
        )
        op.add_column(
            table,
            sa.Column(
                "dispatch_visited_json", sa.Text(),
                server_default="[]", nullable=False,
            ),
        )
        op.add_column(
            table,
            sa.Column(
                "index_wait_count", sa.Integer(),
                server_default="0", nullable=False,
            ),
        )
        op.add_column(
            table,
            sa.Column(
                "reserve_verify_attempt", sa.Integer(),
                server_default="0", nullable=False,
            ),
        )

    for table in _INVESTIGATION_TABLES:
        op.add_column(
            table,
            sa.Column(
                "first_started_at", sa.DateTime(timezone=True), nullable=True,
            ),
        )
        op.add_column(
            table,
            sa.Column(
                "recovery_attempt_count", sa.Integer(),
                server_default="0", nullable=False,
            ),
        )
        op.execute(
            sa.text(
                f"UPDATE {table} "
                "SET first_started_at = COALESCE(started_at, created_at) "
                "WHERE first_started_at IS NULL"
            ),
        )


def downgrade() -> None:
    for table in reversed(_INVESTIGATION_TABLES):
        op.drop_column(table, "recovery_attempt_count")
        op.drop_column(table, "first_started_at")
    for table in reversed(_BRANCH_TABLES):
        op.drop_column(table, "reserve_verify_attempt")
        op.drop_column(table, "index_wait_count")
        op.drop_column(table, "dispatch_visited_json")
        op.drop_column(table, "stagnation_prev_signature")
        op.drop_column(table, "stagnation_count")
        op.drop_column(table, "auto_continue_count")
