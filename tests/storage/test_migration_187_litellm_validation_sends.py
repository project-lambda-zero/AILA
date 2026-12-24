"""Migration 187 validation-send nullability, index, and downgrade checks."""
from __future__ import annotations

import importlib.util
from pathlib import Path
from types import ModuleType

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import Connection

_MIGRATION_PATH = (
    Path(__file__).parents[2] / "src" / "aila" / "alembic" / "versions" / "187_litellm_validation_sends.py"
)


def _load_migration() -> ModuleType:
    spec = importlib.util.spec_from_file_location("migration_187_litellm", _MIGRATION_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run(connection: Connection, step: str) -> None:
    operations = Operations(MigrationContext.configure(connection, opts={"render_as_batch": True}))
    migration = _load_migration()
    original = migration.op
    setattr(migration, "op", operations)
    try:
        getattr(migration, step)()
    finally:
        setattr(migration, "op", original)
    connection.commit()


def test_validation_send_upgrade_and_downgrade() -> None:
    engine = sa.create_engine("sqlite+pysqlite:///:memory:")
    with engine.connect() as connection:
        metadata = sa.MetaData()
        sa.Table(
            "pentest_a2a_sends",
            metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("assessment_id", sa.Text(), nullable=False),
            sa.Column("campaign_fingerprint", sa.String(64), nullable=False),
        )
        metadata.create_all(connection)
        connection.execute(sa.text(
            "INSERT INTO pentest_a2a_sends (id, assessment_id, campaign_fingerprint) "
            "VALUES ('assessment-send', 'assessment-1', 'campaign-1')"
        ))
        _run(connection, "upgrade")

        columns = {row[1]: row for row in connection.execute(sa.text("PRAGMA table_info(pentest_a2a_sends)"))}
        assert "validation_id" in columns
        assert columns["assessment_id"][3] == 0
        assert columns["campaign_fingerprint"][3] == 0
        indexes = {row[1] for row in connection.execute(sa.text("PRAGMA index_list(pentest_a2a_sends)"))}
        assert "ix_pentest_a2a_sends_validation_id" in indexes
        connection.execute(sa.text(
            "INSERT INTO pentest_a2a_sends (id, assessment_id, validation_id, campaign_fingerprint) "
            "VALUES ('validation-send', NULL, 'validation-1', NULL)"
        ))

        _run(connection, "downgrade")
        remaining = {
            row[0]
            for row in connection.execute(sa.text("SELECT id FROM pentest_a2a_sends"))
        }
        assert remaining == {"assessment-send"}
        columns = {row[1]: row for row in connection.execute(sa.text("PRAGMA table_info(pentest_a2a_sends)"))}
        assert "validation_id" not in columns
        assert columns["assessment_id"][3] == 1
        assert columns["campaign_fingerprint"][3] == 1
    engine.dispose()
