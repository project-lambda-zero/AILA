"""176 -- add content signatures to every investigation-outcome table.

Outcome projections and canonical submits deduplicate equivalent content per
investigation, branch, and kind under the existing parent-row write lock. The
scoped lookup index permits the same content in a later reset generation and
leaves legacy NULL signatures unchanged. The template scaffold is included
when its optional tables exist and skipped on production databases without it.

Revision ID: 176_outcome_content_signature
Revises: 175_mcp_call_economy
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "176_outcome_content_signature"
down_revision: str | None = "175_mcp_call_economy"
branch_labels: tuple[str, ...] | None = None
depends_on: tuple[str, ...] | None = None

_TABLES = (
    "vr_investigation_outcomes",
    "malware_investigation_outcomes",
    "template_investigation_outcomes",
    "forensics_investigation_outcomes",
)


def _index_name(table: str) -> str:
    module = table.removesuffix("_investigation_outcomes")
    return f"ix_{module}_outcome_content_signature"


def _table_exists(table: str) -> bool:
    return op.get_bind().execute(
        sa.text("SELECT to_regclass(:table_name)"),
        {"table_name": table},
    ).scalar() is not None


def upgrade() -> None:
    for table in _TABLES:
        if not _table_exists(table):
            continue
        op.execute(sa.text(
            f"ALTER TABLE {table} "
            "ADD COLUMN IF NOT EXISTS content_signature VARCHAR(64)",
        ))
        op.execute(sa.text(
            f"CREATE INDEX IF NOT EXISTS {_index_name(table)} "
            f"ON {table} "
            "(investigation_id, branch_id, outcome_kind, content_signature)",
        ))


def downgrade() -> None:
    for table in _TABLES:
        if not _table_exists(table):
            continue
        op.execute(sa.text(f"DROP INDEX IF EXISTS {_index_name(table)}"))
        op.execute(sa.text(
            f"ALTER TABLE {table} DROP COLUMN IF EXISTS content_signature",
        ))
