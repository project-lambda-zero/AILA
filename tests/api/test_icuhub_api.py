from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from pydantic import SecretStr

from aila.api.routers import icuhub as router_module
from aila.api.schemas.icuhub import ICUHUBSettingsUpdate
from aila.platform.contracts.icuhub import Connection, ConnectionCreate
from aila.platform.services.icuhub import ICUHUBSettings


def settings(*, enabled: bool = True) -> ICUHUBSettings:
    return ICUHUBSettings(
        enabled=enabled,
        mcp_enabled=enabled,
        base_url="https://icuhub.internal",
        credential=SecretStr("super-secret-token"),
        credential_configured=True,
        credential_source="secret_store",
        configuration_sources={"icuhub_base_url": "config"},
    )


class Registry:
    def __init__(self) -> None:
        self.writes: list[tuple[str, str, str]] = []

    async def set(self, namespace: str, key: str, value: str) -> None:
        self.writes.append((namespace, key, value))


class Store:
    def __init__(self) -> None:
        self.upsert_provider_secret = AsyncMock()
        self.delete_provider_secret = AsyncMock()


def install(monkeypatch: pytest.MonkeyPatch, registry: Registry, store: Store, resolved: ICUHUBSettings) -> None:
    async def resolve() -> ICUHUBSettings:
        return resolved

    close = AsyncMock()
    monkeypatch.setattr(router_module, "resolve_icuhub_settings", resolve)
    monkeypatch.setattr(router_module, "get_config_registry", lambda _: registry)
    monkeypatch.setattr(router_module, "SecretStore", lambda: store)
    monkeypatch.setattr(router_module, "close_shared_sessions", close)


@pytest.mark.asyncio
async def test_settings_response_never_contains_credential(monkeypatch: pytest.MonkeyPatch) -> None:
    install(monkeypatch, Registry(), Store(), settings())
    envelope = await router_module.get_settings_view()
    rendered = envelope.model_dump_json()
    assert "super-secret-token" not in rendered
    assert "credential_configured" in rendered
    assert envelope.data.credential_source == "secret_store"
    assert not hasattr(envelope.data, "credential")


@pytest.mark.parametrize("key", ["base_url", "enabled", "request_timeout_seconds", "verify_tls"])
def test_settings_reject_explicit_null_for_non_nullable_fields(key: str) -> None:
    with pytest.raises(ValueError, match="cannot be null"):
        ICUHUBSettingsUpdate.model_validate({key: None})
    update = ICUHUBSettingsUpdate.model_validate({"ca_bundle": None, "credential": None})
    assert update.ca_bundle is None
    assert update.credential is None


@pytest.mark.asyncio
async def test_update_preserves_blank_replaces_value_and_clears_null(monkeypatch: pytest.MonkeyPatch) -> None:
    registry = Registry()
    store = Store()
    install(monkeypatch, registry, store, settings())
    request = SimpleNamespace()

    await router_module.update_settings(request, ICUHUBSettingsUpdate(enabled=True, credential=""))  # type: ignore[arg-type]
    assert registry.writes == [("platform", "icuhub_enabled", "true")]
    store.upsert_provider_secret.assert_not_awaited()
    store.delete_provider_secret.assert_not_awaited()

    await router_module.update_settings(request, ICUHUBSettingsUpdate(credential="replacement"))  # type: ignore[arg-type]
    store.upsert_provider_secret.assert_awaited_once_with("icuhub_bearer_token", "replacement")

    await router_module.update_settings(request, ICUHUBSettingsUpdate(credential=None, ca_bundle=None))  # type: ignore[arg-type]
    store.delete_provider_secret.assert_awaited_once_with("icuhub_bearer_token")
    assert registry.writes[-1] == ("platform", "icuhub_ca_bundle", "")


@pytest.mark.asyncio
async def test_god_tier_guard_and_disabled_probe() -> None:
    admin = SimpleNamespace(role="admin", team_id=None)
    assert await router_module._require_admin(admin) is admin  # type: ignore[arg-type]
    for context in (SimpleNamespace(role="reader", team_id=None), SimpleNamespace(role="admin", team_id="team-1")):
        with pytest.raises(HTTPException) as raised:
            await router_module._require_admin(context)  # type: ignore[arg-type]
        assert raised.value.status_code == 403

    disabled = settings(enabled=False)
    rest = await router_module._rest_probe(disabled)
    mcp = await router_module._mcp_probe(disabled)
    assert rest.status == "disabled"
    assert mcp.status == "disabled"


@pytest.mark.asyncio
async def test_create_connection_uses_existing_contract_without_leaking_secrets(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    install(monkeypatch, Registry(), Store(), settings())
    created = Connection(
        id="c1",
        kind="generic_git",
        slug="source",
        display_name="Source",
        status="active",
        allowed_operations=None,
    )
    captured: list[ConnectionCreate] = []

    class Client:
        def __init__(self, resolved: ICUHUBSettings) -> None:
            assert resolved.credential_configured

        async def __aenter__(self) -> "Client":
            return self

        async def __aexit__(self, *_: object) -> None:
            return None

        async def create_connection(self, body: ConnectionCreate) -> Connection:
            captured.append(body)
            return created

    monkeypatch.setattr(router_module, "ICUHUBClient", Client)
    body = ConnectionCreate(
        kind="generic_git",
        slug="source",
        display_name="Source",
        config={"base_url": "https://git.example.invalid/group/project.git"},
        secrets={"access_token": SecretStr("vendor-secret")},
    )
    envelope = await router_module.create_connection(body)

    assert captured == [body]
    assert envelope.data == created
    rendered = envelope.model_dump_json()
    assert "vendor-secret" not in rendered
    assert "super-secret-token" not in rendered


def test_router_has_no_generic_upstream_proxy() -> None:
    paths = {route.path for route in router_module.router.routes}
    assert paths == {
        "/platform/icuhub/settings",
        "/platform/icuhub/connections",
        "/platform/icuhub/mcp/tools",
        "/platform/icuhub/probe",
    }
    connection_methods = {
        method
        for route in router_module.router.routes
        if route.path == "/platform/icuhub/connections"
        for method in route.methods
    }
    assert connection_methods == {"GET", "POST"}
