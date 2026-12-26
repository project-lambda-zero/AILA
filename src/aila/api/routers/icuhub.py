"""God-tier administration for AILA's standalone ICUHUB consumer."""
from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Request, status

from aila.api.auth import AuthContext, require_user_or_api_key
from aila.api.constants import ROLE_ADMIN
from aila.api.deps import get_config_registry
from aila.api.schemas.envelope import DataEnvelope
from aila.api.schemas.icuhub import (
    ICUHUBMcpProbe,
    ICUHUBMcpToolView,
    ICUHUBProbeView,
    ICUHUBRestProbe,
    ICUHUBSettingsUpdate,
    ICUHUBSettingsView,
)
from aila.platform.contracts.icuhub import Connection, ConnectionCreate
from aila.platform.mcp.factory import make_bridge
from aila.platform.mcp.mcp_session import close_shared_sessions
from aila.platform.services.icuhub import (
    ICUHUB_CREDENTIAL_KEY,
    ICUHUBClient,
    ICUHUBError,
    ICUHUBSettings,
    ICUHUBTransportError,
    resolve_icuhub_settings,
)
from aila.storage.secrets import SecretStore

__all__ = ["router"]


async def _require_admin(ctx: AuthContext = Depends(require_user_or_api_key)) -> AuthContext:
    if ctx.role != ROLE_ADMIN or ctx.team_id is not None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="ICUHUB administration is restricted to god-tier administrators.",
        )
    return ctx


router = APIRouter(
    prefix="/platform/icuhub",
    tags=["platform-icuhub"],
    dependencies=[Depends(_require_admin)],
)


def _view(settings: ICUHUBSettings) -> ICUHUBSettingsView:
    return ICUHUBSettingsView(
        enabled=settings.enabled,
        mcp_enabled=settings.mcp_enabled,
        mcp_allow_writes=settings.mcp_allow_writes,
        base_url=settings.base_url,
        request_timeout_seconds=settings.request_timeout_seconds,
        verify_tls=settings.verify_tls,
        ca_bundle=settings.ca_bundle,
        credential_configured=settings.credential_configured,
        credential_source=settings.credential_source,
        configuration_sources=settings.configuration_sources,
    )


def _upstream_http_error(exc: ICUHUBError | ICUHUBTransportError) -> HTTPException:
    if isinstance(exc, ICUHUBError):
        return HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"ICUHUB request failed ({exc.status_code}): {exc.title}",
        )
    return HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc))


def _require_rest(settings: ICUHUBSettings) -> None:
    if not settings.enabled:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="ICUHUB integration is disabled")
    if not settings.credential_configured:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="ICUHUB bearer credential is not configured")


def _require_mcp(settings: ICUHUBSettings) -> None:
    _require_rest(settings)
    if not settings.mcp_enabled:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="ICUHUB MCP integration is disabled")


@router.get("/settings", response_model=DataEnvelope[ICUHUBSettingsView])
async def get_settings_view() -> DataEnvelope[ICUHUBSettingsView]:
    return DataEnvelope(data=_view(await resolve_icuhub_settings()))


@router.put("/settings", response_model=DataEnvelope[ICUHUBSettingsView])
async def update_settings(request: Request, body: ICUHUBSettingsUpdate) -> DataEnvelope[ICUHUBSettingsView]:
    registry = get_config_registry(request)
    key_map = {
        "enabled": "icuhub_enabled",
        "mcp_enabled": "icuhub_mcp_enabled",
        "mcp_allow_writes": "icuhub_mcp_allow_writes",
        "base_url": "icuhub_base_url",
        "request_timeout_seconds": "icuhub_timeout_seconds",
        "verify_tls": "icuhub_verify_tls",
        "ca_bundle": "icuhub_ca_bundle",
    }
    try:
        for field, key in key_map.items():
            if field not in body.model_fields_set:
                continue
            value = getattr(body, field)
            if isinstance(value, bool):
                encoded = str(value).lower()
            elif value is None:
                encoded = ""
            else:
                encoded = str(value)
            await registry.set("platform", key, encoded)

        if "credential" in body.model_fields_set:
            store = SecretStore()
            if body.credential is None:
                await store.delete_provider_secret(ICUHUB_CREDENTIAL_KEY)
            elif body.credential:
                await store.upsert_provider_secret(ICUHUB_CREDENTIAL_KEY, body.credential)
            # Empty string preserves the current credential.
    except (ValueError, OSError, RuntimeError) as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    # Existing sessions are process-shared; terminate them after any security or
    # endpoint change. Per-call authentication prevents stale bearer reuse.
    await close_shared_sessions()
    return DataEnvelope(data=_view(await resolve_icuhub_settings()))


