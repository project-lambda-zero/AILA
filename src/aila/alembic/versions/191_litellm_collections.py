"""Allow LiteLLM integration collections and independent per-instance credentials.

Revision ID: 191_litellm_collections
Revises: 190_drop_icuhub_dead_metadata
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "191_litellm_collections"
down_revision: str | None = "190_drop_icuhub_dead_metadata"
branch_labels = None
depends_on = None

_INTEGRATIONS = "pentest_live_integrations"
_ATTEMPTS = "pentest_attempts"
_INTEGRATION_SINGLETON = "uq_pentest_live_integration_team_kind"
_NONLITELLM_SINGLETON = "uq_pentest_live_integration_nonlitellm_team_kind"
_ATTEMPT_PROBE_INDEX = "uq_pentest_attempt_assessment_probe_index"


def upgrade() -> None:
    with op.batch_alter_table(_ATTEMPTS) as batch:
        batch.drop_constraint(_ATTEMPT_PROBE_INDEX, type_="unique")
    with op.batch_alter_table(_INTEGRATIONS) as batch:
        batch.drop_constraint(_INTEGRATION_SINGLETON, type_="unique")
        batch.add_column(sa.Column("credential_secret_key", sa.String(160), nullable=True))
    op.create_index(
        _NONLITELLM_SINGLETON,
        _INTEGRATIONS,
        ["team_id", "kind"],
        unique=True,
        postgresql_where=sa.text("kind <> 'litellm'"),
        sqlite_where=sa.text("kind <> 'litellm'"),
    )
    op.execute(
        f"UPDATE {_INTEGRATIONS} SET credential_secret_key = 'virtual_key' WHERE kind = 'litellm'"
    )


def downgrade() -> None:
    # Newly legal duplicate integrations or attempts can make constraint
    # restoration fail. Never delete rows to force a downgrade through.
    op.drop_index(_NONLITELLM_SINGLETON, table_name=_INTEGRATIONS)
    with op.batch_alter_table(_INTEGRATIONS) as batch:
        batch.create_unique_constraint(_INTEGRATION_SINGLETON, ["team_id", "kind"])
        batch.drop_column("credential_secret_key")
    with op.batch_alter_table(_ATTEMPTS) as batch:
        batch.create_unique_constraint(
            _ATTEMPT_PROBE_INDEX,
            ["assessment_id", "engine_id", "probe_id", "attempt_index"],
        )
