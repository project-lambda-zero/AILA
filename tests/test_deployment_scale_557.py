"""Deployment prerequisites for scaling workers (#557 Phase 0)."""

from __future__ import annotations

import re
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import pytest
import yaml

REPO_ROOT = Path(__file__).resolve().parents[1]
BASE_COMPOSE = "docker-compose.full.yml"
DEV_COMPOSE = "docker-compose.full.dev.yml"
SHARED_VOLUMES = [
    "aila_data",
    "aila_reports",
    "aila_backups",
    "vr_source_staging",
    "malware_source_staging",
]
SHARED_MOUNTS = [
    "aila_data:/app/data",
    "aila_reports:/app/reports",
    "aila_backups:/app/backups",
    "vr_source_staging:/data/vr-sources",
    "malware_source_staging:/data/malware-sources",
    "${AILA_ENTERPRISE_CA_HOST_DIR:-./certs}:/etc/aila/ca:ro",
]
IN_CLUSTER_DEFAULTS = {
    "AILA_DATABASE_URL": "postgresql+asyncpg://postgres:changeme@postgres:5432/aila",
    "AILA_PLATFORM_REDIS_URL": "redis://redis:6379/0",
}
AUDIT_MCP_REVISION = "14bb8dd5d4d11b1b891ff8af707daad2f1c0d127"
_INTERPOLATION = re.compile(r"\$\{([A-Z_][A-Z0-9_]*):-([^}]*)\}")


def _compose(name: str) -> dict[str, Any]:
    path = REPO_ROOT / "infra" / "utilities" / name
    document = yaml.safe_load(path.read_text(encoding="utf-8"))
    assert isinstance(document, dict)
    return document


def _interpolate(value: str, env: Mapping[str, str]) -> str:
    """Resolve Compose ``${VAR:-default}`` the way ``docker compose`` does."""
    return _INTERPOLATION.sub(lambda match: env.get(match.group(1)) or match.group(2), value)


def _backend_services(compose: dict[str, Any]) -> set[str]:
    """Services built from the repo Dockerfile: the API and every worker."""
    return {
        name
        for name in compose["services"]
        if name == "api" or name.startswith("worker-")
    }


def test_full_compose_services_support_replicas() -> None:
    services = _compose(BASE_COMPOSE)["services"]

    assert all("container_name" not in service for service in services.values())


def test_full_compose_uses_application_environment_names() -> None:
    environment = _compose(BASE_COMPOSE)["x-aila-env"]

    assert _interpolate(environment["AILA_DATABASE_URL"], {}).startswith("postgresql+asyncpg://")
    assert environment["AILA_API_HOST"] == "0.0.0.0"
    assert environment["AILA_API_PORT"] == "8000"


def test_full_compose_postgres_connection_ceiling_matches_development() -> None:
    development = _compose("docker-compose.yml")["services"]["postgres"]["command"]
    production = _compose(BASE_COMPOSE)["services"]["postgres"]["command"]

    assert production == development
    assert "max_connections=200" in production


@pytest.mark.parametrize("name", sorted(IN_CLUSTER_DEFAULTS))
def test_base_endpoints_are_interpolated_with_in_cluster_defaults(name: str) -> None:
    raw = _compose(BASE_COMPOSE)["x-aila-env"][name]
    default = IN_CLUSTER_DEFAULTS[name]
    external = {
        "AILA_DATABASE_URL": "postgresql+asyncpg://aila:secret@db.internal:5432/aila",
        "AILA_PLATFORM_REDIS_URL": "redis://cache.internal:6379/1",
    }[name]

    assert raw == f"${{{name}:-{default}}}"
    assert _interpolate(raw, {}) == default
    assert _interpolate(raw, {name: external}) == external


