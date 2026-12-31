"""RFC-11 -- generic MCP client, resolver, and capability instance pool.

One :class:`McpClient` replaces the three bridges' hand-rolled HTTP
transport, ``GET /tools`` fetch, ``POST /tools/<action>`` dispatch,
JSON parsing, and per-call audit-log recording. The bridge classes are
kept as thin adapters that layer server-specific request/response
shaping (JADX path rewriter, IDA auto-name coercion, android-mcp
pipeline-only guard) on top of this generic transport -- see the audit
report on RFC-11 step 5 for which bridges could not collapse fully.

Three cooperating pieces:

* :class:`ResolvedInstance` -- resolver output; carries the URL, the
  source tier that produced it (``env`` > ``config`` > ``catalog`` >
  ``default``), the catalog row id when known, and the catalog's
  capability tags. ``instance_id`` is threaded into the per-call
  audit log so a finding's provenance records which physical server
  instance produced each reading (RFC-11 §7 provenance).
* :func:`resolve_instance` -- the shared 4-tier resolver used by the
  :class:`~aila.platform.mcp.registry.McpRegistryServiceBase` and by
  every :class:`~aila.platform.tools.Tool` bridge. Byte-identical to
  the pre-catalog behaviour when the catalog is empty for a scope so
  the operator's live dispatch is unchanged.
* :class:`InstancePool` -- round-robin selector for two or more
  enabled catalog rows advertising the same capability. Callers ask
  for one instance per invocation via :meth:`InstancePool.next`; the
  pool rotates a monotonic counter under an async lock so concurrent
  callers on the same event loop see interleaved picks. Empty pools
  raise :class:`EmptyPoolError` so the caller decides whether to fall
  back to the static default or surface the outage.

Every :meth:`McpClient.call_tool` invocation records the resolved
``instance_id`` (or ``None`` when no catalog row applied) via the
module's ``record_call`` async context manager. The call-log column
``instance_id`` on :class:`~aila.platform.contracts.mcp_call_log_base
.McpCallLogRecordBase` receives the value; the operator UI joins
audit rows to the catalog row on this key.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import time
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Any

import httpx
from sqlalchemy.exc import SQLAlchemyError

from aila.platform.llm.sanitize import sanitize_input
from aila.platform.mcp.icuhub_safety import redact_icuhub_sensitive
from aila.platform.mcp.instance_catalog import (
    TRANSPORT_HTTP,
    TRANSPORT_MCP_HTTP,
    TRANSPORT_STDIO,
    McpInstanceCatalog,
    McpServerInstance,
    decode_capability_tags,
)
from aila.platform.mcp.mcp_session import (
    McpAuthorizationProvider,
    McpHttpError,
    McpHttpSession,
    McpProtocolError,
    McpRequestContext,
    McpSession,
    McpStdioError,
    McpStdioSession,
    shared_session,
)
from aila.platform.observability.otel import (
    GEN_AI_OPERATION_EXECUTE_TOOL,
    gen_ai_span,
    inject_trace_context,
)
from aila.storage.registry import ConfigRegistry

__all__ = [
    "EmptyPoolError",
    "InstancePool",
    "McpCatalogFetchError",
    "McpClient",
    "ResolvedInstance",
    "build_recorder_context",
    "compact_tool_spec",
    "resolve_instance",
]

_log = logging.getLogger(__name__)


# Resolver source tiers -- match ``McpRegistryServiceBase._resolved_url``.
_SOURCE_ENV = "env"
_SOURCE_CONFIG = "config"
_SOURCE_CATALOG = "catalog"
_SOURCE_DEFAULT = "default"

_ARGS_LOG_MAX_CHARS = 16 * 1024
_ERROR_EXCERPT_MAX = 400


def _redact_logged_args(value: Any) -> Any:
    return redact_icuhub_sensitive(value)


def _canonical_args_json(
    payload: dict[str, Any], *, max_chars: int | None = _ARGS_LOG_MAX_CHARS,
    redact: bool = True,
) -> str:
    """Return stable JSON for cache keys and bounded audit-log arguments.

    Cache keys use ``max_chars=None`` and ``redact=False``. Persisted arguments
    redact credentials, and retain a digest plus prefix when unusually large so
    the text column cannot grow with an unbounded source archive or prompt.
    """
    safe_payload = _redact_logged_args(payload) if redact else payload
    try:
        canonical = json.dumps(
            safe_payload, sort_keys=True, separators=(",", ":"),
            ensure_ascii=False, allow_nan=False,
        )
    except (TypeError, ValueError) as exc:
        canonical = json.dumps({
            "unserializable_args": type(exc).__name__,
        }, sort_keys=True, separators=(",", ":"))
    if max_chars is not None and len(canonical) > max_chars:
        canonical = json.dumps({
            "truncated": True,
            "sha256": hashlib.sha256(canonical.encode("utf-8")).hexdigest(),
            "prefix": canonical[:max_chars - 256],
        }, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return canonical


def _payload_bytes(payload: Any) -> int:
    """Measure the normalized JSON response without persisting its body."""
    try:
        encoded = json.dumps(
            payload, sort_keys=True, separators=(",", ":"),
            ensure_ascii=False, default=str,
        ).encode("utf-8")
    except (TypeError, ValueError):
        encoded = str(payload).encode("utf-8", errors="replace")
    return len(encoded)


def _payload_error_excerpt(payload: Any) -> str | None:
    """Extract useful diagnostics from string, mapping, or list error bodies."""
    if not isinstance(payload, dict):
        if payload is None:
            return None
        return str(payload)[:_ERROR_EXCERPT_MAX]
    for key in ("error", "detail", "message", "reason", "errors"):
        value = payload.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()[:_ERROR_EXCERPT_MAX]
        if isinstance(value, dict):
            nested = _payload_error_excerpt(value)
            if nested:
                return nested
        if isinstance(value, list) and value:
            try:
                return json.dumps(value, ensure_ascii=False, default=str)[:_ERROR_EXCERPT_MAX]
            except (TypeError, ValueError):
                return str(value)[:_ERROR_EXCERPT_MAX]
    try:
        return json.dumps(payload, ensure_ascii=False, default=str)[:_ERROR_EXCERPT_MAX]
    except (TypeError, ValueError):
        return str(payload)[:_ERROR_EXCERPT_MAX]


def _classify_error_kind(excerpt: str | None, default: str = "upstream_error") -> str:
    """Classify failures into a small deterministic audit vocabulary."""
    text = (excerpt or "").lower()
    if "poll loop" in text or "poll_loop" in text:
        return "poll_loop_blocked"
    if "file not found" in text or "unknown index" in text:
        return "not_found"
    if "timeout" in text or "timed out" in text:
        return "timeout"
    if "cannot reach" in text or "connect" in text:
        return "connect_error"
    if "non-json" in text or "invalid json" in text:
        return "invalid_response"
    if any(marker in text for marker in (
        "missing required", "unknown kwarg", "unknown parameter",
        "invalid range", "must be integers", "rejected:",
    )):
        return "validation_error"
    return default


@dataclass(frozen=True)
class ResolvedInstance:
    """The URL the caller should hit, plus provenance for the audit log.

    Immutable so the caller can safely pass the same instance into a
    fan-out of coroutines without racing. ``instance_id`` is ``None``
    when the URL came from ``env`` / ``config`` / ``default`` -- the
    catalog was not consulted or held no matching row, so there is no
    row id to stamp on the call log. ``capability_tags`` is empty for
    the same three tiers; only ``catalog``-sourced rows carry tags.
    """

    url: str
    source: str
    instance_id: str | None = None
    capability_tags: tuple[str, ...] = field(default_factory=tuple)
    name: str | None = None
    module_scope: str | None = None
    transport: str | None = None


class McpCatalogFetchError(RuntimeError):
    """A catalog could not be fetched or violated the transport contract."""


class EmptyPoolError(RuntimeError):
    """Raised by :meth:`InstancePool.next` when the pool has no members.

    The caller decides whether to fall back to the code-embedded default
    URL or surface the outage. Bridges catch this and continue with the
    ``env`` / ``config`` / ``default`` resolution path so the empty
    catalog remains byte-identical to today.
    """


class InstancePool:
    """Round-robin selector across two or more enabled instances.

    ``pool.next()`` returns the next :class:`ResolvedInstance` in the
    rotation and advances the counter under an :class:`asyncio.Lock` so
    concurrent callers on the same event loop see interleaved picks.
    ``pool.snapshot()`` returns the underlying members without mutating
    the counter -- used by the operator dashboard.

    A pool is not a health checker: RFC-07 already drops unhealthy
    instances from the enabled set via the catalog's ``enabled`` bit
    and the healer's ``set_enabled`` flip. The pool trusts the caller
    to have filtered on ``enabled`` before constructing it.
    """

    def __init__(self, members: list[ResolvedInstance]) -> None:
        # Snapshot the caller's list so later mutations do not shift
        # the pool's rotation under our feet.
        self._members: tuple[ResolvedInstance, ...] = tuple(members)
        self._cursor: int = 0
        self._lock: asyncio.Lock = asyncio.Lock()

    def __len__(self) -> int:
        return len(self._members)

    def snapshot(self) -> tuple[ResolvedInstance, ...]:
        """Return the pool's members without advancing the cursor."""
        return self._members

    async def next(self) -> ResolvedInstance:
        """Return the next member in round-robin order.

        Raises :class:`EmptyPoolError` when the pool is empty so the
        caller knows to fall through to the code-embedded default
        rather than dispatching to nowhere.
        """
        if not self._members:
            raise EmptyPoolError("instance pool is empty")
        async with self._lock:
            picked = self._members[self._cursor % len(self._members)]
            self._cursor += 1
            return picked


