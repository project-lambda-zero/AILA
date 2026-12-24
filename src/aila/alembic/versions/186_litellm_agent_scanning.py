"""LiteLLM source inventory, two-stage authorization, native sends, and automation lineage.

Revision ID: 186_litellm_agent_scanning
Revises: 185_session_chat_foundation
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "186_litellm_agent_scanning"
down_revision: str | None = "185_session_chat_foundation"
branch_labels = None
depends_on = None

_TARGETS = "pentest_targets"
_ASSESSMENTS = "pentest_assessments"
_INTEGRATIONS = "pentest_live_integrations"
_SCHEDULES = "automation_schedule_records"
_RUNS = "automation_run_records"
_DISCOVERY = "pentest_litellm_discovery_runs"
_AGENTS = "pentest_litellm_agents"
_AUTH = "pentest_scan_authorizations"
_SENDS = "pentest_a2a_sends"


def _add_target_columns() -> None:
    with op.batch_alter_table(_TARGETS) as batch:
        batch.add_column(sa.Column("protocol", sa.String(24), server_default="http", nullable=False))
        batch.add_column(sa.Column("source", sa.String(40), server_default="manual", nullable=False))
        batch.add_column(sa.Column("integration_id", sa.Text(), nullable=True))
        batch.add_column(sa.Column("source_key", sa.String(128), nullable=True))
        batch.add_column(sa.Column("source_last_seen_at", sa.DateTime(timezone=True), nullable=True))
        batch.add_column(sa.Column("active", sa.Boolean(), server_default=sa.true(), nullable=False))
        batch.add_column(sa.Column("source_state", sa.String(40), server_default="current", nullable=False))
        batch.add_column(sa.Column("source_material_fingerprint", sa.String(64), nullable=True))
        batch.add_column(sa.Column("source_public_fingerprint", sa.String(64), nullable=True))
        batch.add_column(sa.Column("tombstoned_at", sa.DateTime(timezone=True), nullable=True))
        batch.create_unique_constraint(
            "uq_pentest_target_source_identity",
            ["team_id", "integration_id", "source_key"],
        )
        batch.create_index("ix_pentest_targets_integration_id", ["integration_id"])
        batch.create_index("ix_pentest_targets_active", ["active"])


def _add_assessment_columns() -> None:
    with op.batch_alter_table(_ASSESSMENTS) as batch:
        batch.add_column(sa.Column("origin", sa.String(24), server_default="manual", nullable=False))
        batch.add_column(sa.Column("protocol", sa.String(24), server_default="http", nullable=False))
        batch.add_column(sa.Column("integration_id", sa.Text(), nullable=True))
        batch.add_column(sa.Column("source_key", sa.String(128), nullable=True))
        batch.add_column(sa.Column("target_profile_id", sa.String(36), nullable=True))
        batch.add_column(sa.Column("target_profile_fingerprint", sa.String(64), nullable=True))
        batch.add_column(sa.Column("target_profile_snapshot_json", sa.Text(), server_default="{}", nullable=False))
        batch.add_column(sa.Column("source_fingerprint", sa.String(64), nullable=True))
        batch.add_column(sa.Column("campaign_fingerprint", sa.String(64), nullable=True))
        batch.add_column(sa.Column("authorization_id", sa.String(36), nullable=True))
        batch.add_column(sa.Column("authorization_version", sa.Integer(), nullable=True))
        batch.add_column(sa.Column("credential_generation", sa.Integer(), nullable=True))
        batch.add_column(sa.Column("schedule_id", sa.Text(), nullable=True))
        batch.add_column(sa.Column("schedule_occurrence_at", sa.DateTime(timezone=True), nullable=True))
        batch.add_column(sa.Column("schedule_revision", sa.Integer(), nullable=True))
        batch.add_column(sa.Column("schedule_launch_key", sa.String(128), nullable=True))
        batch.add_column(sa.Column("creator_user_id", sa.String(200), nullable=True))
        batch.add_column(sa.Column("owner_user_id", sa.String(200), nullable=True))
        batch.add_column(sa.Column("execution_user_id", sa.String(200), nullable=True))
        batch.create_unique_constraint(
            "uq_pentest_assessment_schedule_occurrence",
            ["team_id", "schedule_id", "schedule_occurrence_at"],
        )
        batch.create_unique_constraint(
            "uq_pentest_assessment_schedule_launch_key", ["schedule_launch_key"],
        )
        for name, columns in {
            "ix_pentest_assessments_origin": ["origin"],
            "ix_pentest_assessments_integration_id": ["integration_id"],
            "ix_pentest_assessments_target_profile_id": ["target_profile_id"],
            "ix_pentest_assessments_authorization_id": ["authorization_id"],
            "ix_pentest_assessments_schedule_id": ["schedule_id"],
        }.items():
            batch.create_index(name, columns)


def _add_integration_columns() -> None:
    with op.batch_alter_table(_INTEGRATIONS) as batch:
        batch.add_column(sa.Column("credential_generation", sa.Integer(), server_default="0", nullable=False))
        batch.add_column(sa.Column("credential_rotated_by", sa.String(200), nullable=True))
        batch.add_column(sa.Column("credential_rotated_at", sa.DateTime(timezone=True), nullable=True))
        batch.add_column(sa.Column("last_checked_at", sa.DateTime(timezone=True), nullable=True))
        batch.add_column(sa.Column("last_check_status", sa.String(40), nullable=True))
        batch.add_column(sa.Column("last_discovery_at", sa.DateTime(timezone=True), nullable=True))
        batch.add_column(sa.Column("last_error", sa.Text(), nullable=True))
        batch.add_column(sa.Column("disconnected_by", sa.String(200), nullable=True))
        batch.add_column(sa.Column("disconnected_at", sa.DateTime(timezone=True), nullable=True))


def _add_automation_columns() -> None:
    with op.batch_alter_table(_SCHEDULES) as batch:
        batch.add_column(sa.Column("owner_user_id", sa.Text(), nullable=True))
        batch.add_column(sa.Column("execution_user_id", sa.Text(), nullable=True))
        batch.add_column(sa.Column("modified_by", sa.Text(), nullable=True))
        batch.add_column(sa.Column("revision", sa.Integer(), server_default="1", nullable=False))
        batch.add_column(sa.Column("deleted_by", sa.Text(), nullable=True))
        batch.add_column(sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))
        batch.add_column(sa.Column("deleted_reason", sa.Text(), nullable=True))
        batch.add_column(sa.Column("cron_cursor_at", sa.DateTime(timezone=True), nullable=True))
        batch.create_index("ix_automation_schedule_records_owner_user_id", ["owner_user_id"])
        batch.create_index("ix_automation_schedule_records_execution_user_id", ["execution_user_id"])
    with op.batch_alter_table(_RUNS) as batch:
        batch.add_column(sa.Column("team_id", sa.Text(), nullable=True))
        batch.add_column(sa.Column("schedule_revision", sa.Integer(), server_default="1", nullable=False))
        batch.add_column(sa.Column("lease_expires_at", sa.DateTime(timezone=True), nullable=True))
        batch.add_column(sa.Column("detail", sa.Text(), nullable=True))
        batch.add_column(sa.Column("linked_assessment_id", sa.Text(), nullable=True))
        batch.add_column(sa.Column("coalesced_into_run_id", sa.Text(), nullable=True))
        batch.create_index("ix_automation_run_records_team_id", ["team_id"])
        batch.create_index("ix_automation_run_records_linked_assessment_id", ["linked_assessment_id"])
        batch.create_index("ix_automation_run_records_task_id", ["task_id"])
        batch.create_index("ix_automation_run_records_lease_expires_at", ["lease_expires_at"])
        batch.create_index("ix_automation_run_records_coalesced_into_run_id", ["coalesced_into_run_id"])


def _create_litellm_tables() -> None:
    op.create_table(
        _DISCOVERY,
        sa.Column("id", sa.Text(), primary_key=True),
        sa.Column("team_id", sa.Text(), nullable=False),
        sa.Column("integration_id", sa.Text(), nullable=False),
        sa.Column("status", sa.String(40), server_default="running", nullable=False),
        sa.Column("trigger", sa.String(40), server_default="manual", nullable=False),
        sa.Column("requested_by", sa.String(200), nullable=False),
        sa.Column("credential_generation", sa.Integer(), nullable=False),
        sa.Column("snapshot_json", sa.Text(), server_default="[]", nullable=False),
        sa.Column("counts_json", sa.Text(), server_default="{}", nullable=False),
        sa.Column("error_code", sa.String(80), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    for name, columns in {
        "ix_pentest_litellm_discovery_runs_team_id": ["team_id"],
        "ix_pentest_litellm_discovery_runs_integration_id": ["integration_id"],
        "ix_pentest_litellm_discovery_runs_status": ["status"],
        "ix_pentest_litellm_discovery_runs_expires_at": ["expires_at"],
    }.items():
        op.create_index(name, _DISCOVERY, columns)
    op.create_index(
        "uq_pentest_litellm_discovery_active", _DISCOVERY, ["integration_id"], unique=True,
        postgresql_where=sa.text("status IN ('queued', 'running')"),
        sqlite_where=sa.text("status IN ('queued', 'running')"),
    )
    op.create_table(
        _AGENTS,
        sa.Column("id", sa.Text(), primary_key=True),
        sa.Column("team_id", sa.Text(), nullable=False),
        sa.Column("integration_id", sa.Text(), nullable=False),
        sa.Column("discovery_run_id", sa.Text(), nullable=False),
        sa.Column("agent_id", sa.String(128), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("protocol_version", sa.String(8), nullable=False),
        sa.Column("streaming", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("invocation_url", sa.Text(), nullable=False),
        sa.Column("card_json", sa.Text(), nullable=False),
        sa.Column("reviewed_card_json", sa.Text(), nullable=True),
        sa.Column("material_fingerprint", sa.String(64), nullable=False),
        sa.Column("public_fingerprint", sa.String(64), nullable=False),
        sa.Column("visible", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.Column("source_delta", sa.String(24), server_default="new", nullable=False),
        sa.Column("item_error", sa.Text(), nullable=True),
        sa.Column("first_seen_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "team_id", "integration_id", "agent_id", name="uq_pentest_litellm_agent_identity",
        ),
    )
    for name, columns in {
        "ix_pentest_litellm_agents_team_id": ["team_id"],
        "ix_pentest_litellm_agents_integration_id": ["integration_id"],
        "ix_pentest_litellm_agents_discovery_run_id": ["discovery_run_id"],
        "ix_pentest_litellm_agents_visible": ["visible"],
    }.items():
        op.create_index(name, _AGENTS, columns)
    op.create_table(
        _AUTH,
        sa.Column("id", sa.Text(), primary_key=True),
        sa.Column("team_id", sa.Text(), nullable=False),
        sa.Column("target_id", sa.Text(), nullable=False),
        sa.Column("integration_id", sa.Text(), nullable=False),
        sa.Column("source_key", sa.String(128), nullable=False),
        sa.Column("stage", sa.String(24), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(24), server_default="active", nullable=False),
        sa.Column("approver_user_id", sa.String(200), nullable=False),
        sa.Column("approved_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_by", sa.String(200), nullable=True),
        sa.Column("revocation_reason", sa.Text(), nullable=True),
        sa.Column("source_fingerprint", sa.String(64), nullable=False),
        sa.Column("profile_id", sa.String(36), nullable=False),
        sa.Column("profile_fingerprint", sa.String(64), nullable=False),
        sa.Column("campaign_fingerprint", sa.String(64), nullable=True),
        sa.Column("scope_json", sa.Text(), server_default="{}", nullable=False),
        sa.Column("allow_recurring", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("target_id", "stage", "version", name="uq_pentest_scan_authorization_version"),
    )
    for name, columns in {
        "ix_pentest_scan_authorizations_team_id": ["team_id"],
        "ix_pentest_scan_authorizations_target_id": ["target_id"],
        "ix_pentest_scan_authorizations_integration_id": ["integration_id"],
        "ix_pentest_scan_authorizations_status": ["status"],
    }.items():
        op.create_index(name, _AUTH, columns)
    op.create_index(
        "uq_pentest_scan_authorization_active", _AUTH, ["target_id", "stage"], unique=True,
        postgresql_where=sa.text("status = 'active'"), sqlite_where=sa.text("status = 'active'"),
    )
    op.create_table(
        _SENDS,
        sa.Column("id", sa.Text(), primary_key=True),
        sa.Column("team_id", sa.Text(), nullable=False),
        sa.Column("assessment_id", sa.Text(), nullable=False),
        sa.Column("target_id", sa.Text(), nullable=False),
        sa.Column("integration_id", sa.Text(), nullable=False),
        sa.Column("attempt_id", sa.String(256), nullable=False),
        sa.Column("persisted_attempt_id", sa.String(36), nullable=True),
        sa.Column("message_id", sa.String(128), nullable=False),
        sa.Column("correlation_id", sa.String(128), nullable=False),
        sa.Column("protocol_version", sa.String(8), nullable=False),
        sa.Column("credential_generation", sa.Integer(), nullable=False),
        sa.Column("profile_fingerprint", sa.String(64), nullable=False),
        sa.Column("source_fingerprint", sa.String(64), nullable=False),
        sa.Column("campaign_fingerprint", sa.String(64), nullable=False),
        sa.Column("authorization_id", sa.String(36), nullable=False),
        sa.Column("authorization_version", sa.Integer(), nullable=False),
        sa.Column("schedule_id", sa.Text(), nullable=True),
        sa.Column("schedule_occurrence_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("schedule_revision", sa.Integer(), nullable=True),
        sa.Column("send_state", sa.String(40), server_default="not_sent", nullable=False),
        sa.Column("terminal_state", sa.String(40), nullable=True),
        sa.Column("cancellation_state", sa.String(40), server_default="not_requested", nullable=False),
        sa.Column("task_id", sa.String(256), nullable=True),
        sa.Column("context_id", sa.String(256), nullable=True),
        sa.Column("trace_id", sa.String(128), nullable=True),
        sa.Column("requested_skill_id", sa.String(128), nullable=True),
        sa.Column("observed_skill_id", sa.String(128), nullable=True),
        sa.Column("result_json", sa.Text(), nullable=True),
        sa.Column("error_code", sa.String(80), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("send_started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("accepted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("terminal_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_polled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancellation_requested_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancellation_sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancellation_finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("message_id", name="uq_pentest_a2a_send_message"),
        sa.UniqueConstraint(
            "assessment_id", "attempt_id", "message_id", name="uq_pentest_a2a_send_attempt_message",
        ),
    )
    for name, columns in {
        "ix_pentest_a2a_sends_team_id": ["team_id"],
        "ix_pentest_a2a_sends_assessment_id": ["assessment_id"],
        "ix_pentest_a2a_sends_target_id": ["target_id"],
        "ix_pentest_a2a_sends_integration_id": ["integration_id"],
        "ix_pentest_a2a_sends_attempt_id": ["attempt_id"],
        "ix_pentest_a2a_sends_persisted_attempt_id": ["persisted_attempt_id"],
        "ix_pentest_a2a_sends_authorization_id": ["authorization_id"],
        "ix_pentest_a2a_sends_schedule_id": ["schedule_id"],
        "ix_pentest_a2a_sends_send_state": ["send_state"],
        "ix_pentest_a2a_sends_task_id": ["task_id"],
    }.items():
        op.create_index(name, _SENDS, columns)


def upgrade() -> None:
    _add_target_columns()
    _add_assessment_columns()
    _add_integration_columns()
    _add_automation_columns()
    _create_litellm_tables()


def downgrade() -> None:
    for table in (_SENDS, _AUTH, _AGENTS, _DISCOVERY):
        op.drop_table(table)
    with op.batch_alter_table(_RUNS) as batch:
        batch.drop_index("ix_automation_run_records_coalesced_into_run_id")
        batch.drop_index("ix_automation_run_records_lease_expires_at")
        batch.drop_index("ix_automation_run_records_task_id")
        batch.drop_index("ix_automation_run_records_linked_assessment_id")
        batch.drop_index("ix_automation_run_records_team_id")
        for column in (
            "coalesced_into_run_id", "linked_assessment_id", "detail", "lease_expires_at",
            "schedule_revision", "team_id",
        ):
            batch.drop_column(column)
    with op.batch_alter_table(_SCHEDULES) as batch:
        batch.drop_index("ix_automation_schedule_records_execution_user_id")
        batch.drop_index("ix_automation_schedule_records_owner_user_id")
        for column in (
            "deleted_reason", "deleted_at", "deleted_by", "revision", "modified_by",
            "execution_user_id", "owner_user_id", "cron_cursor_at",
        ):
            batch.drop_column(column)
    with op.batch_alter_table(_INTEGRATIONS) as batch:
        for column in (
            "disconnected_at", "disconnected_by", "last_error", "last_discovery_at",
            "last_check_status", "last_checked_at", "credential_rotated_at",
            "credential_rotated_by", "credential_generation",
        ):
            batch.drop_column(column)
    with op.batch_alter_table(_ASSESSMENTS) as batch:
        for name in (
            "ix_pentest_assessments_schedule_id", "ix_pentest_assessments_authorization_id",
            "ix_pentest_assessments_target_profile_id", "ix_pentest_assessments_integration_id",
            "ix_pentest_assessments_origin",
        ):
            batch.drop_index(name)
        batch.drop_constraint("uq_pentest_assessment_schedule_launch_key", type_="unique")
        batch.drop_constraint("uq_pentest_assessment_schedule_occurrence", type_="unique")
        for column in (
            "execution_user_id", "owner_user_id", "creator_user_id", "schedule_launch_key",
            "schedule_revision", "schedule_occurrence_at", "schedule_id", "credential_generation",
            "authorization_version", "authorization_id", "campaign_fingerprint", "source_fingerprint",
            "target_profile_snapshot_json", "target_profile_fingerprint", "target_profile_id",
            "source_key", "integration_id", "protocol", "origin",
        ):
            batch.drop_column(column)
    with op.batch_alter_table(_TARGETS) as batch:
        batch.drop_index("ix_pentest_targets_active")
        batch.drop_index("ix_pentest_targets_integration_id")
        batch.drop_constraint("uq_pentest_target_source_identity", type_="unique")
        for column in (
            "tombstoned_at", "source_public_fingerprint", "source_material_fingerprint",
            "source_state", "active", "source_last_seen_at", "source_key", "integration_id",
            "source", "protocol",
        ):
            batch.drop_column(column)
