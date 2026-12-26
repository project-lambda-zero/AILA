"""Durable session turns, provider questions, events, and staged documents.

Revision ID: 185_session_chat_foundation
Revises: 184_session_team_scope
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "185_session_chat_foundation"
down_revision: str | None = "184_session_team_scope"
branch_labels = None
depends_on = None

_TURNS = "session_turn_records"
_MESSAGES = "session_message_records"
_OPERATIONS = "session_operation_records"
_QUESTIONS = "session_question_records"
_ATTACHMENTS = "session_attachment_records"
_CHUNKS = "session_attachment_chunk_records"
_ACTIVE = "status IN ('queued', 'running', 'waiting_for_user', 'cancelling')"


def upgrade() -> None:
    op.create_table(
        _TURNS,
        sa.Column("id", sa.Text(), primary_key=True),
        sa.Column("session_id", sa.Text(), sa.ForeignKey("session_records.id", ondelete="CASCADE"), nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("team_id", sa.Text(), nullable=True),
        sa.Column("role", sa.Text(), nullable=False),
        sa.Column("auth_type", sa.Text(), nullable=False),
        sa.Column("auth_snapshot", postgresql.JSONB(), nullable=False),
        sa.Column("user_message_id", sa.Text(), nullable=False),
        sa.Column("assistant_message_id", sa.Text(), nullable=True),
        sa.Column("idempotency_key", sa.Text(), nullable=False),
        sa.Column("request_hash", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), server_default="queued", nullable=False),
        sa.Column("task_id", sa.Text(), nullable=True),
        sa.Column("attempt", sa.Integer(), server_default="1", nullable=False),
        sa.Column("provider_checkpoint", postgresql.JSONB(), nullable=True),
        sa.Column("tool_steps_used", sa.Integer(), server_default="0", nullable=False),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("user_id", "session_id", "idempotency_key", name="uq_str_user_session_idempotency"),
    )
    op.create_index("ix_str_session_created", _TURNS, ["session_id", "created_at"])
    op.create_index("ix_str_user_team", _TURNS, ["user_id", "team_id"])
    op.create_index(
        "uq_str_active_session",
        _TURNS,
        ["session_id"],
        unique=True,
        postgresql_where=sa.text(_ACTIVE),
        sqlite_where=sa.text(_ACTIVE),
    )

    with op.batch_alter_table(_MESSAGES) as batch_op:
        batch_op.add_column(sa.Column("turn_id", sa.Text(), nullable=True))
        batch_op.add_column(sa.Column("parts_json", postgresql.JSONB(), server_default="[]", nullable=False))
        batch_op.create_foreign_key("fk_smr_turn_id", _TURNS, ["turn_id"], ["id"], ondelete="CASCADE")
        batch_op.create_index("ix_smr_turn_id", ["turn_id"])
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute(
            f"UPDATE {_MESSAGES} SET parts_json = "
            "jsonb_build_array(jsonb_build_object('type', 'text', 'text', content))"
        )
    else:
        op.execute(
            f"UPDATE {_MESSAGES} SET parts_json = "
            "json_array(json_object('type', 'text', 'text', content))"
        )

    with op.batch_alter_table(_OPERATIONS) as batch_op:
        batch_op.add_column(sa.Column("turn_id", sa.Text(), nullable=True))
        batch_op.add_column(sa.Column("provider_tool_call_id", sa.Text(), nullable=True))
        batch_op.create_foreign_key("fk_sor_turn_id", _TURNS, ["turn_id"], ["id"], ondelete="CASCADE")
        batch_op.create_index("ix_sor_turn_id", ["turn_id"])
        batch_op.create_index("ix_sor_provider_tool_call_id", ["provider_tool_call_id"])

    op.create_table(
        _QUESTIONS,
        sa.Column("id", sa.Text(), primary_key=True),
        sa.Column("turn_id", sa.Text(), sa.ForeignKey(f"{_TURNS}.id", ondelete="CASCADE"), nullable=False),
        sa.Column("session_id", sa.Text(), nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("team_id", sa.Text(), nullable=True),
        sa.Column("provider_tool_call_id", sa.Text(), nullable=False),
        sa.Column("prompt", sa.Text(), nullable=False),
        sa.Column("options", postgresql.JSONB(), nullable=False),
        sa.Column("allow_freeform", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("multi_select", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("dismissible", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("status", sa.Text(), server_default="pending", nullable=False),
        sa.Column("response", postgresql.JSONB(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("settled_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("turn_id", "provider_tool_call_id", name="uq_sqr_turn_provider_tool_call"),
    )
    op.create_index("ix_sqr_session_status", _QUESTIONS, ["session_id", "status"])
    op.create_index("ix_sqr_turn_id", _QUESTIONS, ["turn_id"])

    op.create_table(
        _ATTACHMENTS,
        sa.Column("id", sa.Text(), primary_key=True),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("team_id", sa.Text(), nullable=True),
        sa.Column("session_id", sa.Text(), nullable=True),
        sa.Column("turn_id", sa.Text(), sa.ForeignKey(f"{_TURNS}.id", ondelete="SET NULL"), nullable=True),
        sa.Column("message_id", sa.Text(), nullable=True),
        sa.Column("filename", sa.Text(), nullable=False),
        sa.Column("media_type", sa.Text(), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("storage_key", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), server_default="parsing", nullable=False),
        sa.Column("metadata_json", postgresql.JSONB(), nullable=False),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("bound_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("storage_key", name="uq_sar_storage_key"),
    )
    op.create_index("ix_sar_user_team", _ATTACHMENTS, ["user_id", "team_id"])
    op.create_index("ix_sar_session_id", _ATTACHMENTS, ["session_id"])
    op.create_index("ix_sar_turn_id", _ATTACHMENTS, ["turn_id"])
    op.create_index("ix_sar_expires_at", _ATTACHMENTS, ["expires_at"])

    op.create_table(
        _CHUNKS,
        sa.Column("id", sa.Text(), primary_key=True),
        sa.Column("attachment_id", sa.Text(), sa.ForeignKey(f"{_ATTACHMENTS}.id", ondelete="CASCADE"), nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("team_id", sa.Text(), nullable=True),
        sa.Column("sequence", sa.Integer(), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("source_locator", postgresql.JSONB(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("attachment_id", "sequence", name="uq_sacr_attachment_sequence"),
    )
    op.create_index("ix_sacr_user_team", _CHUNKS, ["user_id", "team_id"])
    op.create_index("ix_sacr_attachment_sequence", _CHUNKS, ["attachment_id", "sequence"])

    # Existing conversations acquire a replayable stream without inventing
    # historical events. NULL team scope is preserved for platform admins.
    op.execute(
        "INSERT INTO platform_event_streams (id, team_id, module_id, last_sequence, created_at) "
        "SELECT 'session:' || id, team_id, '__platform__', 0, created_at "
        "FROM session_records AS session "
        "WHERE NOT EXISTS ("
        "SELECT 1 FROM platform_event_streams AS stream "
        "WHERE stream.id = 'session:' || session.id)"
    )


def downgrade() -> None:
    op.execute(
        "DELETE FROM platform_event_outbox WHERE stream_id IN "
        "(SELECT 'session:' || id FROM session_records)"
    )
    op.execute(
        "DELETE FROM platform_event_streams WHERE id IN "
        "(SELECT 'session:' || id FROM session_records) AND module_id = '__platform__'"
    )
    op.drop_index("ix_sacr_attachment_sequence", table_name=_CHUNKS)
    op.drop_index("ix_sacr_user_team", table_name=_CHUNKS)
    op.drop_table(_CHUNKS)
    op.drop_index("ix_sar_expires_at", table_name=_ATTACHMENTS)
    op.drop_index("ix_sar_turn_id", table_name=_ATTACHMENTS)
    op.drop_index("ix_sar_session_id", table_name=_ATTACHMENTS)
    op.drop_index("ix_sar_user_team", table_name=_ATTACHMENTS)
    op.drop_table(_ATTACHMENTS)
    op.drop_index("ix_sqr_turn_id", table_name=_QUESTIONS)
    op.drop_index("ix_sqr_session_status", table_name=_QUESTIONS)
    op.drop_table(_QUESTIONS)
    with op.batch_alter_table(_OPERATIONS) as batch_op:
        batch_op.drop_index("ix_sor_provider_tool_call_id")
        batch_op.drop_index("ix_sor_turn_id")
        batch_op.drop_constraint("fk_sor_turn_id", type_="foreignkey")
        batch_op.drop_column("provider_tool_call_id")
        batch_op.drop_column("turn_id")
    with op.batch_alter_table(_MESSAGES) as batch_op:
        batch_op.drop_index("ix_smr_turn_id")
        batch_op.drop_constraint("fk_smr_turn_id", type_="foreignkey")
        batch_op.drop_column("parts_json")
        batch_op.drop_column("turn_id")
    op.drop_index("uq_str_active_session", table_name=_TURNS)
    op.drop_index("ix_str_user_team", table_name=_TURNS)
    op.drop_index("ix_str_session_created", table_name=_TURNS)
    op.drop_table(_TURNS)