def compact_tool_spec(raw: dict[str, Any]) -> dict[str, Any]:
    """Project one MCP ``tools/list`` entry into the prompt-builder shape.

    The three bridges each shipped a private copy of this helper (byte
    identical). It moves here so both the generic dispatcher and every
    bridge subclass consume one definition -- an operator adds a
    description length cap or a param-truncation rule here and every
    server picks it up.

    Input shape (MCP's ``tools/list``): ``{name, description,
    parameters: {properties, required}}``. Output shape (prompt
    builder's contract): ``{name, description, params: [{name, type,
    required, default, description}], required: [...]}``.
    """
    name = str(raw.get("name") or "")
    description = str(raw.get("description") or "").strip()
    schema = raw.get("parameters") or raw.get("inputSchema") or {}
    properties = schema.get("properties") or {}
    required = list(schema.get("required") or [])
    params: list[dict[str, Any]] = []
    for pname in sorted(properties.keys()):
        pspec = properties[pname] or {}
        entry: dict[str, Any] = {
            "name": pname,
            "type": pspec.get("type") or "any",
            "required": pname in required,
        }
        if "default" in pspec:
            entry["default"] = pspec["default"]
        pdesc = pspec.get("description")
        if pdesc:
            # RFC-11 zero-trust: an MCP server controls its own tool
            # descriptions, so strip prompt-injection patterns from the
            # free-text before it lands in an agent prompt (tool-poisoning
            # defense). Structural fields (name/type/required/default)
            # stay verbatim -- they drive dispatch and the approval hash.
            entry["description"] = sanitize_input(str(pdesc))[:240]
        params.append(entry)
    projected: dict[str, Any] = {
        "name": name,
        "description": sanitize_input(description)[:400],
        "params": params,
        "required": required,
        "inputSchema": schema,
    }
    for key in ("outputSchema", "annotations", "_meta"):
        value = raw.get(key)
        if isinstance(value, dict):
            projected[key] = value
    return projected


