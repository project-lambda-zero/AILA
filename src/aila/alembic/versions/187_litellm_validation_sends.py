"""Validation-send lineage for LiteLLM A2A recovery.

Revision ID: 187_litellm_validation_sends
Revises: 186_litellm_agent_scanning
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "187_litellm_validation_sends"
down_revision: str | None = "186_litellm_agent_scanning"
branch_labels = None
depends_on = None

_SENDS = "pentest_a2a_sends"
_VALIDATION_INDEX = "ix_pentest_a2a_sends_validation_id"


def upgrade() -> None:
    op.add_column(_SENDS, sa.Column("validation_id", sa.String(36), nullable=True))
    op.create_index(_VALIDATION_INDEX, _SENDS, ["validation_id"])
    with op.batch_alter_table(_SENDS) as batch:
        batch.alter_column("assessment_id", existing_type=sa.Text(), nullable=True)
        batch.alter_column("campaign_fingerprint", existing_type=sa.String(64), nullable=True)


def downgrade() -> None:
    op.execute(
        sa.text(
            "DELETE FROM pentest_a2a_sends "
            "WHERE assessment_id IS NULL OR campaign_fingerprint IS NULL"
        )
    )
    with op.batch_alter_table(_SENDS) as batch:
        batch.alter_column("campaign_fingerprint", existing_type=sa.String(64), nullable=False)
        batch.alter_column("assessment_id", existing_type=sa.Text(), nullable=False)
    op.drop_index(_VALIDATION_INDEX, table_name=_SENDS)
    op.drop_column(_SENDS, "validation_id")
