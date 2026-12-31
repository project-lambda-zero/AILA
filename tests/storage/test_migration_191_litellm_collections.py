"""Migration 191 collection, credential backfill, and preservation checks."""
from __future__ import annotations

import importlib.util
from collections.abc import Iterator
from pathlib import Path
from types import ModuleType
from typing import cast

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import Connection

from aila.storage.db_models import SecretRecord
from aila.storage.secrets import MasterKeyMaterial, MasterKeyProvider, MasterKeySecretProtector

_MIGRATION_PATH = (
    Path(__file__).parents[2] / "src" / "aila" / "alembic" / "versions" / "191_litellm_collections.py"
)
_KEY = b"migration-191-test-key-32-byte!!"


def _load_migration() -> ModuleType:
    spec = importlib.util.spec_from_file_location("migration_191_litellm_collections", _MIGRATION_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class _KeyProvider:
    def active_key(self) -> MasterKeyMaterial:
        return MasterKeyMaterial(version="v1", key_bytes=_KEY)

    def key_for_version(self, version: str) -> bytes:
        assert version == "v1"
        return _KEY


def _protector() -> MasterKeySecretProtector:
    return MasterKeySecretProtector(cast(MasterKeyProvider, _KeyProvider()))


@pytest.fixture
def connection() -> Iterator[Connection]:
    engine = sa.create_engine("sqlite+pysqlite:///:memory:")
    with engine.connect() as conn:
        metadata = sa.MetaData()
        sa.Table(
            "pentest_live_integrations", metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("team_id", sa.Text(), nullable=False),
            sa.Column("kind", sa.String(40), nullable=False),
            sa.Column("base_url", sa.Text(), nullable=False),
            sa.Column("api_key_secret_id", sa.Text(), nullable=True),
            sa.UniqueConstraint("team_id", "kind", name="uq_pentest_live_integration_team_kind"),
        )
        sa.Table(
            "pentest_attempts", metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("assessment_id", sa.Text(), nullable=False),
            sa.Column("external_id", sa.Text(), nullable=False),
            sa.Column("engine_id", sa.Text(), nullable=False),
            sa.Column("probe_id", sa.Text(), nullable=False),
            sa.Column("attempt_index", sa.Integer(), nullable=False),
            sa.UniqueConstraint(
                "assessment_id", "external_id", name="uq_pentest_attempt_assessment_external",
            ),
            sa.UniqueConstraint(
                "assessment_id", "engine_id", "probe_id", "attempt_index",
                name="uq_pentest_attempt_assessment_probe_index",
            ),
        )
        sa.Table(
            "secretrecord", metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("scope", sa.Text(), nullable=False),
            sa.Column("secret_key", sa.Text(), nullable=False),
            sa.Column("backend", sa.Text(), nullable=False),
            sa.Column("key_version", sa.Text(), nullable=False),
            sa.Column("algorithm", sa.Text(), nullable=False),
            sa.Column("nonce", sa.Text(), nullable=True),
            sa.Column("hint", sa.Text(), nullable=True),
            sa.Column("ciphertext", sa.Text(), nullable=False),
            sa.UniqueConstraint("scope", "secret_key", name="uq_secretrecord_scope_secret_key"),
        )
        sa.Table(
            "pentest_targets", metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("integration_id", sa.Text(), nullable=True),
        )
        sa.Table(
            "automation_schedule_records", metadata,
            sa.Column("id", sa.Text(), primary_key=True),
            sa.Column("target_name", sa.Text(), nullable=False),
            sa.Column("enabled", sa.Boolean(), nullable=False),
        )
        metadata.create_all(conn)
        conn.execute(sa.text(
            "INSERT INTO pentest_live_integrations (id,team_id,kind,base_url,api_key_secret_id) VALUES "
            "('integration-old','team-a','litellm','https://old.example.test','secret-old'),"
            "('integration-other','team-a','other','https://other.example.test',NULL)"
        ))
        conn.execute(sa.text(
            "INSERT INTO pentest_attempts "
            "(id,assessment_id,external_id,engine_id,probe_id,attempt_index) VALUES "
            "('attempt-old','assessment-a','external-old','engine-a','probe-a',0)"
        ))
        conn.execute(sa.text(
            "INSERT INTO pentest_targets (id,integration_id) VALUES ('target-old','integration-old')"
        ))
        conn.execute(sa.text(
            "INSERT INTO automation_schedule_records (id,target_name,enabled) VALUES "
            "('schedule-old','target-old',1)"
        ))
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


def _unique_names(connection: Connection, table: str) -> set[str | None]:
    return {constraint["name"] for constraint in sa.inspect(connection).get_unique_constraints(table)}


def _index_names(connection: Connection, table: str) -> set[str | None]:
    return {index["name"] for index in sa.inspect(connection).get_indexes(table)}


def test_upgrade_preserves_secret_encryption_and_drops_only_singleton_constraints(
    connection: Connection,
) -> None:
    protector = _protector()
    ciphertext, nonce, version, algorithm = protector.encrypt(
        scope="pentest_litellm:team-a", secret_key="virtual_key", plaintext="legacy-plaintext",
    )
    connection.execute(sa.text(
        "INSERT INTO secretrecord "
        "(id,scope,secret_key,backend,key_version,algorithm,nonce,hint,ciphertext) VALUES "
        "('secret-old','pentest_litellm:team-a','virtual_key','master-key',:version,:algorithm,"
        ":nonce,'le**',:ciphertext)"
    ), {"version": version, "algorithm": algorithm, "nonce": nonce, "ciphertext": ciphertext})
    before = connection.execute(sa.text(
        "SELECT scope,secret_key,backend,key_version,algorithm,nonce,hint,ciphertext "
        "FROM secretrecord WHERE id='secret-old'"
    )).one()
    connection.commit()

    _run(connection, "upgrade")

    assert "uq_pentest_live_integration_team_kind" not in _unique_names(
        connection, "pentest_live_integrations",
    )
    assert "uq_pentest_live_integration_nonlitellm_team_kind" in _index_names(
        connection, "pentest_live_integrations",
    )
    assert "uq_pentest_attempt_assessment_probe_index" not in _unique_names(connection, "pentest_attempts")
    assert "uq_pentest_attempt_assessment_external" in _unique_names(connection, "pentest_attempts")
    rows = connection.execute(sa.text(
        "SELECT id,credential_secret_key FROM pentest_live_integrations ORDER BY id"
    )).all()
    assert rows == [
        ("integration-old", "virtual_key"),
        ("integration-other", None),
    ]
    connection.execute(sa.text(
        "INSERT INTO pentest_live_integrations "
        "(id,team_id,kind,base_url,api_key_secret_id,credential_secret_key) VALUES "
        "('integration-new','team-a','litellm','https://old.example.test',NULL,'virtual_key:integration-new')"
    ))
    assert connection.execute(sa.text(
        "SELECT count(*) FROM pentest_live_integrations "
        "WHERE team_id='team-a' AND kind='litellm' AND base_url='https://old.example.test'"
    )).scalar_one() == 2
    with pytest.raises(sa.exc.IntegrityError):
        with connection.begin_nested():
            connection.execute(sa.text(
                "INSERT INTO pentest_live_integrations "
                "(id,team_id,kind,base_url,api_key_secret_id,credential_secret_key) VALUES "
                "('integration-other-duplicate','team-a','other','https://other.example.test',NULL,NULL)"
            ))
    connection.execute(sa.text(
        "INSERT INTO pentest_attempts "
        "(id,assessment_id,external_id,engine_id,probe_id,attempt_index) VALUES "
        "('attempt-new','assessment-a','external-new','engine-a','probe-a',0)"
    ))
    with pytest.raises(sa.exc.IntegrityError):
        with connection.begin_nested():
            connection.execute(sa.text(
                "INSERT INTO pentest_attempts "
                "(id,assessment_id,external_id,engine_id,probe_id,attempt_index) VALUES "
                "('attempt-external-duplicate','assessment-a','external-old','engine-a','probe-b',1)"
            ))

    after = connection.execute(sa.text(
        "SELECT scope,secret_key,backend,key_version,algorithm,nonce,hint,ciphertext "
        "FROM secretrecord WHERE id='secret-old'"
    )).one()
    assert after == before
    secret_row = connection.execute(sa.text("SELECT * FROM secretrecord WHERE id='secret-old'")).one()
    assert protector.decrypt(SecretRecord(**dict(secret_row._mapping))) == "legacy-plaintext"
    assert connection.execute(sa.text(
        "SELECT id,integration_id FROM pentest_targets"
    )).one() == ("target-old", "integration-old")
    assert connection.execute(sa.text(
        "SELECT id,target_name,enabled FROM automation_schedule_records"
    )).one() == ("schedule-old", "target-old", 1)


def test_downgrade_restores_constraints_without_deleting_rows(connection: Connection) -> None:
    _run(connection, "upgrade")
    _run(connection, "downgrade")

    assert "uq_pentest_live_integration_team_kind" in _unique_names(connection, "pentest_live_integrations")
    assert "uq_pentest_live_integration_nonlitellm_team_kind" not in _index_names(
        connection, "pentest_live_integrations",
    )
    assert "uq_pentest_attempt_assessment_probe_index" in _unique_names(connection, "pentest_attempts")
    assert "uq_pentest_attempt_assessment_external" in _unique_names(connection, "pentest_attempts")
    assert "credential_secret_key" not in {
        column["name"] for column in sa.inspect(connection).get_columns("pentest_live_integrations")
    }
    assert connection.execute(sa.text("SELECT count(*) FROM pentest_live_integrations")).scalar_one() == 2
    assert connection.execute(sa.text("SELECT count(*) FROM pentest_attempts")).scalar_one() == 1
    assert connection.execute(sa.text("SELECT count(*) FROM pentest_targets")).scalar_one() == 1
    assert connection.execute(sa.text("SELECT count(*) FROM automation_schedule_records")).scalar_one() == 1