async def resolve_instance(
    *,
    module_scope: str | None,
    server_name: str,
    env_var: str,
    config_key: str,
    default_url: str,
    config_namespace: str | None = None,
    catalog: McpInstanceCatalog | None = None,
    registry: ConfigRegistry | None = None,
) -> ResolvedInstance:
    """Resolve the base URL a caller should hit for ``server_name``.

    Priority (highest first): ``env`` > ``config`` > ``catalog`` >
    ``default``. Byte-identical to
    :meth:`McpRegistryServiceBase._resolved_url` so the two callers
    (registry probe path + bridge dispatch path) never disagree on
    where the operator PATCH landed.

    Only the ``catalog`` tier carries an ``instance_id`` and
    ``capability_tags`` -- the other three tiers pre-date the catalog
    and have no row to bind. A disabled catalog row is treated as
    absent so the operator's temporary disable acts as "revert to
    the code-embedded default" rather than "dispatch to nowhere".

    On a ``ConfigRegistry`` outage the resolver logs and falls
    through to the catalog / default tiers so a broken DB never
    silently rewrites the target URL to something a bridge can't
    reach.
    """
    env_value = os.environ.get(env_var)
    if env_value:
        return ResolvedInstance(
            url=env_value.rstrip("/"),
            source=_SOURCE_ENV,
            instance_id=None,
            capability_tags=(),
            name=server_name,
            module_scope=module_scope,
        )
    reg = registry or ConfigRegistry()
    # Data scope and configuration ownership can differ (ICUHUB configuration
    # is platform-owned even when a module-scoped client performs the call).
    module_ns = (config_namespace if config_namespace is not None else module_scope) or ""
    try:
        cfg_value = await reg.get(module_ns, config_key) if module_ns else None
    except (SQLAlchemyError, OSError, RuntimeError, ValueError, TypeError) as exc:
        # ConfigRegistry outages fall through to the catalog + default
        # tiers rather than crashing every bridge call. Same policy
        # the pre-RFC-11 bridges used; logged so the operator sees
        # the config path is stale.
        _log.info(
            "mcp resolve_instance: ConfigRegistry lookup failed for %s/%s (%s: %s) "
            "-- falling back to catalog + default",
            module_scope, config_key, type(exc).__name__, exc,
        )
        cfg_value = None
    if isinstance(cfg_value, str) and cfg_value.strip():
        return ResolvedInstance(
            url=cfg_value.rstrip("/"),
            source=_SOURCE_CONFIG,
            instance_id=None,
            capability_tags=(),
            name=server_name,
            module_scope=module_scope,
        )
    row = await _catalog_row(catalog or McpInstanceCatalog(), module_scope, server_name)
    if row is not None:
        endpoint = (row.endpoint or "").strip().rstrip("/")
        if endpoint:
            return ResolvedInstance(
                url=endpoint,
                source=_SOURCE_CATALOG,
                instance_id=row.id,
                capability_tags=tuple(decode_capability_tags(row.capability_tags)),
                name=row.name,
                module_scope=row.module_scope,
                transport=row.transport,
            )
    return ResolvedInstance(
        url=default_url.rstrip("/"),
        source=_SOURCE_DEFAULT,
        instance_id=None,
        capability_tags=(),
        name=server_name,
        module_scope=module_scope,
    )


async def _catalog_row(
    catalog: McpInstanceCatalog,
    module_scope: str | None,
    server_name: str,
) -> McpServerInstance | None:
    """Return the enabled catalog row for ``(module_scope, server_name)``.

    Catalog outages are swallowed so a bridge call never fails because
    the DB is down -- the caller falls through to the code-embedded
    default. A disabled row is treated as absent so ``enabled=False``
    on the row acts as an operator temporary revert to the default.
    """
    try:
        # RFC-11 zero-trust: live dispatch resolves only APPROVED catalog
        # rows. A pending / revoked row is treated as absent so the
        # resolver falls through to env / config / default -- an
        # unapproved server can never silently serve a live call.
        row = await catalog.get_by_scope_and_name(
            module_scope, server_name, approved_only=True,
        )
    except (SQLAlchemyError, OSError, RuntimeError) as exc:
        _log.info(
            "mcp resolve_instance: catalog lookup failed for %s/%s (%s) "
            "-- falling back to default",
            module_scope, server_name, exc,
        )
        return None
    if row is None or not row.enabled:
        return None
    return row


@asynccontextmanager
async def build_recorder_context(
    recorder: Callable[..., AbstractAsyncContextManager[dict[str, Any]]] | None,
    *,
    server_id: str,
    base_url: str,
    action: str,
    instance_id: str | None,
):
    """Wrap the caller's ``record_call`` factory in a uniform envelope.

    Callers pass their module-specific ``record_call`` (a functools
    partial pre-bound to their audit-log record model). When absent
    -- tests, ad-hoc scripts -- the context manager yields an empty
    dict so the dispatch path stays untouched. Threading
    ``instance_id`` here means every subclass of :class:`McpClient`
    records the catalog row on the same code path; no bridge can
    forget to stamp it.
    """
    if recorder is None:
        # tests and ad-hoc scripts pass no recorder; yield an inert
        # ctx dict so ``ctx["status"] = ...`` from the caller still
        # works without a NoneType raise.
        yield {}
        return
    async with recorder(
        server_id=server_id,
        base_url=base_url,
        action=action,
        instance_id=instance_id,
    ) as ctx:
        yield ctx


