"""Executed upgrade/downgrade coverage for personal execution identity."""
from __future__ import annotations

import importlib.util
import os
from collections.abc import Iterator
from pathlib import Path
from types import ModuleType
from uuid import uuid4

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

_TEST_DB_URL = os.environ.get(
    "AILA_TEST_DATABASE_URL",
    "postgresql+asyncpg://postgres:admin@localhost:5432/aila_test",
)
_MIGRATION_PATH = (
    Path(__file__).resolve().parents[2]
    / "src"
    / "aila"
    / "alembic"
    / "versions"
    / "180_icuhub_execution_identity.py"
)
_TASK_TABLE = "taskrecord"
_SCHEDULE_TABLE = "automation_schedule_records"
_TASK_IDENTITY_COLUMNS = {
    "owner_user_id",
    "execution_user_id",
    "icuhub_grant_id",
}
_FORBIDDEN_NAME_PARTS = ("token", "secret", "credential", "vendor")


def _sync_url() -> str:
    return _TEST_DB_URL.replace("+asyncpg", "+psycopg").replace(
        "postgresql://", "postgresql+psycopg://"
    )


def _load_migration() -> ModuleType:
    spec = importlib.util.spec_from_file_location("migration_180", _MIGRATION_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run(connection: sa.Connection, step: str) -> None:
    context = MigrationContext.configure(connection)
    with Operations.context(context):
        getattr(_load_migration(), step)()
    connection.commit()


def _seed_legacy_rows(connection: sa.Connection) -> None:
    connection.exec_driver_sql(
        "INSERT INTO taskrecord (id, user_id, team_id, status) "
        "VALUES ('legacy-task', 'legacy-user', 'team-a', 'succeeded')"
    )
    connection.exec_driver_sql(
        "INSERT INTO automation_schedule_records (id, created_by, team_id) "
        "VALUES ('legacy-schedule', 'legacy-user', 'team-a')"
    )
    connection.commit()


def _columns(connection: sa.Connection, table: str) -> dict[str, dict[str, object]]:
    return {
        column["name"]: column
        for column in sa.inspect(connection).get_columns(table)
    }


def _indexes(connection: sa.Connection, table: str) -> set[str]:
    return {
        index["name"]
        for index in sa.inspect(connection).get_indexes(table)
    }


@pytest.fixture
def conn() -> Iterator[sa.Connection]:
    """Build only the pre-180 tables in a disposable PostgreSQL schema."""
    engine = sa.create_engine(_sync_url())
    schema = f"mig180_{uuid4().hex}"
    connection = engine.connect()
    try:
        connection.exec_driver_sql(f"CREATE SCHEMA {schema}")
        connection.exec_driver_sql(f"SET search_path TO {schema}")
        connection.exec_driver_sql(
            "CREATE TABLE taskrecord ("
            "id VARCHAR PRIMARY KEY, user_id VARCHAR NOT NULL, "
            "team_id VARCHAR, status VARCHAR NOT NULL)"
        )
        connection.exec_driver_sql(
            "CREATE TABLE automation_schedule_records ("
            "id VARCHAR PRIMARY KEY, created_by VARCHAR NOT NULL, "
            "team_id VARCHAR NOT NULL)"
        )
        yield connection
    finally:
        connection.rollback()
        connection.exec_driver_sql(f"DROP SCHEMA {schema} CASCADE")
        connection.commit()
        connection.close()
        engine.dispose()


def test_upgrade_adds_nullable_secret_free_columns_and_preserves_rows(
    conn: sa.Connection,
) -> None:
    _seed_legacy_rows(conn)
    _run(conn, "upgrade")

    task_columns = _columns(conn, _TASK_TABLE)
    schedule_columns = _columns(conn, _SCHEDULE_TABLE)
    assert _TASK_IDENTITY_COLUMNS <= task_columns.keys()
    assert "icuhub_grant_id" in schedule_columns

    for name in _TASK_IDENTITY_COLUMNS:
        assert task_columns[name]["nullable"] is True
        assert isinstance(task_columns[name]["type"], sa.Text)
    assert schedule_columns["icuhub_grant_id"]["nullable"] is True
    assert isinstance(schedule_columns["icuhub_grant_id"]["type"], sa.Text)

    for columns in (task_columns, schedule_columns):
        assert not {
            name
            for name in columns
            if any(part in name for part in _FORBIDDEN_NAME_PARTS)
        }

    assert {
        f"ix_{_TASK_TABLE}_{name}" for name in _TASK_IDENTITY_COLUMNS
    } <= _indexes(conn, _TASK_TABLE)
    assert f"ix_{_SCHEDULE_TABLE}_icuhub_grant_id" in _indexes(
        conn, _SCHEDULE_TABLE
    )

    legacy = conn.exec_driver_sql(
        "SELECT owner_user_id, execution_user_id, icuhub_grant_id "
        "FROM taskrecord WHERE id = 'legacy-task'"
    ).one()
    assert tuple(legacy) == (None, None, None)

    # Omitting every new column must remain valid for historical/system work.
    conn.exec_driver_sql(
        "INSERT INTO taskrecord (id, user_id, team_id, status) "
        "VALUES ('system-task', 'system', NULL, 'queued')"
    )
    conn.exec_driver_sql(
        "INSERT INTO automation_schedule_records (id, created_by, team_id) "
        "VALUES ('unrelated-schedule', 'api-key', 'team-a')"
    )
    conn.exec_driver_sql(
        "INSERT INTO taskrecord (id, user_id, team_id, status, "
        "owner_user_id, execution_user_id, icuhub_grant_id) "
        "VALUES ('personal-task', 'executor', 'team-a', 'queued', "
        "'owner', 'executor', 'opaque-grant')"
    )
    conn.commit()
    assert conn.exec_driver_sql(
        "SELECT owner_user_id FROM taskrecord WHERE id = 'system-task'"
    ).scalar_one() is None
    assert conn.exec_driver_sql(
        "SELECT icuhub_grant_id FROM automation_schedule_records "
        "WHERE id = 'unrelated-schedule'"
    ).scalar_one() is None
    assert conn.exec_driver_sql(
        "SELECT owner_user_id, execution_user_id, icuhub_grant_id "
        "FROM taskrecord WHERE id = 'personal-task'"
    ).one() == ("owner", "executor", "opaque-grant")


def test_downgrade_removes_only_identity_columns_and_round_trips(
    conn: sa.Connection,
) -> None:
    _seed_legacy_rows(conn)
    _run(conn, "upgrade")
    _run(conn, "downgrade")

    task_columns = _columns(conn, _TASK_TABLE)
    schedule_columns = _columns(conn, _SCHEDULE_TABLE)
    assert _TASK_IDENTITY_COLUMNS.isdisjoint(task_columns)
    assert "icuhub_grant_id" not in schedule_columns
    assert not {
        f"ix_{_TASK_TABLE}_{name}" for name in _TASK_IDENTITY_COLUMNS
    } & _indexes(conn, _TASK_TABLE)
    assert f"ix_{_SCHEDULE_TABLE}_icuhub_grant_id" not in _indexes(
        conn, _SCHEDULE_TABLE
    )
    assert conn.exec_driver_sql(
        "SELECT user_id, team_id, status FROM taskrecord WHERE id = 'legacy-task'"
    ).one() == ("legacy-user", "team-a", "succeeded")
    assert conn.exec_driver_sql(
        "SELECT created_by, team_id FROM automation_schedule_records "
        "WHERE id = 'legacy-schedule'"
    ).one() == ("legacy-user", "team-a")

    _run(conn, "upgrade")
    assert _TASK_IDENTITY_COLUMNS <= _columns(conn, _TASK_TABLE).keys()
    assert "icuhub_grant_id" in _columns(conn, _SCHEDULE_TABLE)
    assert conn.exec_driver_sql(
        "SELECT owner_user_id FROM taskrecord WHERE id = 'legacy-task'"
    ).scalar_one() is None