@router.get("/connections", response_model=DataEnvelope[list[Connection]])
async def list_connections() -> DataEnvelope[list[Connection]]:
    settings = await resolve_icuhub_settings()
    _require_rest(settings)
    try:
        async with ICUHUBClient(settings) as client:
            return DataEnvelope(data=await client.list_connections())
    except (ICUHUBError, ICUHUBTransportError) as exc:
        raise _upstream_http_error(exc) from exc


@router.post(
    "/connections",
    response_model=DataEnvelope[Connection],
    status_code=status.HTTP_201_CREATED,
)
async def create_connection(body: ConnectionCreate) -> DataEnvelope[Connection]:
    settings = await resolve_icuhub_settings()
    _require_rest(settings)
    try:
        async with ICUHUBClient(settings) as client:
            return DataEnvelope(data=await client.create_connection(body))
    except (ICUHUBError, ICUHUBTransportError) as exc:
        raise _upstream_http_error(exc) from exc


@router.get("/mcp/tools", response_model=DataEnvelope[list[ICUHUBMcpToolView]])
async def list_mcp_tools() -> DataEnvelope[list[ICUHUBMcpToolView]]:
    settings = await resolve_icuhub_settings()
    _require_mcp(settings)
    bridge = make_bridge("icuhub", module_id="platform")
    try:
        specs = await bridge.list_tool_specs()
    except (OSError, TimeoutError, RuntimeError, ValueError) as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"ICUHUB MCP discovery failed: {type(exc).__name__}") from exc
    tools = [
        ICUHUBMcpToolView(
            name=str(spec.get("name", "")),
            description=str(spec.get("description", "")),
            input_schema=spec.get("input_schema") or spec.get("inputSchema") or {},
            annotations=spec.get("annotations") or {},
        )
        for spec in specs
    ]
    return DataEnvelope(data=tools)


async def _rest_probe(settings: ICUHUBSettings) -> ICUHUBRestProbe:
    if not settings.enabled:
        return ICUHUBRestProbe(status="disabled", detail="Integration disabled")
    if not settings.credential_configured:
        return ICUHUBRestProbe(status="not_configured", detail="Bearer credential not configured")
    try:
        async with ICUHUBClient(settings) as client:
            await client.health()
            await client.readiness()
            connectors = await client.list_connectors()
            connections = await client.list_connections()
        return ICUHUBRestProbe(
            status="ready",
            http_status=status.HTTP_200_OK,
            connector_count=len(connectors),
            connection_count=len(connections),
        )
    except ICUHUBError as exc:
        return ICUHUBRestProbe(status="error", http_status=exc.status_code, detail=exc.title)
    except (ICUHUBTransportError, OSError, TimeoutError, RuntimeError, ValueError) as exc:
        return ICUHUBRestProbe(status="error", detail=f"ICUHUB REST probe failed: {type(exc).__name__}")


async def _mcp_probe(settings: ICUHUBSettings) -> ICUHUBMcpProbe:
    if not settings.enabled or not settings.mcp_enabled:
        return ICUHUBMcpProbe(status="disabled", detail="MCP integration disabled")
    if not settings.credential_configured:
        return ICUHUBMcpProbe(status="not_configured", detail="Bearer credential not configured")
    try:
        specs = await make_bridge("icuhub", module_id="platform").list_tool_specs()
        return ICUHUBMcpProbe(status="ready", tool_count=len(specs))
    except (OSError, TimeoutError, RuntimeError, ValueError) as exc:
        return ICUHUBMcpProbe(status="error", detail=f"ICUHUB MCP probe failed: {type(exc).__name__}")


@router.post("/probe", response_model=DataEnvelope[ICUHUBProbeView])
async def probe() -> DataEnvelope[ICUHUBProbeView]:
    settings = await resolve_icuhub_settings()
    return DataEnvelope(
        data=ICUHUBProbeView(
            checked_at=datetime.now(UTC),
            rest=await _rest_probe(settings),
            mcp=await _mcp_probe(settings),
        )
    )
