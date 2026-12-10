"""175 -- add MCP call-economy telemetry to the consolidated call log.

Stores bounded redacted canonical arguments, normalized result size,
deterministic error classes, and whether a response was served from the
middleware cache.
Response bodies remain outside the audit table.

Revision ID: 175_mcp_call_economy
Revises:     174_pentest_toolchain_568
Create Date: 2026-12-02
"""
from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision: str = "175_mcp_call_economy"
down_revision: str | None = "174_pentest_toolchain_568"
branch_labels: tuple[str, ...] | None = None
depends_on: tuple[str, ...] | None = None

_TABLE = "mcp_call_log"


def upgrade() -> None:
    op.add_column(_TABLE, sa.Column("args", sa.Text(), nullable=True))
    op.add_column(_TABLE, sa.Column("result_bytes", sa.BigInteger(), nullable=True))
    op.add_column(
        _TABLE, sa.Column("error_kind", sa.String(length=64), nullable=True),
    )
    op.add_column(
        _TABLE,
        sa.Column(
            "cached", sa.Boolean(), nullable=False, server_default=sa.false(),
        ),
    )
    op.create_index("ix_mcp_call_log_error_kind", _TABLE, ["error_kind"])
    op.create_index("ix_mcp_call_log_cached", _TABLE, ["cached"])


def downgrade() -> None:
    op.drop_index("ix_mcp_call_log_cached", table_name=_TABLE)
    op.drop_index("ix_mcp_call_log_error_kind", table_name=_TABLE)
    op.drop_column(_TABLE, "cached")
    op.drop_column(_TABLE, "error_kind")
    op.drop_column(_TABLE, "result_bytes")
    op.drop_column(_TABLE, "args")
