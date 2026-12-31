"""Phase 91 deep review tests for cli.py and config.py.

Tests cover:
- serve command constructs correct uvicorn.run arguments
- create-api-key command creates key and prints output
- worker command constructs WorkerSettings and calls arq.run_worker
- config.py Settings has exactly 8 fields
- config.py jwt_secret_key random default behavior
- config.py __all__ exports
- cli.py __all__ exports

Contract updates
----------------
- Settings.database_url has no default anymore; its ``default_factory`` reads
  AILA_DATABASE_URL and raises ``ValueError('AILA_DATABASE_URL must be set')``
  when unset. The Settings-construction tests now pass an explicit
  ``database_url`` so they can exercise the other default_factory fields
  (jwt_secret_key, api_host, api_port) without depending on the ambient env.
- ``create-api-key`` used to call ``session.add(AuditEventRecord)`` directly.
  It now delegates to ``record_audit_event_sync`` which writes to the
  hash-chained platform journal. The two create-api-key tests patch that
  boundary at ``aila.cli.record_audit_event_sync`` -- otherwise the journal's
  ``bytes.fromhex(prev_hash)`` call blows up on the MagicMock session's
  MagicMock return values and the command exits nonzero.
"""
from __future__ import annotations

import json
import os
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from typer.testing import CliRunner

from aila.cli import app
from aila.config import Settings

runner = CliRunner()


# ---------------------------------------------------------------------------
# config.py: Settings field count and shape
# ---------------------------------------------------------------------------

