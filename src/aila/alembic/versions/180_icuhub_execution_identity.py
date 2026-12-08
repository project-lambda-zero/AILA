"""Persist personal execution identity without storing ICUHUB credentials.

Revision ID: 180_icuhub_execution_identity
Revises: 179_icuhub_personal_links
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "180_icuhub_execution_identity"
down_revision: str | None = "179_icuhub_personal_links"
branch_labels = None
depends_on = None

_TASK_TABLE = "taskrecord"
_SCHEDULE_TABLE = "automation_schedule_records"
_TASK_COLUMNS = ("owner_user_id", "execution_user_id", "icuhub_grant_id")


def upgrade() -> None:
    # Existing rows deliberately remain NULL. The legacy user_id column keeps
    # their historical attribution; only new human-owned work has a separate
    # owner/execution principal and an optional opaque grant reference.
    for column_name in _TASK_COLUMNS:
        op.add_column(
            _TASK_TABLE,
            sa.Column(column_name, sa.Text(), nullable=True),
        )
        op.create_index(
            f"ix_{_TASK_TABLE}_{column_name}",
            _TASK_TABLE,
            [column_name],
        )

    op.add_column(
        _SCHEDULE_TABLE,
        sa.Column("icuhub_grant_id", sa.Text(), nullable=True),
    )
    op.create_index(
        f"ix_{_SCHEDULE_TABLE}_icuhub_grant_id",
        _SCHEDULE_TABLE,
        ["icuhub_grant_id"],
    )


def downgrade() -> None:
    op.drop_index(
        f"ix_{_SCHEDULE_TABLE}_icuhub_grant_id",
        table_name=_SCHEDULE_TABLE,
    )
    op.drop_column(_SCHEDULE_TABLE, "icuhub_grant_id")

    for column_name in reversed(_TASK_COLUMNS):
        op.drop_index(
            f"ix_{_TASK_TABLE}_{column_name}",
            table_name=_TASK_TABLE,
        )
        op.drop_column(_TASK_TABLE, column_name)
