"""Migration 186 upgrade/backfill/downgrade checks on the prior schema surface."""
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
    Path(__file__).parents[2] / "src" / "aila" / "alembic" / "versions" / "186_litellm_agent_scanning.py"
)


def _load_migration() -> ModuleType:
    spec = importlib.util.spec_from_file_location("migration_186_litellm", _MIGRATION_PATH)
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
            "pentest_targets", metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("team_id", sa.Text(), nullable=False),
        )
        sa.Table(
            "pentest_assessments", metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("target_id", sa.Text(), nullable=False),
            sa.Column("team_id", sa.Text(), nullable=False),
        )
        sa.Table(
            "pentest_live_integrations", metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("team_id", sa.Text(), nullable=False),
            sa.Column("kind", sa.String(40), nullable=False),
        )
        sa.Table(
            "automation_schedule_records", metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("team_id", sa.Text(), nullable=True),
            sa.Column("last_run_at", sa.DateTime(timezone=True), nullable=True),
        )
        sa.Table(
            "automation_run_records", metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("schedule_id", sa.Text(), nullable=False),
            sa.Column("occurrence_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("outcome", sa.Text(), nullable=False),
            sa.Column("task_id", sa.Text(), nullable=True),
        )
        metadata.create_all(conn)
        conn.execute(sa.text("INSERT INTO pentest_targets (id,team_id) VALUES ('manual-1','team-a')"))
        conn.execute(sa.text(
            "INSERT INTO pentest_assessments (id,target_id,team_id) VALUES ('a-1','manual-1','team-a')"
        ))
        conn.execute(sa.text("INSERT INTO automation_schedule_records (id,team_id) VALUES ('s-1','team-a')"))
        conn.commit()
        yield conn
    engine.dispose()


def _run(connection: Connection, step: str) -> None:
    operations = Operations(MigrationContext.configure(connection, opts={"render_as_batch": True}))
    migration = _load_migration()
    original = migration.op
    migration.op = operations
    try:
        getattr(migration, step)()
    finally:
        migration.op = original
    connection.commit()


def test_upgrade_backfills_and_downgrade_preserves_manual_rows(connection: Connection) -> None:
    _run(connection, "upgrade")
    inspector = sa.inspect(connection)
    tables = set(inspector.get_table_names())
    assert {
        "pentest_litellm_discovery_runs", "pentest_litellm_agents",
        "pentest_scan_authorizations", "pentest_a2a_sends",
    }.issubset(tables)
    target = connection.execute(sa.text(
        "SELECT protocol,source,active,source_state FROM pentest_targets WHERE id='manual-1'"
    )).one()
    assert target == ("http", "manual", 1, "current")
    assessment = connection.execute(sa.text(
        "SELECT origin,protocol,target_profile_snapshot_json FROM pentest_assessments WHERE id='a-1'"
    )).one()
    assert assessment == ("manual", "http", "{}")
    schedule = connection.execute(sa.text(
        "SELECT revision,last_run_at,cron_cursor_at FROM automation_schedule_records WHERE id='s-1'"
    )).one()
    assert schedule == (1, None, None)
    assert "reviewed_card_json" in {column["name"] for column in inspector.get_columns("pentest_litellm_agents")}
    assert "result_json" in {column["name"] for column in inspector.get_columns("pentest_a2a_sends")}
    index_names = {index["name"] for index in inspector.get_indexes("automation_run_records")}
    assert {
        "ix_automation_run_records_task_id", "ix_automation_run_records_lease_expires_at",
        "ix_automation_run_records_coalesced_into_run_id",
    }.issubset(index_names)

    _run(connection, "downgrade")
    inspector = sa.inspect(connection)
    tables = set(inspector.get_table_names())
    assert "pentest_a2a_sends" not in tables
    assert "pentest_scan_authorizations" not in tables
    assert "source" not in {column["name"] for column in inspector.get_columns("pentest_targets")}
    assert "origin" not in {column["name"] for column in inspector.get_columns("pentest_assessments")}
    assert "cron_cursor_at" not in {
        column["name"] for column in inspector.get_columns("automation_schedule_records")
    }
    assert connection.execute(sa.text("SELECT count(*) FROM pentest_targets WHERE id='manual-1'")).scalar_one() == 1


def test_stable_source_identity_and_manual_nulls(connection: Connection) -> None:
    _run(connection, "upgrade")
    connection.execute(sa.text(
        "INSERT INTO pentest_targets (id,team_id,integration_id,source_key) VALUES "
        "('source-1','team-a','integration-a','agent-a'),('manual-2','team-a',NULL,NULL)"
    ))
    with pytest.raises(sa.exc.IntegrityError):
        with connection.begin_nested():
            connection.execute(sa.text(
                "INSERT INTO pentest_targets (id,team_id,integration_id,source_key) VALUES "
                "('source-2','team-a','integration-a','agent-a')"
            ))
    connection.execute(sa.text(
        "INSERT INTO pentest_targets (id,team_id,integration_id,source_key) VALUES "
        "('manual-3','team-a',NULL,NULL)"
    ))
    connection.commit()
    assert connection.execute(sa.text(
        "SELECT count(*) FROM pentest_targets WHERE team_id='team-a' AND integration_id IS NULL"
    )).scalar_one() == 3
