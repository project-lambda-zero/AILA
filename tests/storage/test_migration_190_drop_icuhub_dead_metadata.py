"""Executed migration and model checks for dead ICUHUB metadata columns."""
from __future__ import annotations

import importlib.util
from collections.abc import Iterator
from pathlib import Path
from types import ModuleType
from uuid import uuid4

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import Connection

from aila.storage.db_models import IcuHubConnectionMetadataRecord

_MIGRATION_PATH = (
    Path(__file__).parents[2]
    / "src"
    / "aila"
    / "alembic"
    / "versions"
    / "190_drop_icuhub_dead_metadata.py"
)
_TABLE = "icuhub_connection_metadata"
_DEAD_COLUMNS = {"enrollment_status", "configured_secrets_json"}


def _load_migration() -> ModuleType:
    spec = importlib.util.spec_from_file_location(
        "migration_190_drop_icuhub_dead_metadata", _MIGRATION_PATH
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run(connection: Connection, step: str) -> None:
    migration = _load_migration()
    operations = Operations(MigrationContext.configure(connection))
    original = migration.op
    setattr(migration, "op", operations)
    try:
        getattr(migration, step)()
    finally:
        setattr(migration, "op", original)
    connection.commit()


@pytest.fixture
def connection(pg_url: str) -> Iterator[Connection]:
    sync_url = pg_url.replace("+asyncpg", "+psycopg").replace(
        "postgresql://", "postgresql+psycopg://"
    )
    engine = sa.create_engine(sync_url)
    connection = engine.connect()
    schema = f"migration_190_{uuid4().hex}"
    try:
        connection.exec_driver_sql(f'CREATE SCHEMA "{schema}"')
        connection.exec_driver_sql(f'SET search_path TO "{schema}"')
        metadata = sa.MetaData()
        sa.Table(
            _TABLE,
            metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("status", sa.Text(), nullable=False),
            sa.Column("health_status", sa.Text(), nullable=True),
            sa.Column("allowed_operations_json", sa.Text(), nullable=True),
            sa.Column("enrollment_status", sa.Text(), nullable=True),
            sa.Column(
                "configured_secrets_json",
                sa.Text(),
                server_default=sa.text("'[]'"),
                nullable=False,
            ),
        )
        metadata.create_all(connection)
        connection.execute(
            sa.text(
                f"INSERT INTO {_TABLE} "
                "(id, status, health_status, allowed_operations_json, "
                "enrollment_status, configured_secrets_json) VALUES "
                "('connection-1', 'active', 'degraded', '[\"read_items\"]', "
                "'enrolled', '[\"legacy-secret-name\"]')"
            )
        )
        connection.commit()
        yield connection
    finally:
        connection.rollback()
        connection.exec_driver_sql(f'DROP SCHEMA "{schema}" CASCADE')
        connection.commit()
        connection.close()
        engine.dispose()


def _columns(connection: Connection) -> dict[str, sa.engine.ReflectedColumn]:
    return {
        column["name"]: column
        for column in sa.inspect(connection).get_columns(_TABLE)
    }


def test_model_excludes_dead_columns_and_retains_active_metadata() -> None:
    columns = IcuHubConnectionMetadataRecord.metadata.tables[_TABLE].columns

    assert _DEAD_COLUMNS.isdisjoint(columns)
    assert {
        "status",
        "health_status",
        "last_health_at",
        "allowed_operations_json",
        "manifest_version",
        "last_synced_at",
    } <= set(columns.keys())


def test_upgrade_drops_only_dead_columns_and_downgrade_restores_defaults(
    connection: Connection,
) -> None:
    _run(connection, "upgrade")

    assert _DEAD_COLUMNS.isdisjoint(_columns(connection))
    assert connection.execute(
        sa.text(
            f"SELECT id, status, health_status, allowed_operations_json FROM {_TABLE}"
        )
    ).one() == ("connection-1", "active", "degraded", '["read_items"]')

    _run(connection, "downgrade")

    columns = _columns(connection)
    assert columns["enrollment_status"]["nullable"] is True
    assert columns["configured_secrets_json"]["nullable"] is False
    assert columns["configured_secrets_json"]["default"] is not None
    connection.execute(
        sa.text(f"INSERT INTO {_TABLE} (id, status) VALUES ('connection-2', 'active')")
    )
    assert connection.execute(
        sa.text(
            f"SELECT id, enrollment_status, configured_secrets_json "
            f"FROM {_TABLE} ORDER BY id"
        )
    ).all() == [
        ("connection-1", None, "[]"),
        ("connection-2", None, "[]"),
    ]
    assert connection.execute(
        sa.text(f"SELECT status, health_status FROM {_TABLE} WHERE id = 'connection-1'")
    ).one() == ("active", "degraded")
