"""Static contract for the opt-in AILA + ICUHUB Compose deployment."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import yaml

REPO_ROOT = Path(__file__).resolve().parents[1]
UTILITIES = REPO_ROOT / "infra" / "utilities"
BASE_COMPOSE = UTILITIES / "docker-compose.full.yml"
OVERLAY_COMPOSE = UTILITIES / "docker-compose.full.icuhub.yml"
INIT_SCRIPT = UTILITIES / "icuhub-postgres-init" / "01-runtime-role.sh"
ICUHUB_SERVICES = {"icuhub-postgres", "icuhub-migrate", "icuhub-api", "icuhub-worker"}
PIN = "a850ad9dbdac6931ab3faab5b3e523f568008ded"
APP_PASSWORD = "${ICUHUB_APP_DB_PASSWORD:?set ICUHUB_APP_DB_PASSWORD to a URL-safe password}"
MIGRATION_PASSWORD = (
    "${ICUHUB_MIGRATION_DB_PASSWORD:?set ICUHUB_MIGRATION_DB_PASSWORD to a URL-safe password}"
)
RUNTIME_URL = f"postgresql+asyncpg://icuhub_app:{APP_PASSWORD}@icuhub-postgres:5432/icuhub"
MIGRATION_URL = (
    f"postgresql+asyncpg://icuhub_migration:{MIGRATION_PASSWORD}@icuhub-postgres:5432/icuhub"
)
KEK_MOUNT = {
    "type": "bind",
    "source": "${ICUHUB_KEK_HOST_FILE:?set ICUHUB_KEK_HOST_FILE to the operator-held KEK file}",
    "target": "/run/icuhub/kek",
    "read_only": True,
    "bind": {"create_host_path": False},
}
SIGNING_KEY_MOUNT = {
    "type": "bind",
    "source": (
        "${ICUHUB_CONSUMER_OAUTH_SIGNING_KEY_HOST_FILE:?set "
        "ICUHUB_CONSUMER_OAUTH_SIGNING_KEY_HOST_FILE to the consumer signing key}"
    ),
    "target": "/run/icuhub/consumer-signing-key",
    "read_only": True,
    "bind": {"create_host_path": False},
}
CLIENT_SECRET_MOUNT = {
    "type": "bind",
    "source": (
        "${ICUHUB_CONSUMER_OAUTH_CLIENT_SECRET_HOST_FILE:?set "
        "ICUHUB_CONSUMER_OAUTH_CLIENT_SECRET_HOST_FILE to the consumer client-secret file}"
    ),
    "target": "/run/icuhub/consumer-client-secret",
    "read_only": True,
    "bind": {"create_host_path": False},
}


def _compose(path: Path) -> dict[str, Any]:
    document = yaml.safe_load(path.read_text(encoding="utf-8"))
    assert isinstance(document, dict)
    return document


def _service(name: str) -> dict[str, Any]:
    return _compose(OVERLAY_COMPOSE)["services"][name]


def test_aila_only_base_has_no_icuhub_configuration() -> None:
    assert "icuhub" not in BASE_COMPOSE.read_text(encoding="utf-8").lower()


def test_overlay_adds_exactly_the_four_icuhub_services() -> None:
    overlay = _compose(OVERLAY_COMPOSE)

    assert overlay["name"] == "aila-full"
    assert set(overlay["services"]) == ICUHUB_SERVICES
    assert set(overlay["volumes"]) == {"icuhub_postgres_data"}
    assert overlay["volumes"]["icuhub_postgres_data"] == {"name": "icuhub_postgres_data"}


def test_runtime_workloads_use_the_pinned_image_and_build_context() -> None:
    for name in ("icuhub-migrate", "icuhub-api", "icuhub-worker"):
        service = _service(name)
        assert service["image"] == f"${{ICUHUB_IMAGE:-icuhub:{PIN}}}"
        assert service["build"] == {
            "context": f"${{ICUHUB_BUILD_CONTEXT:-https://github.com/project-lambda-zero/icuhub.git#{PIN}}}",
            "dockerfile": "Dockerfile",
        }


def test_installer_migration_runbook_uses_the_same_exact_revision() -> None:
    script = (REPO_ROOT / "scripts" / "deploy_icuhub.sh").read_text(encoding="utf-8")
    assert f'ICUHUB_REVISION="{PIN}"' in script
    assert '"${ICUHUB_REVISION}), not a downgrade:"' in script


def test_commands_and_restart_policy_match_workload_roles() -> None:
    assert _service("icuhub-migrate")["command"] == ["migrate", "--to", "head"]
    assert _service("icuhub-migrate")["restart"] == "no"
    assert _service("icuhub-api")["command"] == ["api", "--host", "0.0.0.0", "--port", "8080"]
    assert _service("icuhub-worker")["command"] == ["worker"]
    assert _service("icuhub-api")["restart"] == "unless-stopped"
    assert _service("icuhub-worker")["restart"] == "unless-stopped"


def test_healthchecks_and_migration_dependencies_gate_runtime_startup() -> None:
    postgres = _service("icuhub-postgres")
    migrate = _service("icuhub-migrate")
    api = _service("icuhub-api")
    worker = _service("icuhub-worker")

    assert postgres["healthcheck"]["test"] == ["CMD-SHELL", "pg_isready -U icuhub_migration -d icuhub"]
    assert "/readyz" in api["healthcheck"]["test"][-1]
    assert migrate["healthcheck"] == {"disable": True}
    assert worker["healthcheck"] == {"disable": True}
    assert migrate["depends_on"] == {"icuhub-postgres": {"condition": "service_healthy"}}
    for service in (api, worker):
        assert service["depends_on"] == {
            "icuhub-postgres": {"condition": "service_healthy"},
            "icuhub-migrate": {"condition": "service_completed_successfully"},
        }


def test_runtime_and_migration_use_separate_database_roles() -> None:
    postgres = _service("icuhub-postgres")["environment"]
    assert postgres["POSTGRES_USER"] == "icuhub_migration"
    assert postgres["POSTGRES_DB"] == "icuhub"
    assert postgres["POSTGRES_PASSWORD"] == MIGRATION_PASSWORD
    assert postgres["ICUHUB_APP_DB_PASSWORD"] == APP_PASSWORD
    assert _service("icuhub-api")["environment"]["ICUHUB_DATABASE_URL"] == RUNTIME_URL
    assert _service("icuhub-worker")["environment"]["ICUHUB_DATABASE_URL"] == RUNTIME_URL
    assert _service("icuhub-migrate")["environment"]["ICUHUB_DATABASE_URL"] == MIGRATION_URL

    for name in ("icuhub-migrate", "icuhub-api", "icuhub-worker"):
        environment = _service(name)["environment"]
        assert environment["ICUHUB_KEK_PROVIDER"] == "file"
        assert environment["ICUHUB_KEK_FILE_PATH"] == "/run/icuhub/kek"


def test_database_uses_its_own_persistent_volume_and_init_script() -> None:
    assert _service("icuhub-postgres")["volumes"] == [
        "icuhub_postgres_data:/var/lib/postgresql/data",
        "./icuhub-postgres-init:/docker-entrypoint-initdb.d:ro",
    ]

    script = INIT_SCRIPT.read_text(encoding="utf-8")
    assert script.count("CREATE ROLE icuhub_app") == 1
    assert "WHERE NOT EXISTS" in script
    assert "ALTER ROLE icuhub_app" in script
    assert "NOBYPASSRLS" in script
    assert "REVOKE CONNECT ON DATABASE icuhub FROM PUBLIC" in script
    assert "GRANT CONNECT ON DATABASE icuhub TO icuhub_app" in script
    assert ":'app_password'" in script
    assert "GRANT ALL" not in script


def test_api_identity_and_consumer_settings_support_local_only_mode() -> None:
    environment = _service("icuhub-api")["environment"]
    required = {
        "ICUHUB_PUBLIC_BASE_URL": "${ICUHUB_PUBLIC_BASE_URL:?set ICUHUB_PUBLIC_BASE_URL to the operator HTTPS origin}",
        "ICUHUB_AILA_ORIGIN": "${ICUHUB_AILA_ORIGIN:?set ICUHUB_AILA_ORIGIN to the exact AILA browser origin}",
        "ICUHUB_CONSUMER_OAUTH_ISSUER": (
            "${ICUHUB_CONSUMER_OAUTH_ISSUER:?set ICUHUB_CONSUMER_OAUTH_ISSUER to the operator HTTPS issuer}"
        ),
        "ICUHUB_CONSUMER_OAUTH_CLIENT_ID": "${ICUHUB_CONSUMER_OAUTH_CLIENT_ID:?set ICUHUB_CONSUMER_OAUTH_CLIENT_ID}",
        "ICUHUB_CONSUMER_OAUTH_CLIENT_REDIRECT_URIS": (
            "${ICUHUB_CONSUMER_OAUTH_CLIENT_REDIRECT_URIS:?set "
            "ICUHUB_CONSUMER_OAUTH_CLIENT_REDIRECT_URIS to a JSON array}"
        ),
    }
    for name, value in required.items():
        assert environment[name] == value
        assert "http://icuhub-api" not in value

    for name in ("ICUHUB_OIDC_ISSUER", "ICUHUB_OIDC_AUDIENCE", "ICUHUB_OIDC_JWKS_URL"):
        assert environment[name] == "${" + name + ":-}"
    assert environment["ICUHUB_LOCAL_AUTH_ENABLED"] == "${ICUHUB_LOCAL_AUTH_ENABLED:-false}"
    assert environment["ICUHUB_SIGNUP_ENABLED"] == "${ICUHUB_SIGNUP_ENABLED:-false}"
    assert environment["ICUHUB_RECOVERY_ENABLED"] == "${ICUHUB_RECOVERY_ENABLED:-false}"
    assert environment["ICUHUB_SMTP_HOST"] == "${ICUHUB_SMTP_HOST:-}"
    assert environment["ICUHUB_SMTP_FROM"] == "${ICUHUB_SMTP_FROM:-}"
    assert environment["ICUHUB_CONSUMER_OAUTH_ENABLED"] == "true"
    assert environment["ICUHUB_CONSUMER_OAUTH_CLIENT_DISPLAY_NAME"] == (
        "${ICUHUB_CONSUMER_OAUTH_CLIENT_DISPLAY_NAME:-AILA}"
    )
    assert environment["ICUHUB_CONSUMER_OAUTH_SIGNING_KEY_FILE"] == "/run/icuhub/consumer-signing-key"
    assert environment["ICUHUB_CONSUMER_OAUTH_CLIENT_SECRET_FILE"] == "/run/icuhub/consumer-client-secret"


def test_consumer_scope_default_is_json_with_colon_scopes() -> None:
    value = _service("icuhub-api")["environment"]["ICUHUB_CONSUMER_OAUTH_CLIENT_SCOPES"]
    prefix = "${ICUHUB_CONSUMER_OAUTH_CLIENT_SCOPES:-"
    assert value.startswith(prefix) and value.endswith("}")
    assert json.loads(value[len(prefix) : -1]) == [
        "offline_access",
        "connections:read",
        "connections:manage",
        "operations:execute",
        "actions:execute",
    ]


def test_secret_files_are_read_only_and_scoped_to_their_consumers() -> None:
    assert _service("icuhub-migrate")["volumes"] == [KEK_MOUNT]
    assert _service("icuhub-worker")["volumes"] == [KEK_MOUNT]
    assert _service("icuhub-api")["volumes"] == [
        KEK_MOUNT,
        SIGNING_KEY_MOUNT,
        CLIENT_SECRET_MOUNT,
    ]


def test_icuhub_services_have_no_host_ports_or_fixed_container_names() -> None:
    for name in ICUHUB_SERVICES:
        service = _service(name)
        assert "ports" not in service
        assert "container_name" not in service

    assert _service("icuhub-api")["expose"] == ["8080"]
    assert "expose" not in _service("icuhub-worker")


def test_no_plaintext_aila_consumer_secret_is_introduced() -> None:
    assert "AILA_ICUHUB_CLIENT_SECRET" not in OVERLAY_COMPOSE.read_text(encoding="utf-8")
