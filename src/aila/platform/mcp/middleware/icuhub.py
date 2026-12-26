"""Authenticated, per-call governed middleware for ICUHUB native MCP."""
from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from typing import TYPE_CHECKING, Any

import httpx

from aila.platform.mcp.mcp_session import (
    McpHttpError,
    McpHttpSession,
    McpRequestContext,
    McpStdioError,
)
from aila.platform.services.icuhub import (
    ICUHUBSettings,
    build_icuhub_http_client,
    resolve_icuhub_settings,
)

if TYPE_CHECKING:
    import httpx

    from aila.platform.mcp.client import McpClient
    from aila.platform.mcp.server_specs import ServerSpec

__all__ = ["IcuHubMiddleware"]


class IcuHubMiddleware:
    """Resolve fresh settings and credentials for every ICUHUB interaction."""

    config_namespace = "platform"

    def __init__(self, *, spec: ServerSpec, module_id: str) -> None:
        self.server_id = spec.server_id
        self.tool_name = spec.tool_name
        self.env_var = spec.env_var
        self.config_key = spec.config_key
        self.default_url = spec.default_url
        self.default_timeout = spec.default_timeout
        self.persistent_pool = False
        self.module_id = module_id

    async def _prepare_client(self, client: McpClient, settings: ICUHUBSettings) -> None:
        resolved = await client.resolve()
        if resolved.url.rstrip("/") != settings.base_url:
            client.invalidate_base_url()
            resolved = await client.resolve()
        if resolved.url.rstrip("/") != settings.base_url:
            raise RuntimeError("ICUHUB MCP resolver does not match the configured service root")
        client._timeout = settings.request_timeout_seconds

    @staticmethod
    def _check_enabled(settings: ICUHUBSettings) -> str | None:
        if not settings.enabled:
            return "ICUHUB integration is disabled"
        if not settings.mcp_enabled:
            return "ICUHUB MCP integration is disabled"
        if not settings.credential_configured or settings.credential is None:
            return "ICUHUB bearer credential is not configured"
        return None

    def _context(
        self,
        settings: ICUHUBSettings,
        *,
        correlation_id: str,
        meta: dict[str, Any] | None = None,
    ) -> McpRequestContext:
        if settings.credential is None:
            raise RuntimeError("ICUHUB bearer credential is not configured")
        return McpRequestContext(
            headers={
                "Authorization": f"Bearer {settings.credential.get_secret_value()}",
                "X-Correlation-Id": correlation_id,
            },
            meta=meta or {},
            http_client=build_icuhub_http_client(settings),
            close_http_client=True,
        )

    async def _close_context(self) -> McpRequestContext:
        settings = await resolve_icuhub_settings()
        return self._context(settings, correlation_id=uuid.uuid4().hex)

    @asynccontextmanager
    async def _call_context(
        self,
        client: McpClient,
        *,
        correlation_id: str,
        meta: dict[str, Any] | None = None,
    ) -> AsyncGenerator[tuple[ICUHUBSettings, McpRequestContext], None]:
        settings = await resolve_icuhub_settings()
        disabled = self._check_enabled(settings)
        if disabled:
            raise RuntimeError(disabled)
        await self._prepare_client(client, settings)
        context = self._context(settings, correlation_id=correlation_id, meta=meta)
        session = await client.mcp_session()
        if isinstance(session, McpHttpSession):
            # Dynamic callback, not a cached bearer: shutdown termination uses
            # the credential current at teardown, never process-launch auth.
            session._close_context_factory = self._close_context
        try:
            yield settings, context
        finally:
            if context.http_client is not None:
                await context.http_client.aclose()

    async def _discover(
        self, client: McpClient, context: McpRequestContext,
    ) -> list[dict[str, Any]]:
        # ICUHUB tools derive from live tenant connections and policy. A static
        # process-lifetime cache would retain revoked operations.
        client.invalidate_spec_cache()
        return await client.list_tool_specs(context=context)

    async def forward(
        self, client: McpClient, action: str | None, kwargs: dict[str, Any],
    ) -> dict[str, Any]:
        call_id = str(kwargs.pop("_aila_call_id", None) or uuid.uuid4().hex)
        investigation_id = kwargs.pop("_aila_investigation_id", None)
        branch_id = kwargs.pop("_aila_branch_id", None)
        turn = kwargs.pop("_aila_turn", None)
        correlation_id = str(investigation_id or call_id)
        if not action:
            return {"status": "ready", "tools": await self.list_tool_specs(client)}
        meta: dict[str, Any] = {
            "idempotency_key": call_id,
            "correlation_id": correlation_id,
        }
        if branch_id is not None:
            meta["branch_id"] = str(branch_id)
        if turn is not None:
            meta["turn"] = turn
        try:
            async with self._call_context(
                client, correlation_id=correlation_id, meta=meta,
            ) as (settings, context):
                specs = await self._discover(client, context)
                spec = next((item for item in specs if item.get("name") == action), None)
                if spec is None:
                    return {"status": "error", "error": f"ICUHUB tool {action!r} is not currently advertised"}
                annotations = spec.get("annotations") or {}
                read_only = annotations.get("readOnlyHint") is True
                if not read_only and not settings.mcp_allow_writes:
                    return {
                        "status": "error",
                        "error": "ICUHUB governed MCP writes are disabled; enable mcp_allow_writes for this tool",
                        "action": action,
                    }
                result = await client.call_tool(action, kwargs, context=context)
                result.setdefault("correlation_id", correlation_id)
                result.setdefault("idempotency_key", call_id)
                return result
        except RuntimeError as exc:
            message = str(exc)
            if "disabled" in message or "not configured" in message:
                return {"status": "not_configured", "error": message}
            raise

    async def list_tool_specs(self, client: McpClient) -> list[dict[str, Any]]:
        correlation_id = uuid.uuid4().hex
        async with self._call_context(client, correlation_id=correlation_id) as (_, context):
            return await self._discover(client, context)

    async def health(self, client: McpClient) -> dict[str, Any]:
        settings = await resolve_icuhub_settings()
        disabled = self._check_enabled(settings)
        if disabled:
            return {"status": "not_configured", "error": disabled}
        correlation_id = uuid.uuid4().hex
        try:
            async with self._call_context(client, correlation_id=correlation_id) as (_, context):
                session = await client.mcp_session()
                tools = await session.list_tools(timeout=10.0, context=context)
            return {"status": "ready", "tools": len(tools), "correlation_id": correlation_id}
        except (McpHttpError, McpStdioError, httpx.HTTPError, OSError, RuntimeError) as exc:
            return {"status": "error", "error": f"ICUHUB MCP health failed: {type(exc).__name__}"}
