"""Replace transcript-only chat actions with durable generic operations.

Revision ID: 181_session_operations
Revises: 180_icuhub_execution_identity
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "181_session_operations"
down_revision: str | None = "180_icuhub_execution_identity"
branch_labels = None
depends_on = None

_TABLE = "session_operation_records"
_MESSAGES = "session_message_records"


def upgrade() -> None:
    op.create_table(
        _TABLE,
        sa.Column("id", sa.Text(), primary_key=True),
        sa.Column("session_id", sa.Text(), nullable=False),
        sa.Column("message_id", sa.Text(), nullable=True),
        sa.Column("request_id", sa.Text(), nullable=True),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("team_id", sa.Text(), nullable=True),
        sa.Column("role", sa.Text(), nullable=False),
        sa.Column("auth_type", sa.Text(), nullable=False),
        sa.Column("icuhub_grant_id", sa.Text(), nullable=True),
        sa.Column("operation_id", sa.Text(), nullable=False),
        sa.Column("label", sa.Text(), nullable=False),
        sa.Column("summary", sa.Text(), server_default="", nullable=False),
        sa.Column("arguments", postgresql.JSONB(), nullable=False),
        sa.Column("risk", sa.Text(), nullable=False),
        sa.Column("delivery", sa.Text(), nullable=False),
        sa.Column("fingerprint", sa.Text(), nullable=False),
        sa.Column("idempotency_key", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), server_default="pending", nullable=False),
        sa.Column("result", postgresql.JSONB(), nullable=True),
        sa.Column("error", postgresql.JSONB(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint(
            "user_id",
            "idempotency_key",
            name="uq_sor_user_idempotency_key",
        ),
        sa.UniqueConstraint(
            "user_id",
            "session_id",
            "request_id",
            name="uq_sor_user_session_request",
        ),
    )
    op.create_index("ix_sor_session_id", _TABLE, ["session_id"])
    op.create_index("ix_sor_message_id", _TABLE, ["message_id"])
    op.create_index("ix_sor_request_id", _TABLE, ["request_id"])
    op.create_index("ix_sor_user_id", _TABLE, ["user_id"])

    # Preserve old proposals as inert history. They deliberately have no
    # dispatch binding and can never be confirmed into a legacy code path.
    # The temporary parser treats malformed/non-array legacy JSON as empty so a
    # historical text fault cannot block the schema cutover.
    op.execute(
        """
        CREATE FUNCTION pg_temp.aila_legacy_actions(raw text) RETURNS jsonb
        LANGUAGE plpgsql AS $$
        DECLARE
            parsed jsonb;
        BEGIN
            parsed := raw::jsonb;
            IF jsonb_typeof(parsed) <> 'array' THEN
                RETURN '[]'::jsonb;
            END IF;
            RETURN parsed;
        EXCEPTION WHEN OTHERS THEN
            RETURN '[]'::jsonb;
        END;
        $$
        """
    )
    op.execute(
        """
        INSERT INTO session_operation_records (
            id, session_id, message_id, user_id, team_id, role, auth_type,
            operation_id, label, summary, arguments, risk, delivery,
            fingerprint, idempotency_key, status, result, error,
            created_at, updated_at, confirmed_at, completed_at
        )
        SELECT
            md5(concat_ws(':', message.id, action_entry.ordinality, action_entry.action::text)),
            message.session_id,
            message.id,
            session.user_id,
            NULL,
            'unknown',
            'legacy',
            'legacy.expired',
            left(coalesce(nullif(action_entry.action ->> 'label', ''), 'Historical chat action'), 255),
            coalesce(action_entry.action ->> 'summary', 'Historical action expired during the generic operation cutover.'),
            jsonb_build_object('legacy_action', action_entry.action),
            'sensitive',
            'ui',
            md5(action_entry.action::text),
            concat('session-operation:', md5(concat('legacy:', message.id, ':', action_entry.ordinality))),
            'expired',
            NULL,
            jsonb_build_object(
                'kind', 'expired',
                'message', 'Historical chat action cannot be executed; request a fresh operation proposal.',
                'retryable', false
            ),
            message.created_at,
            message.created_at,
            NULL,
            message.created_at
        FROM session_message_records AS message
        JOIN session_records AS session ON session.id = message.session_id
        CROSS JOIN LATERAL jsonb_array_elements(
            pg_temp.aila_legacy_actions(message.actions_json)
        ) WITH ORDINALITY AS action_entry(action, ordinality)
        WHERE message.actions_json IS NOT NULL
          AND btrim(message.actions_json) <> ''
          AND jsonb_typeof(action_entry.action) = 'object'
        """
    )
    op.drop_column(_MESSAGES, "actions_json")


def downgrade() -> None:
    op.add_column(
        _MESSAGES,
        sa.Column("actions_json", sa.Text(), nullable=True),
    )
    op.drop_index("ix_sor_user_id", table_name=_TABLE)
    op.drop_index("ix_sor_request_id", table_name=_TABLE)
    op.drop_index("ix_sor_message_id", table_name=_TABLE)
    op.drop_index("ix_sor_session_id", table_name=_TABLE)
    op.drop_table(_TABLE)
