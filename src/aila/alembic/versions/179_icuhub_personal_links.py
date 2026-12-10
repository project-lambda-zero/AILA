"""Persist user-owned ICUHUB grant references and nonsecret connection projections.

Revision ID: 179_icuhub_personal_links
Revises: 178_llm_context_calibration
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "179_icuhub_personal_links"
down_revision: str | None = "178_llm_context_calibration"
branch_labels = None
depends_on = None

_LINKS = "icuhub_account_links"
_CONNECTIONS = "icuhub_connection_metadata"


def _enable_owner_rls(table: str) -> None:
    policy = f"{table}_owner"
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
    op.execute(
        f"""
        CREATE POLICY {policy} ON {table}
        USING (user_id = NULLIF(current_setting('app.user_id', true), ''))
        WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), ''))
        """
    )
    op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON {table} TO aila_app")


def upgrade() -> None:
    op.create_table(
        _LINKS,
        sa.Column("id", sa.Text(), primary_key=True),
        sa.Column(
            "user_id",
            sa.Text(),
            sa.ForeignKey("user_records.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("team_id", sa.Text(), nullable=True),
        sa.Column("grant_id", sa.Text(), nullable=False),
        sa.Column("icuhub_subject", sa.Text(), nullable=False),
        sa.Column("account_label", sa.Text(), nullable=True),
        sa.Column("scopes_json", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("grant_generation", sa.Integer(), nullable=False),
        sa.Column("linked_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status_reason", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("user_id", name="uq_icuhub_account_links_user"),
        sa.UniqueConstraint("grant_id", name="uq_icuhub_account_links_grant"),
        sa.CheckConstraint(
            "status IN ('active', 'reauthorization_required', 'revoked')",
            name="ck_icuhub_account_links_status",
        ),
    )
    for column in ("user_id", "team_id", "status"):
        op.create_index(f"ix_{_LINKS}_{column}", _LINKS, [column])

    op.create_table(
        _CONNECTIONS,
        sa.Column("id", sa.Text(), primary_key=True),
        sa.Column(
            "account_link_id",
            sa.Text(),
            sa.ForeignKey("icuhub_account_links.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "user_id",
            sa.Text(),
            sa.ForeignKey("user_records.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("connection_id", sa.Text(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("slug", sa.Text(), nullable=False),
        sa.Column("display_name", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("allowed_operations_json", sa.Text(), nullable=True),
        sa.Column("manifest_version", sa.Text(), nullable=True),
        sa.Column("health_status", sa.Text(), nullable=True),
        sa.Column("last_health_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("enrollment_status", sa.Text(), nullable=True),
        sa.Column("configured_secrets_json", sa.Text(), nullable=False),
        sa.Column("last_synced_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "account_link_id", "connection_id", name="uq_icuhub_connection_account_connection"
        ),
        sa.UniqueConstraint(
            "user_id", "connection_id", name="uq_icuhub_connection_user_connection"
        ),
    )
    for column in ("account_link_id", "user_id", "connection_id"):
        op.create_index(f"ix_{_CONNECTIONS}_{column}", _CONNECTIONS, [column])

    _enable_owner_rls(_LINKS)
    _enable_owner_rls(_CONNECTIONS)


def downgrade() -> None:
    op.drop_table(_CONNECTIONS)
    op.drop_table(_LINKS)
