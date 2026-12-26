"""Persist non-secret prompt measurements for context-window calibration.

Revision ID: 178_llm_context_calibration
Revises: 177_investigation_recovery_state
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "178_llm_context_calibration"
down_revision: str | None = "177_investigation_recovery_state"
branch_labels = None
depends_on = None

_TABLE = "llm_context_calibration_records"


def upgrade() -> None:
    op.create_table(
        _TABLE,
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("model_id", sa.String(), nullable=False),
        sa.Column("task_type", sa.String(), nullable=False, server_default=""),
        sa.Column("prompt_version", sa.String(), nullable=False),
        sa.Column("prompt_content_hash", sa.String(), nullable=True),
        sa.Column("prompt_chars", sa.Integer(), nullable=False),
        sa.Column("estimated_prompt_tokens", sa.Integer(), nullable=False),
        sa.Column("actual_prompt_tokens", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    for column in ("model_id", "task_type", "prompt_version", "prompt_content_hash"):
        op.create_index(f"ix_{_TABLE}_{column}", _TABLE, [column])
    op.create_index(
        "ix_llm_context_calibration_lookup",
        _TABLE,
        ["model_id", "prompt_version", "created_at"],
    )


def downgrade() -> None:
    op.drop_table(_TABLE)