def test_backend_services_receive_interpolated_endpoints() -> None:
    compose = _compose(BASE_COMPOSE)
    shared = compose["x-aila-env"]
    backends = _backend_services(compose)

    assert backends == {"api"} | {n for n in compose["services"] if n.startswith("worker-")}
    for name in backends:
        environment = compose["services"][name]["environment"]
        assert environment["AILA_DATABASE_URL"] == shared["AILA_DATABASE_URL"]
        assert environment["AILA_PLATFORM_REDIS_URL"] == shared["AILA_PLATFORM_REDIS_URL"]


def test_every_backend_mounts_shared_volumes() -> None:
    compose = _compose(BASE_COMPOSE)

    for name in _backend_services(compose):
        assert compose["services"][name]["volumes"] == SHARED_MOUNTS, name


def test_shared_volumes_are_declared() -> None:
    volumes = _compose(BASE_COMPOSE)["volumes"]

    for volume in SHARED_VOLUMES:
        assert volumes[volume] == {"name": volume}


@pytest.mark.parametrize(
    ("worker", "variable", "volume", "path"),
    [
        ("worker-vr", "AILA_VR_SOURCE_STAGING_DIR", "vr_source_staging", "/data/vr-sources"),
        (
            "worker-malware",
            "AILA_MALWARE_SOURCE_STAGING_DIR",
            "malware_source_staging",
            "/data/malware-sources",
        ),
    ],
)
def test_source_staging_uses_the_same_absolute_volume_in_each_consumer(
    worker: str, variable: str, volume: str, path: str
) -> None:
    compose = _compose(BASE_COMPOSE)
    mount = f"{volume}:{path}"

    assert compose["x-aila-env"][variable] == path
    assert compose["services"][worker]["environment"][variable] == path
    for service in ("api", worker, "audit-mcp"):
        assert mount in compose["services"][service]["volumes"], service
    assert compose["volumes"][volume] == {"name": volume}


def test_audit_mcp_defaults_are_pinned_to_the_reviewed_revision() -> None:
    service = _compose(BASE_COMPOSE)["services"]["audit-mcp"]
    raw_context = service["build"]["context"]
    raw_image = service["image"]

    assert raw_context == (
        "${AUDIT_MCP_BUILD_CONTEXT:-https://github.com/project-lambda-zero/"
        f"audit-mcp.git#{AUDIT_MCP_REVISION}}}"
    )
    assert raw_image == f"${{AUDIT_MCP_IMAGE:-aila/audit-mcp:{AUDIT_MCP_REVISION}}}"

    default_context = _interpolate(raw_context, {})
    default_image = _interpolate(raw_image, {})
    assert re.fullmatch(r"https://.+\.git#[0-9a-f]{40}", default_context)
    assert re.fullmatch(r".+:[0-9a-f]{40}", default_image)
    assert "../../../audit-mcp" not in default_context
    assert not default_image.endswith(":local")


def test_audit_mcp_source_and_image_allow_explicit_reviewed_overrides() -> None:
    service = _compose(BASE_COMPOSE)["services"]["audit-mcp"]
    context_override = "/srv/reviewed/audit-mcp"
    image_override = "registry.example/audit-mcp:reviewed"

    assert _interpolate(
        service["build"]["context"], {"AUDIT_MCP_BUILD_CONTEXT": context_override}
    ) == context_override
    assert _interpolate(service["image"], {"AUDIT_MCP_IMAGE": image_override}) == image_override


def test_base_compose_publishes_no_host_ports() -> None:
    services = _compose(BASE_COMPOSE)["services"]

    for name, service in services.items():
        assert "ports" not in service, name
    assert services["api"]["expose"] == ["8000"]
    assert services["frontend"]["expose"] == ["3000"]
    assert services["postgres"]["expose"] == ["5432"]
    assert services["redis"]["expose"] == ["6379"]


def test_dev_override_publishes_development_ports() -> None:
    services = _compose(DEV_COMPOSE)["services"]

    assert {name: service["ports"] for name, service in services.items()} == {
        "postgres": ["127.0.0.1:5432:5432"],
        "redis": ["127.0.0.1:6379:6379"],
        "api": ["8000:8000"],
        "frontend": ["3000:3000"],
    }
