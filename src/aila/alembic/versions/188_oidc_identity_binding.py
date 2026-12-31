"""Namespace persisted OIDC identities by provider, issuer, and subject.

Revision ID: 188_oidc_identity_binding
Revises: 187_litellm_validation_sends
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "188_oidc_identity_binding"
down_revision: str | None = "187_litellm_validation_sends"
branch_labels = None
depends_on = None

_USERS = "user_records"
_PROVIDERS = "oidc_provider_records"
_UNIQUE = "uq_user_records_oidc_provider_issuer_sub"
_COMPLETE = "ck_user_records_oidc_identity_complete"


def _derivable_issuer(provider: object) -> str | None:
    """Return an issuer only when one legacy provider makes it unambiguous."""
    values = provider._mapping
    provider_type = values["provider_type"]
    if provider_type == "google":
        return "https://accounts.google.com"
    if provider_type == "generic" and values["issuer_url"]:
        return values["issuer_url"]
    # Microsoft supports both v1 and v2 issuer spellings, and a common
    # authority does not identify a tenant. Bind these rows from the first
    # validated token instead of guessing their issuer during migration.
    return None


def upgrade() -> None:
    op.add_column(_USERS, sa.Column("oidc_provider_id", sa.Text(), nullable=True))
    op.add_column(_USERS, sa.Column("oidc_issuer", sa.Text(), nullable=True))

    bind = op.get_bind()
    providers = bind.execute(
        sa.text(
            "SELECT id, provider_type, tenant_id, issuer_url "
            "FROM oidc_provider_records"
        )
    ).all()
    if len(providers) == 1:
        provider = providers[0]
        issuer = _derivable_issuer(provider)
        if issuer is not None:
            # Bare-subject duplicates cannot satisfy the new identity uniqueness
            # rule. Leave every member of such a group legacy and unassigned;
            # callback resolution will reject the collision explicitly.
            bind.execute(
                sa.text(
                    "UPDATE user_records "
                    "SET oidc_provider_id = :provider_id, oidc_issuer = :issuer "
                    "WHERE oidc_sub IS NOT NULL AND NOT EXISTS ("
                    "SELECT 1 FROM user_records AS other "
                    "WHERE other.oidc_sub = user_records.oidc_sub "
                    "AND other.id <> user_records.id)"
                ),
                {"provider_id": provider._mapping["id"], "issuer": issuer},
            )

    with op.batch_alter_table(_USERS) as batch:
        batch.create_unique_constraint(
            _UNIQUE,
            ["oidc_provider_id", "oidc_issuer", "oidc_sub"],
        )
        batch.create_check_constraint(
            _COMPLETE,
            "(oidc_sub IS NULL AND oidc_provider_id IS NULL AND oidc_issuer IS NULL) "
            "OR (oidc_sub IS NOT NULL AND "
            "((oidc_provider_id IS NULL AND oidc_issuer IS NULL) OR "
            "(oidc_provider_id IS NOT NULL AND oidc_issuer IS NOT NULL)))",
        )


def downgrade() -> None:
    with op.batch_alter_table(_USERS) as batch:
        batch.drop_constraint(_COMPLETE, type_="check")
        batch.drop_constraint(_UNIQUE, type_="unique")
    op.drop_column(_USERS, "oidc_issuer")
    op.drop_column(_USERS, "oidc_provider_id")
