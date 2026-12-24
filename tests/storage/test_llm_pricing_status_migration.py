"""Executed coverage for nullable LLM pricing attribution."""
from __future__ import annotations

import importlib.util
from pathlib import Path
from types import ModuleType

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

_MIGRATION_PATH = (
    Path(__file__).resolve().parents[2]
    / "src"
    / "aila"
    / "alembic"
    / "versions"
    / "182_llm_pricing_status.py"
)


def _load_migration() -> ModuleType:
    spec = importlib.util.spec_from_file_location("migration_182", _MIGRATION_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run(connection: sa.Connection, step: str) -> None:
    context = MigrationContext.configure(connection)
    with Operations.context(context):
        getattr(_load_migration(), step)()
    connection.commit()


def test_upgrade_preserves_legacy_unknown_and_downgrade_removes_status() -> None:
    engine = sa.create_engine("sqlite+pysqlite:///:memory:")
    try:
        with engine.connect() as connection:
            connection.exec_driver_sql(
                "CREATE TABLE llm_cost_records ("
                "id TEXT PRIMARY KEY, cost_usd DOUBLE PRECISION NOT NULL)"
            )
            connection.exec_driver_sql(
                "INSERT INTO llm_cost_records (id, cost_usd) VALUES ('legacy', 0.0)"
            )
            connection.exec_driver_sql(
                "INSERT INTO llm_cost_records (id, cost_usd) VALUES ('legacy-positive', 42.5)"
            )
            _run(connection, "upgrade")

            columns = {
                column["name"]: column
                for column in sa.inspect(connection).get_columns("llm_cost_records")
            }
            assert columns["pricing_status"]["nullable"] is True
            assert connection.exec_driver_sql(
                "SELECT cost_usd, pricing_status FROM llm_cost_records WHERE id = 'legacy'"
            ).one() == (0.0, None)
            assert connection.exec_driver_sql(
                "SELECT cost_usd, pricing_status FROM llm_cost_records WHERE id = 'legacy-positive'"
            ).one() == (42.5, None)

            _run(connection, "downgrade")
            remaining = sa.inspect(connection).get_columns("llm_cost_records")
            assert {column["name"] for column in remaining} == {"id", "cost_usd"}
            assert connection.exec_driver_sql(
                "SELECT cost_usd FROM llm_cost_records WHERE id = 'legacy'"
            ).scalar_one() == 0.0
    finally:
        engine.dispose()
