"""Durable objective-chat alternatives and selected-turn ancestry.

Revision ID: 189_session_turn_alternatives
Revises: 188_oidc_identity_binding
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "189_session_turn_alternatives"
down_revision: str | None = "188_oidc_identity_binding"
branch_labels = None
depends_on = None

_SESSIONS = "session_records"
_TURNS = "session_turn_records"


def upgrade() -> None:
    with op.batch_alter_table(_TURNS) as batch_op:
        batch_op.add_column(sa.Column("parent_turn_id", sa.Text(), nullable=True))
        batch_op.add_column(
            sa.Column("branch_kind", sa.Text(), server_default="submit", nullable=False)
        )
        batch_op.create_foreign_key(
            "fk_str_parent_turn_id",
            _TURNS,
            ["parent_turn_id"],
            ["id"],
            ondelete="CASCADE",
        )
        batch_op.create_index("ix_str_parent_turn_id", ["parent_turn_id"])

    with op.batch_alter_table(_SESSIONS) as batch_op:
        batch_op.add_column(sa.Column("active_turn_id", sa.Text(), nullable=True))
        batch_op.create_index("ix_sr_active_turn_id", ["active_turn_id"])

    # Existing turns form one chronological conversation. Preserve that exact
    # history as the initial selected lineage; later alternatives are siblings
    # at the same parent rather than mutations of an earlier attempt.
    op.execute(
        f"""
        UPDATE {_TURNS} AS current_turn
        SET parent_turn_id = (
            SELECT previous_turn.id
            FROM {_TURNS} AS previous_turn
            WHERE previous_turn.session_id = current_turn.session_id
              AND (
                  previous_turn.created_at < current_turn.created_at
                  OR (
                      previous_turn.created_at = current_turn.created_at
                      AND previous_turn.id < current_turn.id
                  )
              )
            ORDER BY previous_turn.created_at DESC, previous_turn.id DESC
            LIMIT 1
        )
        """
    )
    op.execute(
        f"""
        UPDATE {_SESSIONS} AS session
        SET active_turn_id = (
            SELECT latest_turn.id
            FROM {_TURNS} AS latest_turn
            WHERE latest_turn.session_id = session.id
            ORDER BY latest_turn.created_at DESC, latest_turn.id DESC
            LIMIT 1
        )
        """
    )


def downgrade() -> None:
    with op.batch_alter_table(_SESSIONS) as batch_op:
        batch_op.drop_index("ix_sr_active_turn_id")
        batch_op.drop_column("active_turn_id")
    with op.batch_alter_table(_TURNS) as batch_op:
        batch_op.drop_index("ix_str_parent_turn_id")
        batch_op.drop_constraint("fk_str_parent_turn_id", type_="foreignkey")
        batch_op.drop_column("branch_kind")
        batch_op.drop_column("parent_turn_id")