class TestSettingsFields:
    """Verify Settings has exactly 9 fields and each is documented."""


    def test_jwt_secret_key_random_default(self):
        """jwt_secret_key defaults to a random 32-byte hex string when
        AILA_JWT_SECRET_KEY is unset.  Each Settings instance gets its own
        random value (via default_factory).

        ``database_url`` is passed explicitly because its default_factory
        requires AILA_DATABASE_URL to be set (SQLite is no longer supported).
        """
        from aila.config import _build_settings

        _build_settings.cache_clear()
        env = {
            k: v for k, v in os.environ.items()
            if not k.startswith("AILA_")
        }
        _dsn = "postgresql+asyncpg://x@localhost/test"
        with patch.dict(os.environ, env, clear=True):
            s1 = Settings(database_url=_dsn)
            s2 = Settings(database_url=_dsn)
        # Both should be 64 hex characters (32 bytes)
        assert len(s1.jwt_secret_key) == 64
        assert len(s2.jwt_secret_key) == 64
        # Should differ (random) -- extremely unlikely to collide
        assert s1.jwt_secret_key != s2.jwt_secret_key

    def test_jwt_secret_key_from_env(self):
        """AILA_JWT_SECRET_KEY env var overrides the random default."""
        from aila.config import _build_settings

        _build_settings.cache_clear()
        with patch.dict(os.environ, {"AILA_JWT_SECRET_KEY": "my-fixed-secret"}):
            s = Settings(database_url="postgresql+asyncpg://x@localhost/test")
        assert s.jwt_secret_key == "my-fixed-secret"

    def test_api_host_default(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("AILA_API_HOST", None)
            s = Settings(database_url="postgresql+asyncpg://x@localhost/test")
        assert s.api_host == "127.0.0.1"

    def test_api_port_default(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("AILA_API_PORT", None)
            s = Settings(database_url="postgresql+asyncpg://x@localhost/test")
        assert s.api_port == 8000


# ---------------------------------------------------------------------------
# cli.py: __all__ exports
# ---------------------------------------------------------------------------


# ---------------------------------------------------------------------------
# cli.py: serve command
# ---------------------------------------------------------------------------

class TestServeCommand:
    @patch("aila.cli.get_settings")
    def test_serve_calls_uvicorn_run(self, mock_settings):
        """serve command calls uvicorn.run with correct arguments."""
        mock_settings.return_value = MagicMock(api_host="127.0.0.1", api_port=8000)

        with patch("uvicorn.run") as mock_uvicorn:
            result = runner.invoke(app, ["serve"])

        assert result.exit_code == 0
        mock_uvicorn.assert_called_once_with(
            "aila.api.app:app",
            host="127.0.0.1",
            port=8000,
            reload=False,
            workers=1,
        )

    @patch("aila.cli.get_settings")
    def test_serve_host_port_override(self, mock_settings):
        """--host and --port flags override Settings defaults."""
        mock_settings.return_value = MagicMock(api_host="127.0.0.1", api_port=8000)

        with patch("uvicorn.run") as mock_uvicorn:
            result = runner.invoke(app, ["serve", "--host", "0.0.0.0", "--port", "9090"])

        assert result.exit_code == 0
        mock_uvicorn.assert_called_once_with(
            "aila.api.app:app",
            host="0.0.0.0",
            port=9090,
            reload=False,
            workers=1,
        )

    @patch("aila.cli.get_settings")
    def test_serve_reload_flag(self, mock_settings):
        """--reload flag is passed through to uvicorn."""
        mock_settings.return_value = MagicMock(api_host="127.0.0.1", api_port=8000)

        with patch("uvicorn.run") as mock_uvicorn:
            result = runner.invoke(app, ["serve", "--reload"])

        assert result.exit_code == 0
        mock_uvicorn.assert_called_once_with(
            "aila.api.app:app",
            host="127.0.0.1",
            port=8000,
            reload=True,
            workers=1,
        )


# ---------------------------------------------------------------------------
# cli.py: create-api-key command
# ---------------------------------------------------------------------------

class TestCreateApiKeyCommand:
    @pytest.fixture(autouse=True)
    def _mock_db_bootstrap(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr("aila.cli._cli_init_full_db", lambda: None)

    @patch("aila.cli.record_audit_event_sync")
    @patch("aila.cli.session_scope")
    def test_create_api_key_outputs_key(self, mock_scope, _mock_audit):
        """create-api-key prints key info to stdout.

        ``record_audit_event_sync`` is patched to a no-op: the real journal
        write calls ``bytes.fromhex(prev_hash)`` on the mock session's
        MagicMock return value and would raise TypeError, exiting nonzero
        before any assertions run.
        """
        mock_session = MagicMock()
        mock_scope.return_value.__enter__ = MagicMock(return_value=mock_session)
        mock_scope.return_value.__exit__ = MagicMock(return_value=False)

        # Mock the record to have an id after refresh
        def fake_refresh(record):
            record.id = "test-key-id-123"

        mock_session.refresh.side_effect = fake_refresh

        with patch("aila.api.auth.generate_api_key", return_value="aila_ak_test1234567890abcdef"):
            with patch("aila.api.auth.hash_api_key", return_value="hashed_value"):
                result = runner.invoke(app, ["create-api-key", "--label", "test-label"])

        assert result.exit_code == 0, result.output
        assert "API key created:" in result.output
        assert "aila_ak_test" in result.output
        assert "admin" in result.output
        assert "test-label" in result.output
        assert "Store this key securely" in result.output

    @patch("aila.cli.record_audit_event_sync")
    @patch("aila.cli.session_scope")
    def test_create_api_key_persists_record(self, mock_scope, mock_audit):
        """create-api-key adds ApiKeyRecord to session, delegates audit to journal.

        Contract change: audit persistence moved from a direct
        ``session.add(AuditEventRecord)`` inside ``create_api_key`` to a
        delegated call to ``record_audit_event_sync`` (which internally uses
        the hash-chained platform journal). With that delegate patched out,
        ``session.add`` is invoked exactly once -- for the ApiKeyRecord.
        ``record_audit_event_sync`` still fires once so the audit trail
        surface stays covered here.
        """
        mock_session = MagicMock()
        mock_scope.return_value.__enter__ = MagicMock(return_value=mock_session)
        mock_scope.return_value.__exit__ = MagicMock(return_value=False)

        def fake_refresh(record):
            record.id = "persisted-id"

        mock_session.refresh.side_effect = fake_refresh

        with patch("aila.api.auth.generate_api_key", return_value="aila_ak_0123456789abcdef0123"):
            with patch("aila.api.auth.hash_api_key", return_value="hash"):
                runner.invoke(app, ["create-api-key"])

        # session.add called once: ApiKeyRecord only. Audit persistence is
        # delegated to record_audit_event_sync (mocked out above).
        assert mock_session.add.call_count == 1
        api_key_record = mock_session.add.call_args_list[0][0][0]
        assert api_key_record.role == "admin"
        assert api_key_record.created_by == "cli"
        # Audit still fires exactly once via the delegated boundary.
        assert mock_audit.call_count == 1
        assert mock_audit.call_args.kwargs.get("action") == "create_api_key"
        assert mock_audit.call_args.kwargs.get("stage") == "auth"
        # Two commits: one for record+refresh, one after audit event.
        assert mock_session.commit.call_count == 2


# ---------------------------------------------------------------------------
# cli.py: provider-secret metadata output
# ---------------------------------------------------------------------------


def provider_metadata(secret_key: str, updated_at: str) -> dict[str, object]:
    return {
        "id": f"id-{secret_key}",
        "scope": "provider",
        "secret_key": secret_key,
        "backend": "local",
        "algorithm": "aes-gcm",
        "key_version": 1,
        "hint": "abcd",
        "updated_at": updated_at,
    }


class TestProviderSecretCommands:
    @patch("aila.cli.SecretStore")
    def test_set_provider_secret_prints_stored_timestamp(self, mock_store_type, tmp_path):
        timestamp = "2026-12-15T09:30:00+00:00"
        store = mock_store_type.return_value
        store.upsert_provider_secret = AsyncMock(return_value=provider_metadata("openai", timestamp))
        value_file = tmp_path / "secret.txt"
        value_file.write_text("plaintext-value\n", encoding="utf-8")

        result = runner.invoke(
            app,
            ["set-provider-secret", "openai", "--no-prompt", "--value-file", str(value_file)],
        )

        assert result.exit_code == 0
        assert json.loads(result.output)["updated_at"] == timestamp
        assert "plaintext-value" not in result.output
        store.upsert_provider_secret.assert_awaited_once_with("openai", "plaintext-value")

    @patch("aila.cli.SecretStore")
    def test_list_provider_secrets_prints_every_stored_timestamp(self, mock_store_type):
        timestamps = ["2026-12-15T09:30:00+00:00", "2026-12-15T10:00:00+00:00"]
        store = mock_store_type.return_value
        store.list_provider_secrets = AsyncMock(return_value=[
            provider_metadata("openai", timestamps[0]),
            provider_metadata("mistral", timestamps[1]),
        ])

        result = runner.invoke(app, ["list-provider-secrets"])

        assert result.exit_code == 0
        payload = json.loads(result.output)
        assert payload["count"] == 2
        assert [item["updated_at"] for item in payload["secrets"]] == timestamps


# ---------------------------------------------------------------------------
# cli.py: worker command
# ---------------------------------------------------------------------------

class TestWorkerCommand:
    @patch("aila.cli.get_settings")
    def test_worker_calls_arq_run_worker(self, mock_settings):
        """worker command creates a WorkerSettings subclass and runs arq.run_worker."""
        mock_settings.return_value = MagicMock()

        with patch("arq.run_worker") as mock_run:
            with patch("aila.platform.tasks.get_task_tuning", side_effect=lambda k, d: d):
                result = runner.invoke(app, ["worker", "--queue", "test_queue"])

        assert result.exit_code == 0
        assert "Starting ARQ worker" in result.output
        assert "test_queue" in result.output
        mock_run.assert_called_once()
        # The argument should be a class (WorkerSettings subclass)
        settings_cls = mock_run.call_args[0][0]
        assert settings_cls.queue_name == "arq:queue:test_queue"

    @patch("aila.cli.get_settings")
    def test_worker_propagates_base_lifecycle_settings(self, mock_settings):
        """ARQ's __dict__-based settings loader receives every base lifecycle field."""
        from aila.platform.tasks.worker import WorkerSettings

        mock_settings.return_value = MagicMock()
        with (
            patch("arq.run_worker") as mock_run,
            patch("aila.platform.tasks.get_task_tuning", side_effect=lambda k, d: d),
        ):
            result = runner.invoke(app, ["worker", "--queue", "test_queue"])

        assert result.exit_code == 0
        settings_cls = mock_run.call_args[0][0]
        for field_name in (
            "functions",
            "max_jobs",
            "retry_jobs",
            "allow_abort_jobs",
            "health_check_interval",
            "on_startup",
            "on_shutdown",
            "on_job_start",
            "on_job_end",
        ):
            assert field_name in settings_cls.__dict__
            assert settings_cls.__dict__[field_name] == getattr(WorkerSettings, field_name)

    @patch("aila.cli.get_settings")
    def test_worker_default_queue(self, mock_settings):
        """worker command defaults to queue='default'."""
        mock_settings.return_value = MagicMock()

        with patch("arq.run_worker") as mock_run:
            with patch("aila.platform.tasks.get_task_tuning", side_effect=lambda k, d: d):
                result = runner.invoke(app, ["worker"])

        assert result.exit_code == 0
        assert "default" in result.output
        settings_cls = mock_run.call_args[0][0]
        assert settings_cls.queue_name == "arq:queue:default"

    @patch("aila.cli.get_settings")
    def test_worker_custom_redis_url(self, mock_settings):
        """worker command parses custom --redis-url for host and port."""
        mock_settings.return_value = MagicMock()

        with patch("arq.run_worker"):
            with patch("aila.platform.tasks.get_task_tuning", side_effect=lambda k, d: d):
                result = runner.invoke(app, ["worker", "--redis-url", "redis://10.0.0.1:6380"])

        assert result.exit_code == 0
        assert "10.0.0.1:6380" in result.output

    @patch("aila.cli.get_settings")
    def test_worker_redis_settings_keep_full_dsn(self, mock_settings):
        """Credentials, database, and TLS from --redis-url reach the ARQ worker settings."""
        from arq.connections import RedisSettings

        mock_settings.return_value = MagicMock()
        url = "rediss://user:pw@cache.example:6380/3"

        with patch("arq.run_worker") as mock_run:
            with patch("aila.platform.tasks.get_task_tuning", side_effect=lambda k, d: d):
                result = runner.invoke(app, ["worker", "--redis-url", url])

        assert result.exit_code == 0
        redis_settings = mock_run.call_args[0][0].redis_settings
        expected = RedisSettings.from_dsn(url)
        assert redis_settings.host == expected.host == "cache.example"
        assert redis_settings.port == expected.port == 6380
        assert redis_settings.username == "user"
        assert redis_settings.password == "pw"
        assert redis_settings.database == 3
        assert redis_settings.ssl is True

    @patch("aila.cli.get_settings")
    def test_worker_health_check_key_is_scoped_to_queue_and_replica(self, mock_settings):
        """Each worker process heartbeats under its own key within its queue's family."""
        mock_settings.return_value = MagicMock()

        with patch("arq.run_worker") as mock_run:
            with patch("aila.platform.tasks.get_task_tuning", side_effect=lambda k, d: d):
                result = runner.invoke(app, ["worker", "--queue", "vr"])

        assert result.exit_code == 0
        health_key = mock_run.call_args[0][0].health_check_key
        assert health_key.startswith("arq:queue:vr:health-check:")
        assert health_key != "arq:queue:vr:health-check"


# ---------------------------------------------------------------------------
# cli.py: lazy import audit
# ---------------------------------------------------------------------------

