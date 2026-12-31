"""Executed legacy-data checks for OIDC identity migration 188."""
from __future__ import annotations

import importlib.util
from pathlib import Path
from types import ModuleType

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy.exc import IntegrityError

_MIGRATION_PATH = (
    Path(__file__).resolve().parents[2]
    / "src"
    / "aila"
    / "alembic"
    / "versions"
    / "188_oidc_identity_binding.py"
)


def _load_migration() -> ModuleType:
    spec = importlib.util.spec_from_file_location("migration_188", _MIGRATION_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run(connection: sa.Connection, step: str) -> None:
    context = MigrationContext.configure(connection)
    with Operations.context(context):
        getattr(_load_migration(), step)()
    connection.commit()


def _legacy_schema(connection: sa.Connection) -> None:
    connection.exec_driver_sql(
        "CREATE TABLE user_records ("
        "id TEXT PRIMARY KEY, username TEXT NOT NULL, oidc_sub TEXT)"
    )
    connection.exec_driver_sql(
        "CREATE TABLE oidc_provider_records ("
        "id TEXT PRIMARY KEY, provider_type TEXT NOT NULL, "
        "tenant_id TEXT, issuer_url TEXT)"
    )
    connection.exec_driver_sql(
        "CREATE INDEX ix_user_records_oidc_sub ON user_records (oidc_sub)"
    )


def _add_provider(
    connection: sa.Connection,
    provider_id: str,
    *,
    provider_type: str = "microsoft",
    tenant: str | None = None,
    issuer: str | None = None,
) -> None:
    connection.exec_driver_sql(
        "INSERT INTO oidc_provider_records "
        "(id, provider_type, tenant_id, issuer_url) "
        "VALUES (?, ?, ?, ?)",
        (provider_id, provider_type, tenant, issuer),
    )


def _add_user(connection: sa.Connection, user_id: str, subject: str | None) -> None:
    connection.exec_driver_sql(
        "INSERT INTO user_records (id, username, oidc_sub) VALUES (?, ?, ?)",
        (user_id, f"user-{user_id}", subject),
    )


def test_upgrade_backfills_only_unambiguous_single_provider_identities() -> None:
    engine = sa.create_engine("sqlite+pysqlite:///:memory:")
    try:
        with engine.connect() as connection:
            _legacy_schema(connection)
            _add_provider(
                connection,
                "provider-only",
                provider_type="generic",
                issuer="https://tenant.example.com/",
            )
            _add_user(connection, "unique", "subject-unique")
            _add_user(connection, "duplicate-a", "subject-duplicate")
            _add_user(connection, "duplicate-b", "subject-duplicate")
            _add_user(connection, "local", None)
            connection.commit()

            _run(connection, "upgrade")

            unique = connection.exec_driver_sql(
                "SELECT oidc_provider_id, oidc_issuer FROM user_records "
                "WHERE id = 'unique'"
            ).one()
            assert tuple(unique) == (
                "provider-only",
                "https://tenant.example.com/",
            )
            duplicates = connection.exec_driver_sql(
                "SELECT oidc_provider_id, oidc_issuer FROM user_records "
                "WHERE id IN ('duplicate-a', 'duplicate-b')"
            ).all()
            assert duplicates == [(None, None), (None, None)]
            assert connection.exec_driver_sql(
                "SELECT oidc_provider_id, oidc_issuer, oidc_sub "
                "FROM user_records WHERE id = 'local'"
            ).one() == (None, None, None)

            with pytest.raises(IntegrityError):
                connection.exec_driver_sql(
                    "INSERT INTO user_records "
                    "(id, username, oidc_sub, oidc_provider_id, oidc_issuer) "
                    "VALUES ('duplicate-bound', 'duplicate-bound', 'subject-unique', "
                    "'provider-only', "
                    "'https://tenant.example.com/')"
                )
            connection.rollback()

            # NULL provider/issuer markers intentionally keep ambiguous legacy
            # duplicates representable instead of merging or rejecting upgrade.
            _add_user(connection, "duplicate-c", "subject-duplicate")
            connection.commit()
            assert connection.exec_driver_sql(
                "SELECT COUNT(*) FROM user_records WHERE oidc_sub = 'subject-duplicate'"
            ).scalar_one() == 3
    finally:
        engine.dispose()


def test_multiple_providers_remain_unassigned_and_downgrade_preserves_rows() -> None:
    engine = sa.create_engine("sqlite+pysqlite:///:memory:")
    try:
        with engine.connect() as connection:
            _legacy_schema(connection)
            _add_provider(connection, "provider-a", tenant="tenant-a")
            _add_provider(connection, "provider-b", tenant="tenant-b")
            _add_user(connection, "legacy", "shared-subject")
            connection.commit()

            _run(connection, "upgrade")

            assert connection.exec_driver_sql(
                "SELECT oidc_provider_id, oidc_issuer FROM user_records WHERE id = 'legacy'"
            ).one() == (None, None)
            constraints = sa.inspect(connection).get_check_constraints("user_records")
            assert "ck_user_records_oidc_identity_complete" in {
                constraint["name"] for constraint in constraints
            }
            unique = sa.inspect(connection).get_unique_constraints("user_records")
            assert "uq_user_records_oidc_provider_issuer_sub" in {
                constraint["name"] for constraint in unique
            }

            _run(connection, "downgrade")
            assert connection.exec_driver_sql(
                "SELECT id, username, oidc_sub FROM user_records"
            ).one() == ("legacy", "user-legacy", "shared-subject")
            assert {
                column["name"] for column in sa.inspect(connection).get_columns("user_records")
            } == {"id", "username", "oidc_sub"}
    finally:
        engine.dispose()
