"""Migration 189 lineage backfill and reversibility checks."""
from __future__ import annotations

import importlib.util
from collections.abc import Iterator
from pathlib import Path
from types import ModuleType

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import Connection

_MIGRATION_PATH = (
    Path(__file__).parents[2]
    / "src"
    / "aila"
    / "alembic"
    / "versions"
    / "189_session_turn_alternatives.py"
)


def _load_migration() -> ModuleType:
    spec = importlib.util.spec_from_file_location("migration_189_session_turn_alternatives", _MIGRATION_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def connection() -> Iterator[Connection]:
    engine = sa.create_engine("sqlite+pysqlite:///:memory:")
    with engine.connect() as conn:
        metadata = sa.MetaData()
        sa.Table(
            "session_records",
            metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("user_id", sa.Text(), nullable=False),
            sa.Column("team_id", sa.Text(), nullable=True),
        )
        sa.Table(
            "session_turn_records",
            metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("session_id", sa.Text(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        metadata.create_all(conn)
        conn.execute(sa.text("INSERT INTO session_records (id,user_id,team_id) VALUES ('s1','alice','team-a'),('s2','alice','team-a')"))
        conn.execute(sa.text(
            "INSERT INTO session_turn_records (id,session_id,created_at) VALUES "
            "('turn-2','s1','2026-01-02 00:00:00'),"
            "('turn-1','s1','2026-01-01 00:00:00')"
        ))
        conn.commit()
        yield conn
    engine.dispose()


def _run(connection: Connection, step: str) -> None:
    context = MigrationContext.configure(connection, opts={"render_as_batch": True})
    operations = Operations(context)
    migration = _load_migration()
    original_op = getattr(migration, "op")
    setattr(migration, "op", operations)
    try:
        getattr(migration, step)()
    finally:
        setattr(migration, "op", original_op)
    connection.commit()


def test_upgrade_backfills_chronological_lineage_and_active_leaf(connection: Connection) -> None:
    _run(connection, "upgrade")
    rows = connection.execute(sa.text(
        "SELECT id,parent_turn_id,branch_kind FROM session_turn_records ORDER BY id"
    )).all()
    assert rows == [("turn-1", None, "submit"), ("turn-2", "turn-1", "submit")]
    sessions = connection.execute(sa.text(
        "SELECT id,active_turn_id FROM session_records ORDER BY id"
    )).all()
    assert sessions == [("s1", "turn-2"), ("s2", None)]
    foreign_keys = sa.inspect(connection).get_foreign_keys("session_turn_records")
    assert any(
        set(foreign_key["constrained_columns"]) == {"parent_turn_id"}
        and foreign_key["referred_table"] == "session_turn_records"
        for foreign_key in foreign_keys
    )

    _run(connection, "downgrade")
    assert "active_turn_id" not in {
        column["name"] for column in sa.inspect(connection).get_columns("session_records")
    }
    assert {"parent_turn_id", "branch_kind"}.isdisjoint({
        column["name"] for column in sa.inspect(connection).get_columns("session_turn_records")
    })