class McpClient:
    """Generic HTTP MCP client -- the transport half of every bridge.

    Owns the URL resolver, the ``GET /tools`` catalog fetch and cache,
    the ``POST /tools/<action>`` dispatch, the JSON parse, and the
    per-call recorder. Server-specific tricks (kwarg alias maps, JADX
    rewrites, IDA auto-name coercion, android-mcp pipeline blocks,
    dedup caches, dead-worker detection, prewarm fan-out) stay on the
    bridge subclasses -- see the RFC-11 step-5 audit for which bridges
    could not collapse fully.

    Two construction shapes:

    * ``McpClient(server_id=..., base_url="http://...")`` -- fixed
      URL. Used by tests and DI paths that inject a mock transport.
    * ``McpClient(server_id=..., resolver=lambda: resolve_instance(...))``
      -- deferred resolution. The client re-runs ``resolver`` on
      first use, caches the result for the client lifetime, and
      re-resolves after :meth:`invalidate_base_url`. Bridges use
      this shape so an operator PATCH against the catalog or the
      module's ConfigRegistry key takes effect on the next call
      without a worker restart.
    """

    def __init__(
        self,
        *,
        server_id: str,
        base_url: str | None = None,
        resolver: Callable[[], Any] | None = None,
        timeout: float = 60.0,
        recorder: (
            Callable[..., AbstractAsyncContextManager[dict[str, Any]]] | None
        ) = None,
        persistent_pool: bool = False,
        transport: str | None = None,
        command: tuple[str, ...] | None = None,
        authorization_provider: McpAuthorizationProvider | None = None,
        session_namespace: str | None = None,
    ) -> None:
        self.server_id = server_id
        self._fixed_base_url: str | None = (
            base_url.rstrip("/") if base_url else None
        )
        self._resolver = resolver
        self._timeout = timeout
        self._recorder = recorder
        self._recorder_scope: ContextVar[
            tuple[str, dict[str, Any]] | None
        ] = ContextVar(f"mcp_recorder_scope_{id(self)}", default=None)
        self._resolved: ResolvedInstance | None = None
        self._spec_cache: list[dict[str, Any]] | None = None
        # ``persistent_pool`` reuses one httpx client across calls
        # (android-mcp's module-level connection pool); the default
        # opens and closes a fresh client per call, byte-identical to
        # the pre-Tier-C ida/audit bridges.
        self._persistent_pool = persistent_pool
        self._http: httpx.AsyncClient | None = None
        # Wire protocol. ``None`` defers the choice to the resolved
        # instance (a catalog row may carry its own transport), falling
        # back to the legacy bridge contract. ``mcp-http`` / ``stdio``
        # run the real Model Context Protocol through
        # :mod:`aila.platform.mcp.mcp_session`; ``command`` is the
        # spawn argv for the stdio transport.
        self._transport = transport
        self._command = command
        self._authorization_provider = authorization_provider
        self._session_namespace = session_namespace or f"mcp:{server_id}"
        self._mcp: McpSession | None = None

    async def _effective_transport(self) -> str:
        """Return the wire protocol for the next call.

        Precedence:

        1. A catalog-sourced resolution carries the row's own transport
           (an operator registers an HTTP instance of a stdio-default
           server, or vice versa) -- the row wins.
        2. A static ``stdio`` spec whose resolved endpoint is an
           ``http(s)://`` URL (operator set the env var / config key)
           means "talk to a remote instance": streamable-HTTP MCP.
        3. Otherwise the static spec's transport; the legacy bridge
           contract when none was declared.
        """
        resolved = await self.resolve()
        if resolved.source == _SOURCE_CATALOG and resolved.transport:
            return resolved.transport
        if self._transport == TRANSPORT_STDIO and resolved.url.startswith(
            ("http://", "https://"),
        ):
            return TRANSPORT_MCP_HTTP
        return self._transport or TRANSPORT_HTTP

    async def mcp_session(self) -> McpSession:
        """Return the process-shared native-MCP session for this endpoint.

        Sessions are shared per event loop by endpoint key (see
        :func:`aila.platform.mcp.mcp_session.shared_session`): a stdio
        server costs one child process and a stateful HTTP server serves
        one client per session, so bridges never open their own.
        Middleware that needs multi-request atomicity uses the returned
        session's ``affinity`` / ``state``.
        """
        if self._mcp is not None:
            return self._mcp
        transport = await self._effective_transport()
        if transport == TRANSPORT_MCP_HTTP:
            url = (await self.resolve()).url
            self._mcp = await shared_session(
                namespace=self._session_namespace,
                key=(TRANSPORT_MCP_HTTP, url),
                factory=lambda: McpHttpSession(
                    url,
                    client_name="aila",
                    client_version="1.0",
                    authorization_provider=self._authorization_provider,
                ),
            )
        elif transport == TRANSPORT_STDIO:
            command = self._command or ()
            if not command:
                raise McpStdioError(
                    f"McpClient({self.server_id}): stdio transport has no command",
                )
            self._mcp = await shared_session(
                namespace=self._session_namespace,
                key=(TRANSPORT_STDIO, *command),
                factory=lambda: McpStdioSession(command),
            )
        else:
            raise RuntimeError(
                f"McpClient({self.server_id}): transport {transport!r} "
                "has no native MCP session",
            )
        return self._mcp

    def _drop_mcp_session(self) -> None:
        """Reset the cached session so the next call re-handshakes."""
        self._mcp = None

    def invalidate_base_url(self) -> None:
        """Drop the cached resolution so the next call re-runs ``resolver``.

        Optional escape hatch for operators who PATCH the catalog row
        or the ConfigRegistry key mid-run -- the bridge instance still
        picks up the new value without a worker restart. Also drops the
        native-MCP session: for ``mcp-http`` the session is bound to the
        old URL (and the server's session table), so a re-resolved base
        URL must re-handshake.
        """
        self._resolved = None
        self._drop_mcp_session()

    def invalidate_spec_cache(self) -> None:
        """Drop the cached tool catalogue so the next list re-fetches.

        Mirrors :meth:`invalidate_base_url`. A middleware that governs
        its own catalogue freshness (audit-mcp's class-level TTL) calls
        this to force the client's per-client spec cache to refetch on
        the next :meth:`list_tool_specs`.
        """
        self._spec_cache = None

    async def resolve(self) -> ResolvedInstance:
        """Return the cached :class:`ResolvedInstance` or resolve fresh.

        ``base_url`` supplied at construction wins forever (tests + DI)
        and yields a synthetic ``ResolvedInstance(source='default',
        instance_id=None)`` so the dispatch path shape stays uniform.
        """
        if self._fixed_base_url is not None:
            return ResolvedInstance(
                url=self._fixed_base_url,
                source=_SOURCE_DEFAULT,
                instance_id=None,
                capability_tags=(),
                name=self.server_id,
            )
        if self._resolved is not None:
            return self._resolved
        if self._resolver is None:
            raise RuntimeError(
                f"McpClient({self.server_id}): no base_url and no resolver",
            )
        resolved = self._resolver()
        if asyncio.iscoroutine(resolved):
            resolved = await resolved
        if not isinstance(resolved, ResolvedInstance):
            raise TypeError(
                f"McpClient({self.server_id}): resolver returned "
                f"{type(resolved).__name__}, expected ResolvedInstance",
            )
        self._resolved = resolved
        return resolved

    async def base_url(self) -> str:
        """Return the URL, resolving via ``resolver`` on first call."""
        return (await self.resolve()).url

    async def instance_id(self) -> str | None:
        """Return the catalog row id, or ``None`` for env/config/default tiers."""
        return (await self.resolve()).instance_id

    async def list_tool_specs(
        self, *, context: McpRequestContext | None = None,
    ) -> list[dict[str, Any]]:
        """Fetch and cache only a successfully decoded tool catalogue.

        A valid empty ``tools`` array is cached.  Transport, HTTP, JSON, and
        protocol failures raise :class:`McpCatalogFetchError` instead, so no
        caller can mistake an outage for an empty catalog or pin its hash.
        """
        if self._spec_cache is not None and self._authorization_provider is None:
            return self._spec_cache
        if await self._effective_transport() != TRANSPORT_HTTP:
            request_context = context or McpRequestContext(method="tools/list")
            try:
                session = await self.mcp_session()
                raw_tools = await session.list_tools(
                    timeout=self._timeout, context=request_context,
                )
                specs = [
                    compact_tool_spec(t)
                    for t in redact_icuhub_sensitive(raw_tools)
                ]
            except (
                McpHttpError,
                McpStdioError,
                McpProtocolError,
                httpx.HTTPError,
                TypeError,
                ValueError,
            ) as exc:
                safe_error = str(redact_icuhub_sensitive(str(exc)))[:400]
                _log.warning(
                    "mcp_client %s: MCP catalog fetch failed (%s)",
                    self.server_id, safe_error,
                )
                raise McpCatalogFetchError(
                    f"MCP catalog fetch failed for {self.server_id}",
                ) from exc
            if self._authorization_provider is None:
                self._spec_cache = specs
            return specs
        resolved = await self.resolve()
        url = f"{resolved.url}/tools"
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.get(url)
            if resp.status_code >= 400:
                raise McpCatalogFetchError(
                    f"Catalog HTTP {resp.status_code} for {self.server_id}",
                )
            raw = resp.json()
        except McpCatalogFetchError:
            raise
        except (httpx.HTTPError, ValueError) as exc:
            safe_error = str(redact_icuhub_sensitive(str(exc)))[:400]
            _log.warning(
                "mcp_client %s: catalog fetch failed (%s)",
                self.server_id, safe_error,
            )
            raise McpCatalogFetchError(
                f"Catalog fetch failed for {self.server_id}",
            ) from exc
        # Accept a bare list or a {"tools": [...]} envelope.  Every other
        # shape is a protocol failure, including an error object.
        if isinstance(raw, dict):
            raw = raw.get("tools")
        if not isinstance(raw, list) or any(not isinstance(tool, dict) for tool in raw):
            raise McpCatalogFetchError(
                f"Catalog for {self.server_id} did not contain a valid tools array",
            )
        specs = [
            compact_tool_spec(tool)
            for tool in redact_icuhub_sensitive(raw)
        ]
        if self._authorization_provider is None:
            self._spec_cache = specs
            return self._spec_cache
        return specs

    @asynccontextmanager
    async def recorder_context(self, action: str, *, reentrant: bool = False):
        """Open the single audit-log envelope for one ``forward`` call.

        Resolves the instance (for ``base_url`` + ``instance_id``) then
        delegates to :func:`build_recorder_context`. A middleware wraps
        its whole ``forward`` in one ``recorder_context`` and threads the
        yielded ``ctx`` into the primary :meth:`post` so exactly one row
        is written per call with the final outcome. Secondary poll, prewarm,
        and fallback calls use :meth:`post` without a ``ctx``. ``reentrant=True``
        lets audit middleware share this envelope between its outer local/cache
        path and nested transport section; the default preserves independent
        rows for concurrent fan-out in other middleware.
        """
        active = self._recorder_scope.get()
        if reentrant and active is not None and active[0] == action:
            # Middleware may wrap local validation/cache handling around the
            # transport's recorded section. Reuse the task-local envelope so
            # one logical tool call still produces exactly one audit row.
            yield active[1]
            return
        resolved = await self.resolve()
        async with build_recorder_context(
            self._recorder,
            server_id=self.server_id,
            base_url=resolved.url,
            action=action,
            instance_id=resolved.instance_id,
        ) as ctx:
            ctx.setdefault("http_status", None)
            ctx.setdefault("error_excerpt", None)
            ctx.setdefault("args", None)
            ctx.setdefault("result_bytes", None)
            ctx.setdefault("error_kind", None)
            ctx.setdefault("cached", False)
            token = self._recorder_scope.set((action, ctx))
            try:
                yield ctx
            finally:
                self._recorder_scope.reset(token)

    async def _pooled_client(self) -> httpx.AsyncClient:
        """Return the reused pool client, creating it on first use.

        Only reached when ``persistent_pool`` is set. The client carries
        a connection pool sized to match android-mcp's module-level pool
        (100 connections, 20 keep-alive); the per-call timeout is passed
        on each request rather than baked into the client so a slow tool
        does not inherit a fast client's deadline.
        """
        if self._http is None or self._http.is_closed:
            self._http = httpx.AsyncClient(
                limits=httpx.Limits(
                    max_connections=100, max_keepalive_connections=20,
                ),
            )
        return self._http

    async def _http_post(
        self, url: str, payload: dict[str, Any], timeout: float,
    ) -> httpx.Response:
        """POST ``payload`` to ``url`` via the pool or a fresh client.

        ``headers`` dict is populated by the otel propagator when
        ``platform.otel_enabled`` is on -- injecting the active span's
        W3C ``traceparent`` / ``tracestate`` so the downstream MCP
        server (audit-mcp / semble / ...) can stitch its
        own spans onto the caller's trace. When otel is absent or the
        flag is off, :func:`inject_trace_context` is a no-op and the
        headers dict stays empty -- httpx sends the same bytes as the
        pre-otel path (RFC #160).
        """
        headers: dict[str, str] = {}
        inject_trace_context(headers)
        if self._persistent_pool:
            client = await self._pooled_client()
            return await client.post(
                url, json=payload, headers=headers, timeout=timeout,
            )
        async with httpx.AsyncClient(timeout=timeout) as client:
            return await client.post(url, json=payload, headers=headers)

    async def aclose(self) -> None:
        """Close the pool client; release (not close) the shared MCP session.

        The native-MCP session is process-shared across bridges (see
        :meth:`mcp_session`); closing it here would kill the stdio child
        or HTTP session other bridges are using. Shutdown closes shared
        sessions via :func:`aila.platform.mcp.mcp_session.close_shared_sessions`.
        """
        if self._http is not None and not self._http.is_closed:
            await self._http.aclose()
        self._http = None
        self._mcp = None

    async def post(
        self,
        action: str,
        payload: dict[str, Any],
        *,
        timeout: float | None = None,
        ctx: dict[str, Any] | None = None,
        context: McpRequestContext | None = None,
    ) -> dict[str, Any]:
        """POST ``/tools/<action>`` and return the normalised JSON body.

        The raw transport primitive: no audit-log row is written here.
        Pass ``ctx`` (from :meth:`recorder_context`) for the one call
        that should be recorded; omit it for secondary calls (poll
        retries, prewarm, fallbacks). Network failures and non-JSON
        responses collapse into the uniform ``{"status": "error",
        "error": "..."}`` envelope so the caller never branches on the
        transport layer. Every recorded call is annotated with bounded
        canonical arguments, normalized result size, and a deterministic
        error kind; structured in-payload errors always feed the excerpt.

        Wrapped in a GenAI ``execute_tool`` span (RFC #160) so the
        outbound httpx call carries this span's W3C ``traceparent`` --
        the downstream MCP server attaches its own spans as children.
        The wrapper is a no-op when otel is unavailable or the flag is
        off, so this dispatch stays byte-identical to the base install.
        """
        span_attrs: dict[str, Any] = {
            "gen_ai.tool.name": action,
            "aila.mcp.server_id": self.server_id,
        }
        if ctx is not None:
            ctx["args"] = _canonical_args_json(payload)
            ctx["cached"] = bool(ctx.get("cached", False))
        with gen_ai_span(
            GEN_AI_OPERATION_EXECUTE_TOOL,
            attributes=span_attrs,
        ) as _span:
            started = time.perf_counter()
            try:
                body = redact_icuhub_sensitive(await self._post_impl(
                    action,
                    payload,
                    timeout=timeout,
                    ctx=ctx,
                    span=_span,
                    context=context,
                ))
                if ctx is not None and ctx.get("error_excerpt"):
                    ctx["error_excerpt"] = str(redact_icuhub_sensitive(
                        ctx["error_excerpt"],
                    ))[:_ERROR_EXCERPT_MAX]
                if ctx is not None:
                    ctx["result_bytes"] = _payload_bytes(body)
                    status = body.get("status") if isinstance(body, dict) else None
                    http_status = ctx.get("http_status")
                    failed = (
                        ctx.get("status") == "error"
                        or status in ("error", "unsupported")
                        or (
                            status is not None
                            and status not in (
                                "ready", "completed", "ok",
                                "pending", "queued", "running", "pending_approval",
                            )
                        )
                        or (isinstance(http_status, int) and http_status >= 400)
                    )
                    if failed:
                        excerpt = _payload_error_excerpt(body)
                        if excerpt and not ctx.get("error_excerpt"):
                            ctx["error_excerpt"] = excerpt
                        ctx["status"] = "error"
                        supplied_kind = body.get("error_kind") if isinstance(body, dict) else None
                        ctx["error_kind"] = (
                            supplied_kind
                            if isinstance(supplied_kind, str) and supplied_kind
                            else ctx.get("error_kind")
                            or _classify_error_kind(ctx.get("error_excerpt"))
                        )
                        if isinstance(body, dict) and isinstance(http_status, int) and http_status >= 400:
                            body["status"] = "error"
                    else:
                        ctx["error_kind"] = None
                        if status in ("ready", "completed", "ok"):
                            ctx["status"] = "ready"
                        elif status in ("pending", "queued", "running", "pending_approval"):
                            ctx["status"] = "pending"
                return body
            finally:
                _span.set_attribute(
                    "aila.mcp.latency_ms",
                    (time.perf_counter() - started) * 1000.0,
                )

    async def _post_impl(
        self,
        action: str,
        payload: dict[str, Any],
        *,
        timeout: float | None,
        ctx: dict[str, Any] | None,
        span: Any,
        context: McpRequestContext | None = None,
    ) -> dict[str, Any]:
        """Inner body of :meth:`post` -- kept separate so the outer span
        wrapper reads cleanly. Semantics are byte-identical to the
        pre-#160 dispatch for the legacy transport; native MCP
        transports delegate to :meth:`_post_mcp_impl`.
        """
        if await self._effective_transport() != TRANSPORT_HTTP:
            return await self._post_mcp_impl(
                action,
                payload,
                timeout=timeout,
                ctx=ctx,
                span=span,
                context=context,
            )
        resolved = await self.resolve()
        base = resolved.url
        url = f"{base}/tools/{action}"
        span.set_attribute("aila.mcp.instance_source", resolved.source)
        if resolved.instance_id is not None:
            span.set_attribute("aila.mcp.instance_id", resolved.instance_id)
        effective_timeout = timeout if timeout is not None else self._timeout
        try:
            resp = await self._http_post(url, payload, effective_timeout)
        except httpx.ConnectError as exc:
            if ctx is not None:
                ctx["status"] = "error"
                ctx["error_excerpt"] = str(exc)[:400]
            return {
                "status": "error",
                "error": f"Cannot reach {self.server_id} at {base}: {exc}",
            }
        except httpx.TimeoutException as exc:
            if ctx is not None:
                ctx["status"] = "error"
                ctx["error_excerpt"] = str(exc)[:400]
            return {
                "status": "error",
                "error": (
                    f"Timeout ({effective_timeout}s) calling "
                    f"{self.server_id}.{action}: {exc}"
                ),
            }
        if ctx is not None:
            ctx["http_status"] = resp.status_code
        try:
            body = resp.json()
        except ValueError as exc:
            if ctx is not None:
                ctx["status"] = "error"
                ctx["error_excerpt"] = str(exc)[:400]
            return {
                "status": "error",
                "error": (
                    f"Non-JSON response from {self.server_id}.{action}: "
                    f"{resp.text[:200]}"
                ),
            }
        if not isinstance(body, dict):
            # A bare list / scalar body wraps into the uniform
            # envelope so the caller can index status uniformly.
            body = {"status": "ready", "result": body}
        status = body.get("status")
        if status in ("ready", "completed", "ok"):
            if ctx is not None:
                ctx["status"] = "ready"
        elif status in ("pending", "queued", "running"):
            if ctx is not None:
                ctx["status"] = "pending"
        elif status == "error":
            if ctx is not None:
                ctx["status"] = "error"
                err = body.get("error")
                if isinstance(err, str):
                    ctx["error_excerpt"] = err[:400]
        elif status == "unsupported":
            reason = body.get("reason")
            if ctx is not None:
                ctx["status"] = "error"
                if isinstance(reason, str):
                    ctx["error_excerpt"] = reason[:400]
            _log.info(
                "mcp_client %s: tool %s unsupported on backend -- %s",
                self.server_id, action,
                str(redact_icuhub_sensitive(reason))[:400]
                if isinstance(reason, str) else "",
            )
        elif status is None:
            # HTTP 2xx + no status field is the documented MCP
            # success shape for tools that return a bare result
            # dict (list_functions, binary_metadata, etc.). Inject
            # ready so downstream success-whitelists never see a
            # missing key that reads as failure.
            if resp.status_code < 400:
                if ctx is not None:
                    ctx["status"] = "ready"
                body = {**body, "status": "ready"}
            elif ctx is not None:
                ctx["status"] = "error"
        else:
            # Unknown non-standard status -- log once and treat as
            # error rather than silently masking a partial-failure.
            _log.warning(
                "mcp_client %s: unknown payload status %r "
                "(HTTP %d) on action %s -- coercing to error",
                self.server_id, redact_icuhub_sensitive(status), resp.status_code, action,
            )
            if ctx is not None:
                ctx["status"] = "error"
        return body

    async def _post_mcp_impl(
        self,
        action: str,
        payload: dict[str, Any],
        *,
        timeout: float | None,
        ctx: dict[str, Any] | None,
        span: Any,
        context: McpRequestContext | None = None,
    ) -> dict[str, Any]:
        """Dispatch one ``tools/call`` over a native MCP transport.

        Maps the MCP result onto the legacy bridge envelope so every
        downstream consumer (middleware, adapters, tool_executor) keeps
        one shape:

        * ``isError: true`` -> ``{"status": "error", "error": <text>}``.
          REA returns its canonical error diagnostic as JSON text;
          it is passed through verbatim so auto-steering and the agent
          see the server's own remediation.
        * success -> the first text content item parsed as JSON. A dict
          body passes through with ``status: "ready"`` injected when
          absent (same convention as the legacy no-status branch);
          non-JSON text wraps as ``{"status": "ready", "result": text}``.
        * ``structuredContent`` (when present) is attached under
          ``_mcp_structured`` so adapters can reach the typed Evidence
          record without re-parsing the text projection.
        """
        resolved = await self.resolve()
        base = resolved.url
        span.set_attribute("aila.mcp.instance_source", resolved.source)
        if resolved.instance_id is not None:
            span.set_attribute("aila.mcp.instance_id", resolved.instance_id)
        effective_timeout = timeout if timeout is not None else self._timeout
        session = await self.mcp_session()
        try:
            result = await session.call_tool(
                action,
                payload,
                timeout=effective_timeout,
                context=context or McpRequestContext(method="tools/call"),
            )
        except (McpHttpError, McpStdioError, httpx.HTTPError) as exc:
            message = str(exc)
            if ctx is not None:
                ctx["status"] = "error"
                ctx["error_excerpt"] = message[:400]
            if "timeout" in message.lower():
                error = (
                    f"Timeout ({effective_timeout}s) calling "
                    f"{self.server_id}.{action}: {message}"
                )
            else:
                error = f"Cannot reach {self.server_id} at {base}: {message}"
            return {"status": "error", "error": error}
        if result.get("isError"):
            error_text = self._mcp_text_content(result)
            if error_text is None and isinstance(
                result.get("structuredContent"), (dict, list),
            ):
                try:
                    error_text = json.dumps(result["structuredContent"])[:2000]
                except (TypeError, ValueError):
                    error_text = None
            if error_text is None:
                error_text = f"{self.server_id}.{action} returned isError"
            if ctx is not None:
                ctx["status"] = "error"
                ctx["error_excerpt"] = error_text[:400]
            return {"status": "error", "error": error_text}
        structured = result.get("structuredContent")
        text = self._mcp_text_content(result)
        body: dict[str, Any]
        parsed: Any = None
        if text:
            try:
                parsed = json.loads(text)
            except ValueError:
                parsed = None
        if isinstance(parsed, dict):
            body = parsed
            if "status" not in body:
                body["status"] = "ready"
        elif parsed is not None:
            body = {"status": "ready", "result": parsed}
        elif text:
            body = {"status": "ready", "result": text}
        else:
            body = {"status": "ready", "result": None}
        if structured is not None:
            body["_mcp_structured"] = structured
        if ctx is not None:
            ctx["status"] = "ready" if body.get("status") == "ready" else str(
                body.get("status"),
            )
        return body

    @staticmethod
    def _mcp_text_content(result: dict[str, Any]) -> str | None:
        """Return the concatenated text content items of a ``tools/call`` result."""
        content = result.get("content")
        if not isinstance(content, list):
            return None
        parts = [
            item.get("text")
            for item in content
            if isinstance(item, dict)
            and item.get("type") == "text"
            and isinstance(item.get("text"), str)
        ]
        if not parts:
            return None
        return "\n".join(parts)

    async def call_tool(
        self,
        action: str,
        payload: dict[str, Any],
        *,
        timeout: float | None = None,
        context: McpRequestContext | None = None,
    ) -> dict[str, Any]:
        """POST ``/tools/<action>`` and record one audit row.

        The single-call convenience path: :meth:`recorder_context` +
        :meth:`post`. Middleware plugins that need retry / fallback /
        fan-out loops call :meth:`post` directly so only the primary
        call is recorded. Byte-identical to the pre-Tier-C dispatch.
        """
        async with self.recorder_context(action) as ctx:
            return await self.post(
                action, payload, timeout=timeout, ctx=ctx, context=context,
            )

    async def health(
        self, *, context: McpRequestContext | None = None,
    ) -> dict[str, Any]:
        """Best-effort readiness probe for the operator's readiness UI.

        Legacy ``http`` transport: ``GET /health``. Native MCP
        transports: a ``tools/list`` round-trip (no cheaper spec-level
        ping exists in the protocol). Failure returns the uniform
        ``{"status": "error", "error": "Unreachable: ..."}`` envelope --
        the ``Unreachable:`` prefix keeps the infra classifier and
        failover routing aligned with the legacy probe.
        """
        resolved = await self.resolve()
        if await self._effective_transport() != TRANSPORT_HTTP:
            try:
                session = await self.mcp_session()
                tools = await session.list_tools(timeout=10.0, context=context)
            except (McpHttpError, McpStdioError, httpx.HTTPError) as exc:
                return {
                    "status": "error",
                    "error": f"Unreachable: {resolved.url}: {exc}",
                }
            return {"status": "ready", "tools": len(tools)}
        url = f"{resolved.url}/health"
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                resp = await client.get(url)
            data = resp.json()
        except (httpx.HTTPError, ValueError):
            return {"status": "error", "error": f"Unreachable: {url}"}
        if not isinstance(data, dict):
            return {"status": "ready", "result": data}
        return data
