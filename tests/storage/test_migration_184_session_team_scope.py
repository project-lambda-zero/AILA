"""Migration 184: effective-team scoping for conversation sessions."""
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

from aila.storage.db_models import SessionRecord

_MIGRATION_PATH = (
    Path(__file__).parents[2]
    / "src"
    / "aila"
    / "alembic"
    / "versions"
    / "184_session_team_scope.py"
)


def _load_migration() -> ModuleType:
    spec = importlib.util.spec_from_file_location("migration_184_session_team_scope", _MIGRATION_PATH)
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
            "user_records",
            metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("team_id", sa.Text(), nullable=True),
        )
        sa.Table(
            "apikeyrecord",
            metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("team_id", sa.Text(), nullable=True),
        )
        sa.Table(
            "session_records",
            metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("user_id", sa.Text(), nullable=False),
            sa.Column("title", sa.Text(), nullable=False),
        )
        metadata.create_all(conn)
        conn.execute(
            sa.text(
                "INSERT INTO user_records (id, team_id) VALUES "
                "('user-a', 'team-a'), ('platform-admin', NULL), ('team-less', NULL)"
            )
        )
        conn.execute(
            sa.text("INSERT INTO apikeyrecord (id, team_id) VALUES ('key-b', 'team-b')")
        )
        conn.execute(
            sa.text(
                "INSERT INTO session_records (id, user_id, title) VALUES "
                "('session-a', 'user-a', 'A'), "
                "('session-platform', 'platform-admin', 'Platform'), "
                "('session-b', 'key-b', 'B'), "
                "('session-team-less', 'team-less', 'Closed'), "
                "('session-orphan', 'deleted-owner', 'Legacy')"
            )
        )
        conn.commit()
        yield conn
    engine.dispose()


def _run(connection: Connection, step: str) -> None:
    context = MigrationContext.configure(connection)
    operations = Operations(context)
    migration = _load_migration()
    original_op = migration.op
    migration.op = operations
    try:
        getattr(migration, step)()
    finally:
        migration.op = original_op
    connection.commit()


def test_model_and_upgrade_quarantine_unknown_legacy_scope(connection: Connection) -> None:
    model_column = SessionRecord.__table__.c.team_id
    assert model_column.nullable is True
    index = next(index for index in SessionRecord.__table__.indexes if index.name == "ix_sr_user_team_id")
    assert [column.name for column in index.columns] == ["user_id", "team_id"]

    _run(connection, "upgrade")

    rows = dict(
        connection.execute(sa.text("SELECT id, team_id FROM session_records")).all()
    )
    assert rows == {
        "session-a": "__legacy_scope_unknown__",
        "session-platform": "__legacy_scope_unknown__",
        "session-b": "__legacy_scope_unknown__",
        "session-team-less": "__legacy_scope_unknown__",
        "session-orphan": "__legacy_scope_unknown__",
    }
    indexes = sa.inspect(connection).get_indexes("session_records")
    migrated = next(index for index in indexes if index["name"] == "ix_sr_user_team_id")
    assert migrated["column_names"] == ["user_id", "team_id"]


def test_downgrade_drops_only_team_scope(connection: Connection) -> None:
    _run(connection, "upgrade")
    _run(connection, "downgrade")

    assert connection.execute(sa.text("SELECT count(*) FROM session_records")).scalar_one() == 5
    assert "team_id" not in {
        column["name"] for column in sa.inspect(connection).get_columns("session_records")
    }
    assert "ix_sr_user_team_id" not in {
        index["name"] for index in sa.inspect(connection).get_indexes("session_records")
    }
