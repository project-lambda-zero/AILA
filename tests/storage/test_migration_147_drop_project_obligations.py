"""Executed schema and graph checks for obligation-column migration 147."""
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
from alembic.script import ScriptDirectory
from sqlalchemy import Connection

_MIGRATION_PATH = (
    Path(__file__).parents[2]
    / "src"
    / "aila"
    / "alembic"
    / "versions"
    / "147_drop_project_obligations.py"
)
_TABLES = ("vr_projects", "malware_projects", "malware_findings")


def _load_migration() -> ModuleType:
    spec = importlib.util.spec_from_file_location("migration_147", _MIGRATION_PATH)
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


def _create_tables(connection: Connection, tables: tuple[str, ...]) -> None:
    metadata = sa.MetaData()
    for table in tables:
        sa.Table(
            table,
            metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column(
                "obligations_json",
                sa.Text(),
                nullable=False,
                server_default=sa.text("'{}'"),
            ),
            sa.Column("retained", sa.Text(), nullable=False),
        )
    metadata.create_all(connection)
    for table in tables:
        connection.execute(
            sa.text(
                f"INSERT INTO {table} (id, obligations_json, retained) "
                "VALUES ('row-1', '{\"owner\":\"legacy\"}', 'kept')"
            )
        )


@pytest.fixture
def connection(pg_url: str) -> Iterator[Connection]:
    sync_url = pg_url.replace("+asyncpg", "+psycopg").replace(
        "postgresql://", "postgresql+psycopg://"
    )
    engine = sa.create_engine(sync_url)
    with engine.connect() as conn:
        transaction = conn.begin()
        schema = f"migration_147_{uuid4().hex}"
        conn.execute(sa.text(f'CREATE SCHEMA "{schema}"'))
        conn.execute(sa.text(f'SET LOCAL search_path TO "{schema}"'))
        try:
            yield conn
        finally:
            transaction.rollback()
    engine.dispose()


def test_revision_147_uses_short_id_without_adding_a_head() -> None:
    scripts = ScriptDirectory(str(_MIGRATION_PATH.parent.parent))

    revision = scripts.get_revision("147_drop_project_obligations")
    assert revision is not None
    assert revision.down_revision == "146_drop_vr_finding_nday_columns"
    assert len(revision.revision) <= 32
    revisions = {item.revision for item in scripts.walk_revisions()}
    assert "147_drop_project_obligations_json" not in revisions
    assert scripts.get_current_head() == "190_drop_icuhub_dead_metadata"


def test_upgrade_drops_obligations_and_downgrade_restores_schema_and_data(
    connection: Connection,
) -> None:
    _create_tables(connection, _TABLES)

    _run(connection, "upgrade")

    inspector = sa.inspect(connection)
    for table in _TABLES:
        columns = {column["name"] for column in inspector.get_columns(table)}
        assert columns == {"id", "retained"}
        row = connection.execute(
            sa.text(f"SELECT id, retained FROM {table}")
        ).one()
        assert row == ("row-1", "kept")

    _run(connection, "downgrade")

    inspector = sa.inspect(connection)
    for table in _TABLES:
        columns = {column["name"]: column for column in inspector.get_columns(table)}
        assert set(columns) == {"id", "obligations_json", "retained"}
        restored = columns["obligations_json"]
        assert isinstance(restored["type"], sa.Text)
        assert restored["nullable"] is False
        assert restored["default"] is not None
        connection.execute(
            sa.text(
                f"INSERT INTO {table} (id, retained) VALUES ('row-2', 'also-kept')"
            )
        )
        rows = connection.execute(
            sa.text(
                f"SELECT id, obligations_json, retained FROM {table} ORDER BY id"
            )
        ).all()
        assert rows == [
            ("row-1", "{}", "kept"),
            ("row-2", "{}", "also-kept"),
        ]


def test_migration_ignores_absent_legacy_tables(connection: Connection) -> None:
    _create_tables(connection, ("malware_projects",))

    _run(connection, "upgrade")
    assert "obligations_json" not in {
        column["name"]
        for column in sa.inspect(connection).get_columns("malware_projects")
    }
    assert set(sa.inspect(connection).get_table_names()) == {"malware_projects"}

    _run(connection, "downgrade")
    assert "obligations_json" in {
        column["name"]
        for column in sa.inspect(connection).get_columns("malware_projects")
    }
    assert set(sa.inspect(connection).get_table_names()) == {"malware_projects"}
