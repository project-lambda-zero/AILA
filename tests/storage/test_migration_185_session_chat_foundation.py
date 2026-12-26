"""Migration 185 backfill and reversibility checks on a minimal prior schema."""
from __future__ import annotations

import importlib.util
import json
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
    / "185_session_chat_foundation.py"
)


def _load_migration() -> ModuleType:
    spec = importlib.util.spec_from_file_location("migration_185_session_chat_foundation", _MIGRATION_PATH)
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
            sa.Column("title", sa.Text(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        sa.Table(
            "session_message_records",
            metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("session_id", sa.Text(), nullable=False),
            sa.Column("role", sa.Text(), nullable=False),
            sa.Column("content", sa.Text(), nullable=False),
            sa.Column("run_id", sa.Text(), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        sa.Table(
            "session_operation_records",
            metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("session_id", sa.Text(), nullable=False),
        )
        sa.Table(
            "platform_event_streams",
            metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("team_id", sa.Text(), nullable=True),
            sa.Column("module_id", sa.Text(), nullable=False),
            sa.Column("last_sequence", sa.BigInteger(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        sa.Table(
            "platform_event_outbox",
            metadata,
            sa.Column("event_id", sa.Text(), primary_key=True),
            sa.Column("stream_id", sa.Text(), nullable=False),
        )
        metadata.create_all(conn)
        conn.execute(
            sa.text(
                "INSERT INTO session_records (id,user_id,team_id,title,created_at) VALUES "
                "('s1','alice','team-a','One',CURRENT_TIMESTAMP),"
                "('s2','admin',NULL,'Two',CURRENT_TIMESTAMP)"
            )
        )
        conn.execute(
            sa.text(
                "INSERT INTO session_message_records (id,session_id,role,content,created_at) VALUES "
                "('m1','s1','user','legacy text',CURRENT_TIMESTAMP)"
            )
        )
        conn.commit()
        yield conn
    engine.dispose()


def _run(connection: Connection, step: str) -> None:
    context = MigrationContext.configure(connection, opts={"render_as_batch": True})
    operations = Operations(context)
    migration = _load_migration()
    original_op = migration.op
    migration.op = operations
    try:
        getattr(migration, step)()
    finally:
        migration.op = original_op
    connection.commit()


def test_upgrade_backfills_parts_and_streams_then_downgrade_restores(connection: Connection) -> None:
    _run(connection, "upgrade")
    streams = connection.execute(
        sa.text("SELECT id,team_id,module_id,last_sequence FROM platform_event_streams ORDER BY id")
    ).all()
    assert streams == [
        ("session:s1", "team-a", "__platform__", 0),
        ("session:s2", None, "__platform__", 0),
    ]
    raw_parts = connection.execute(
        sa.text("SELECT parts_json FROM session_message_records WHERE id='m1'")
    ).scalar_one()
    assert json.loads(raw_parts) == [{"type": "text", "text": "legacy text"}]
    index = next(
        item
        for item in sa.inspect(connection).get_indexes("session_turn_records")
        if item["name"] == "uq_str_active_session"
    )
    assert index["unique"] == 1

    _run(connection, "downgrade")
    assert connection.execute(sa.text("SELECT count(*) FROM platform_event_streams")).scalar_one() == 0
    assert connection.execute(sa.text("SELECT content FROM session_message_records WHERE id='m1'")).scalar_one() == "legacy text"
    tables = set(sa.inspect(connection).get_table_names())
    assert "session_turn_records" not in tables
    assert "session_attachment_records" not in tables
    assert "parts_json" not in {
        column["name"] for column in sa.inspect(connection).get_columns("session_message_records")
    }
