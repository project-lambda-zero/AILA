"""Request-scoped, personal ICUHUB MCP access.

The gateway is deliberately not registered as a process-global bridge. Every
catalog lookup and call revalidates the bound execution principal, and every
HTTP write obtains a fresh single-use token through the shared token broker.
Only nonsecret identity material partitions the bounded session/catalog LRU.
"""
from __future__ import annotations

import asyncio
import copy
import hashlib
import importlib
import json
import logging
import math
import time
import weakref
from collections import OrderedDict
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

from redis.exceptions import RedisError

from aila.platform.mcp.client import McpClient
from aila.platform.mcp.icuhub_safety import (
    IcuHubSecretArgumentError,
    assert_safe_agent_arguments,
    is_credential_management_operation,
    redact_icuhub_sensitive,
)
from aila.platform.mcp.instance_catalog import TRANSPORT_MCP_HTTP
from aila.platform.mcp.mcp_session import McpRequestContext, close_shared_session
from aila.platform.mcp.tool_hash import (
    ToolDescriptionMismatchError,
    invalidate_tool_hash_namespace,
    snapshot_tool_hashes,
    verify_or_record_tool_specs,
)
from aila.platform.services.icuhub import (
    ICUHUB_EXECUTION_PRINCIPAL,
    IcuHubDeploymentIdentity,
    IcuHubDeploymentIdentityMismatchError,
    IcuHubExecutionPrincipal,
    IcuHubGrantInactiveError,
    IcuHubGrantNotFoundError,
    IcuHubGrantRequiredError,
    IcuHubPrincipalError,
    IcuHubRequestError,
    IcuHubTokenBroker,
    IcuHubUnavailableError,
    icuhub_invalidations,
    normalize_deployment_identity,
    register_icuhub_invalidation_listener,
    resolve_icuhub_principal,
)

__all__ = [
    "ICUHUB_MCP_SCOPE",
    "ICUHUB_NONTERMINAL_STATES",
    "ICUHUB_SERVER_ID",
    "ICUHUB_TERMINAL_FAILURE_STATES",
    "ICUHUB_TERMINAL_SUCCESS_STATES",
    "ICUHUB_UNKNOWN_OUTCOME_STATE",
    "IcuHubMcpGateway",
    "IcuHubSchemaError",
    "current_icuhub_call_principal",
    "invalidate_principal",
    "list_current_icuhub_tool_specs",
    "start_icuhub_invalidation_listener",
]

ICUHUB_SERVER_ID = "icuhub"
ICUHUB_MCP_SCOPE = "connections:read operations:execute actions:execute"
_INTERNAL_IDEMPOTENCY_NAMESPACE = "_aila_icuhub_idempotency_namespace"
_CATALOG_TTL_SECONDS = 30.0
_CATALOG_CAPACITY = 64
_MAX_RESULT_CHARS = 256 * 1024
_MAX_SCHEMA_DEPTH = 40
_MAX_PATTERN_CHARS = 512
_MAX_PATTERN_INPUT_CHARS = 4096
_REGEX_TIMEOUT_SECONDS = 0.025
_INVALIDATION_RETRY_SECONDS = 5.0
_GRANT_ABSENCE_ERRORS = (
    IcuHubGrantRequiredError,
    IcuHubGrantNotFoundError,
    IcuHubGrantInactiveError,
)
_SERVICE_ERRORS = (
    IcuHubPrincipalError,
    IcuHubRequestError,
    IcuHubUnavailableError,
    OSError,
    RuntimeError,
    ValueError,
    TypeError,
)

_log = logging.getLogger(__name__)


class IcuHubSchemaError(ValueError):
    """An ICUHUB tool schema, argument set, or structured result is invalid."""


@dataclass(frozen=True, slots=True)
class _CatalogEntry:
    expires_at: float
    specs: tuple[dict[str, Any], ...]


# Catalog entries contain schemas only -- never tokens, arguments, or results.
_CATALOGS: weakref.WeakKeyDictionary[
    asyncio.AbstractEventLoop,
    OrderedDict[tuple[str, ...], _CatalogEntry],
] = weakref.WeakKeyDictionary()
_SESSION_KEYS: weakref.WeakKeyDictionary[
    asyncio.AbstractEventLoop,
    OrderedDict[tuple[str, ...], None],
] = weakref.WeakKeyDictionary()
_CATALOG_LOCKS: weakref.WeakKeyDictionary[
    asyncio.AbstractEventLoop, asyncio.Lock
] = weakref.WeakKeyDictionary()
_INVALIDATION_UNREGISTER: weakref.WeakKeyDictionary[
    asyncio.AbstractEventLoop, Any
] = weakref.WeakKeyDictionary()
_INVALIDATION_LOCKS: weakref.WeakKeyDictionary[
    asyncio.AbstractEventLoop, asyncio.Lock
] = weakref.WeakKeyDictionary()


async def current_icuhub_call_principal(
    *,
    user_id: str | None = None,
    team_id: str | None = None,
    grant_id: str | None = None,
) -> IcuHubExecutionPrincipal | None:
    """Resolve and revalidate the exact personal grant for this call.

    A bound execution identity supplies the default user/grant. Console callers
    may supply their authenticated user explicitly. API-key/system work has no
    user and therefore receives no personal grant. Re-linking changes grant_id,
    so a stale bound grant cannot select the replacement connection/catalog.
    """
    bound = ICUHUB_EXECUTION_PRINCIPAL.get()
    if bound is not None:
        if user_id is not None and bound.user_id != user_id:
            raise IcuHubPrincipalError("ICUHUB execution principal does not match the caller")
        if team_id is not None and bound.team_id != team_id:
            raise IcuHubPrincipalError("ICUHUB execution team does not match the caller")
        if grant_id is not None and bound.grant_id != grant_id:
            raise IcuHubPrincipalError("ICUHUB execution grant does not match the caller")
        user_id = bound.user_id
        team_id = bound.team_id
        grant_id = bound.grant_id
    if user_id is None:
        return None
    principal: IcuHubExecutionPrincipal | None = None
    try:
        principal = await resolve_icuhub_principal(
            user_id,
            team_id=team_id,
            grant_id=grant_id,
        )
    except IcuHubGrantRequiredError as exc:
        # No personal link means no personal tools. Other grant failures
        # propagate to the typed gateway error instead of masquerading as
        # an unlinked account.
        _log.info(
            "personal ICUHUB tools unavailable because no grant is linked (%s)",
            type(exc).__name__,
        )
    return principal


def _namespace_key(
    principal: IcuHubExecutionPrincipal,
    *,
    base_url: str,
    client_id: str,
) -> tuple[str, ...]:
    identity = normalize_deployment_identity(
        IcuHubDeploymentIdentity(
            base_url=base_url,
            client_id=client_id,
        ),
    )
    base_url = identity.base_url
    client_id = identity.client_id
    parsed = urlsplit(base_url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise IcuHubUnavailableError("ICUHUB base_url must be an absolute HTTP(S) URL")
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise IcuHubUnavailableError("ICUHUB base_url must not contain credentials, query, or fragment")
    origin = f"{parsed.scheme.lower()}://{parsed.netloc.lower()}"
    if not client_id:
        raise IcuHubUnavailableError("ICUHUB deployment client_id is not configured")
    return (
        origin,
        client_id,
        principal.user_id,
        principal.team_id or "",
        principal.icuhub_subject,
        principal.grant_id,
        base_url,
    )


def _session_namespace(namespace_key: tuple[str, ...]) -> str:
    digest = hashlib.sha256(
        json.dumps(namespace_key, separators=(",", ":")).encode("utf-8"),
    ).hexdigest()
    return "icuhub-personal:" + digest


async def _close_session_key(namespace_key: tuple[str, ...]) -> None:
    await close_shared_session(
        namespace=_session_namespace(namespace_key),
        key=(TRANSPORT_MCP_HTTP, namespace_key[-1]),
    )


async def _track_session_key(namespace_key: tuple[str, ...]) -> None:
    loop = asyncio.get_running_loop()
    lock = _CATALOG_LOCKS.setdefault(loop, asyncio.Lock())
    evicted: list[tuple[str, ...]] = []
    async with lock:
        keys = _SESSION_KEYS.setdefault(loop, OrderedDict())
        keys[namespace_key] = None
        keys.move_to_end(namespace_key)
        while len(keys) > _CATALOG_CAPACITY:
            old_key, _ = keys.popitem(last=False)
            evicted.append(old_key)
    for old_key in evicted:
        await _close_session_key(old_key)


def _namespace_matches_principal(
    key: tuple[str, ...],
    principal: IcuHubExecutionPrincipal,
) -> bool:
    return len(key) >= 6 and (
        key[2] == principal.user_id
        and key[4] == principal.icuhub_subject
        and key[5] == principal.grant_id
    )


def _principal_pin_namespaces(principal: IcuHubExecutionPrincipal) -> set[str]:
    """Find exact existing hash pins even after their catalog LRU entry aged out."""
    namespaces: set[str] = set()
    for (scope, server, namespace), _ in snapshot_tool_hashes().items():
        if scope != "personal" or server != ICUHUB_SERVER_ID:
            continue
        if _namespace_matches_principal(tuple(namespace.split("\0")), principal):
            namespaces.add(namespace)
    return namespaces


async def invalidate_principal(principal: IcuHubExecutionPrincipal) -> None:
    """Close this loop's exact grant sessions and remove catalogs/hash pins.

    Every step is idempotent.  All matches are attempted even if one close
    fails, and the first failure is re-raised so the account coordinator can
    retry cleanup without changing the committed link state.
    """
    loop = asyncio.get_running_loop()
    lock = _CATALOG_LOCKS.setdefault(loop, asyncio.Lock())
    pin_namespaces = _principal_pin_namespaces(principal)
    async with lock:
        catalogs = _CATALOGS.get(loop)
        session_keys = _SESSION_KEYS.get(loop)
        matches = list(dict.fromkeys([
            *(key for key in (catalogs or {}) if _namespace_matches_principal(key, principal)),
            *(key for key in (session_keys or {}) if _namespace_matches_principal(key, principal)),
        ]))
        pin_namespaces.update("\0".join(key) for key in matches)
        if catalogs is not None:
            for key in matches:
                catalogs.pop(key, None)

    failures: list[BaseException] = []
    for key in matches:
        try:
            await _close_session_key(key)
        except (OSError, RuntimeError) as exc:
            failures.append(exc)
        else:
            # Keep failed keys registered so a later account cleanup retry
            # closes the same session instead of losing its only reference.
            if session_keys is not None:
                async with lock:
                    session_keys.pop(key, None)
    for namespace in pin_namespaces:
        invalidate_tool_hash_namespace(
            "personal",
            ICUHUB_SERVER_ID,
            namespace,
        )
    if failures:
        raise RuntimeError(
            "ICUHUB session cleanup failed for an invalidated grant",
        ) from failures[0]


async def _ensure_invalidation_listener() -> None:
    loop = asyncio.get_running_loop()
    if loop in _INVALIDATION_UNREGISTER:
        return
    lock = _INVALIDATION_LOCKS.setdefault(loop, asyncio.Lock())
    async with lock:
        if loop in _INVALIDATION_UNREGISTER:
            return
        loop_ref = weakref.ref(loop)
        unregister_holder: dict[str, Any] = {}

        async def on_invalidation(principal: IcuHubExecutionPrincipal) -> None:
            target = loop_ref()
            if target is None or target.is_closed():
                unregister = unregister_holder.get("unregister")
                if unregister is not None:
                    unregister()
                return
            if asyncio.get_running_loop() is target:
                await invalidate_principal(principal)
                return
            scheduled = asyncio.run_coroutine_threadsafe(
                invalidate_principal(principal), target,
            )
            if target.is_running():
                # The notification runs on another loop/thread.  Await the
                # target-loop cleanup so cleanup failures remain retryable.
                await asyncio.wrap_future(scheduled)
            else:
                # A not-yet-started loop has no in-flight work.  Queue cleanup
                # ahead of its subsequent tasks instead of touching loop-owned
                # dictionaries from this thread.
                scheduled.add_done_callback(lambda future: future.exception())

        unregister = await register_icuhub_invalidation_listener(on_invalidation)
        unregister_holder["unregister"] = unregister
        _INVALIDATION_UNREGISTER[loop] = unregister



async def _run_icuhub_invalidation_listener() -> None:
    """Keep the peer-process subscription alive across transient Redis faults."""
    while True:
        try:
            await icuhub_invalidations.listen()
        except asyncio.CancelledError:
            raise
        except (RedisError, OSError, RuntimeError, TimeoutError) as exc:
            _log.warning(
                "ICUHUB invalidation listener reconnecting after %s",
                type(exc).__name__,
            )
        await asyncio.sleep(_INVALIDATION_RETRY_SECONDS)


def start_icuhub_invalidation_listener() -> asyncio.Task[None]:
    """Start one supervised listener task for this API/worker process."""
    task = asyncio.create_task(
        _run_icuhub_invalidation_listener(),
        name="icuhub-principal-invalidation",
    )

    def report_exit(completed: asyncio.Task[None]) -> None:
        if completed.cancelled():
            return
        error = completed.exception()
        if error is not None:
            _log.error(
                "ICUHUB invalidation listener stopped unexpectedly (%s)",
                type(error).__name__,
            )

    task.add_done_callback(report_exit)
    return task


def _canonical_json(value: Any) -> str:
    try:
        return json.dumps(
            value,
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=False,
            allow_nan=False,
        )
    except (TypeError, ValueError) as exc:
        raise IcuHubSchemaError("ICUHUB arguments must be finite JSON values") from exc


def _schema_type_matches(value: Any, expected: str) -> bool:
    if expected == "object":
        return isinstance(value, dict)
    if expected == "array":
        return isinstance(value, list)
    if expected == "string":
        return isinstance(value, str)
    if expected == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if expected == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if expected == "boolean":
        return isinstance(value, bool)
    if expected == "null":
        return value is None
    raise IcuHubSchemaError(f"Unsupported ICUHUB JSON Schema type {expected!r}")


def _resolve_schema_ref(schema: Mapping[str, Any], root: Mapping[str, Any]) -> Mapping[str, Any]:
    reference = schema.get("$ref")
    if reference is None:
        return schema
    if not isinstance(reference, str) or not reference.startswith("#/"):
        raise IcuHubSchemaError("Only local ICUHUB JSON Schema references are supported")
    current: Any = root
    for raw_part in reference[2:].split("/"):
        part = raw_part.replace("~1", "/").replace("~0", "~")
        if not isinstance(current, Mapping) or part not in current:
            raise IcuHubSchemaError("ICUHUB JSON Schema reference does not resolve")
        current = current[part]
    if not isinstance(current, Mapping):
        raise IcuHubSchemaError("ICUHUB JSON Schema reference is not an object")
    return current


def _schema_number(
    schema: Mapping[str, Any],
    keyword: str,
    *,
    path: str,
) -> int | float | None:
    value = schema.get(keyword)
    if value is None:
        return None
    if (
        isinstance(value, bool)
        or not isinstance(value, (int, float))
        or not math.isfinite(value)
    ):
        raise IcuHubSchemaError(f"{path}: schema {keyword} must be a finite number")
    return value


def _schema_nonnegative_integer(
    schema: Mapping[str, Any],
    keyword: str,
    *,
    path: str,
) -> int | None:
    value = schema.get(keyword)
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise IcuHubSchemaError(
            f"{path}: schema {keyword} must be a non-negative integer",
        )
    return value


def _bounded_pattern_search(pattern: str, value: str, *, path: str) -> Any:
    """Evaluate an untrusted regex with both time and input bounds.

    The optional ``regex`` engine provides an internal deadline even when this
    synchronous validator is used directly.  Gateway calls additionally run
    validation in a worker thread, keeping the event loop free.  Without that
    engine, patterns fail closed rather than falling back to stdlib
    catastrophic backtracking.
    """
    if len(pattern) > _MAX_PATTERN_CHARS:
        raise IcuHubSchemaError(f"{path}: schema pattern is too large")
    if len(value) > _MAX_PATTERN_INPUT_CHARS:
        raise IcuHubSchemaError(f"{path}: string exceeds the pattern input limit")
    try:
        engine: Any = importlib.import_module("regex")
    except ImportError as exc:
        raise IcuHubSchemaError(
            f"{path}: schema patterns require a timeout-capable regex engine",
        ) from exc
    try:
        return engine.search(pattern, value, timeout=_REGEX_TIMEOUT_SECONDS)
    except TimeoutError as exc:
        raise IcuHubSchemaError(f"{path}: schema pattern exceeded its time limit") from exc
    except engine.error as exc:
        raise IcuHubSchemaError(f"{path}: schema pattern is invalid") from exc


def _validate_json_schema(
    value: Any,
    schema: Mapping[str, Any] | bool,
    *,
    root: Mapping[str, Any],
    path: str = "$",
    depth: int = 0,
) -> None:
    """Validate the JSON Schema used by connector manifests, without add-ons."""
    if depth > _MAX_SCHEMA_DEPTH:
        raise IcuHubSchemaError(f"{path}: schema nesting exceeds the validation limit")
    if schema is True:
        return
    if schema is False:
        raise IcuHubSchemaError(f"{path}: value is forbidden by the schema")
    if not isinstance(schema, Mapping):
        raise IcuHubSchemaError(f"{path}: schema must be an object or boolean")
    schema = _resolve_schema_ref(schema, root)
    if "$ref" in schema:
        raise IcuHubSchemaError(f"{path}: recursive schema reference is too deep")

    for nested in schema.get("allOf", []):
        _validate_json_schema(value, nested, root=root, path=path, depth=depth + 1)
    if "anyOf" in schema:
        matches = 0
        for nested in schema["anyOf"]:
            try:
                _validate_json_schema(value, nested, root=root, path=path, depth=depth + 1)
            except IcuHubSchemaError:
                continue
            matches += 1
        if matches == 0:
            raise IcuHubSchemaError(f"{path}: value does not match any allowed schema")
    if "oneOf" in schema:
        matches = 0
        for nested in schema["oneOf"]:
            try:
                _validate_json_schema(value, nested, root=root, path=path, depth=depth + 1)
            except IcuHubSchemaError:
                continue
            matches += 1
        if matches != 1:
            raise IcuHubSchemaError(f"{path}: value must match exactly one allowed schema")
    if "not" in schema:
        try:
            _validate_json_schema(value, schema["not"], root=root, path=path, depth=depth + 1)
        except IcuHubSchemaError:
            pass
        else:
            raise IcuHubSchemaError(f"{path}: value matches a forbidden schema")
    if "const" in schema and value != schema["const"]:
        raise IcuHubSchemaError(f"{path}: value does not match the required constant")
    if "enum" in schema:
        if not isinstance(schema["enum"], list):
            raise IcuHubSchemaError(f"{path}: schema enum must be an array")
        if value not in schema["enum"]:
            raise IcuHubSchemaError(f"{path}: value is not in the allowed enumeration")

    expected = schema.get("type")
    if expected is not None:
        expected_types = [expected] if isinstance(expected, str) else expected
        if not isinstance(expected_types, list) or not any(
            isinstance(item, str) and _schema_type_matches(value, item)
            for item in expected_types
        ):
            raise IcuHubSchemaError(f"{path}: JSON type does not match the schema")

    if isinstance(value, dict):
        properties = schema.get("properties", {})
        if not isinstance(properties, Mapping):
            raise IcuHubSchemaError(f"{path}: schema properties must be an object")
        required = schema.get("required", [])
        if not isinstance(required, list):
            raise IcuHubSchemaError(f"{path}: schema required must be an array")
        for name in required:
            if not isinstance(name, str):
                raise IcuHubSchemaError(f"{path}: schema required names must be strings")
            if name not in value:
                raise IcuHubSchemaError(f"{path}: required argument {name!r} is missing")
        additional = schema.get("additionalProperties", True)
        if not isinstance(additional, (Mapping, bool)):
            raise IcuHubSchemaError(
                f"{path}: schema additionalProperties must be an object or boolean",
            )
        for name, item in value.items():
            if name in properties:
                _validate_json_schema(
                    item,
                    properties[name],
                    root=root,
                    path=f"{path}.{name}",
                    depth=depth + 1,
                )
            elif additional is False:
                raise IcuHubSchemaError(f"{path}: unknown argument {name!r}")
            elif isinstance(additional, Mapping):
                _validate_json_schema(
                    item,
                    additional,
                    root=root,
                    path=f"{path}.{name}",
                    depth=depth + 1,
                )
        min_properties = _schema_nonnegative_integer(schema, "minProperties", path=path)
        max_properties = _schema_nonnegative_integer(schema, "maxProperties", path=path)
        if isinstance(min_properties, int) and len(value) < min_properties:
            raise IcuHubSchemaError(f"{path}: too few object properties")
        if isinstance(max_properties, int) and len(value) > max_properties:
            raise IcuHubSchemaError(f"{path}: too many object properties")
    elif isinstance(value, list):
        min_items = _schema_nonnegative_integer(schema, "minItems", path=path)
        max_items = _schema_nonnegative_integer(schema, "maxItems", path=path)
        if isinstance(min_items, int) and len(value) < min_items:
            raise IcuHubSchemaError(f"{path}: too few array items")
        if isinstance(max_items, int) and len(value) > max_items:
            raise IcuHubSchemaError(f"{path}: too many array items")
        items = schema.get("items")
        if items is not None:
            for index, item in enumerate(value):
                _validate_json_schema(
                    item,
                    items,
                    root=root,
                    path=f"{path}[{index}]",
                    depth=depth + 1,
                )
    elif isinstance(value, str):
        min_length = _schema_nonnegative_integer(schema, "minLength", path=path)
        max_length = _schema_nonnegative_integer(schema, "maxLength", path=path)
        if min_length is not None and len(value) < min_length:
            raise IcuHubSchemaError(f"{path}: string is shorter than the schema minimum")
        if max_length is not None and len(value) > max_length:
            raise IcuHubSchemaError(f"{path}: string exceeds the schema maximum")
        pattern = schema.get("pattern")
        if pattern is not None:
            if not isinstance(pattern, str):
                raise IcuHubSchemaError(f"{path}: schema pattern must be a string")
            matched = _bounded_pattern_search(pattern, value, path=path)
            if matched is None:
                raise IcuHubSchemaError(f"{path}: string does not match the schema pattern")
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
        minimum = _schema_number(schema, "minimum", path=path)
        maximum = _schema_number(schema, "maximum", path=path)
        exclusive_minimum = _schema_number(schema, "exclusiveMinimum", path=path)
        exclusive_maximum = _schema_number(schema, "exclusiveMaximum", path=path)
        if minimum is not None and value < minimum:
            raise IcuHubSchemaError(f"{path}: number is below the schema minimum")
        if maximum is not None and value > maximum:
            raise IcuHubSchemaError(f"{path}: number exceeds the schema maximum")
        if exclusive_minimum is not None and value <= exclusive_minimum:
            raise IcuHubSchemaError(
                f"{path}: number is not above the exclusive minimum",
            )
        if exclusive_maximum is not None and value >= exclusive_maximum:
            raise IcuHubSchemaError(
                f"{path}: number is not below the exclusive maximum",
            )


def validate_with_schema(value: Any, schema: Any) -> None:
    if not isinstance(schema, (Mapping, bool)):
        raise IcuHubSchemaError("ICUHUB operation schema must be an object or boolean")
    root = schema if isinstance(schema, Mapping) else {}
    _validate_json_schema(value, schema, root=root)


def _validate_catalog(specs: list[dict[str, Any]]) -> None:
    names: set[str] = set()
    for spec in specs:
        name = spec.get("name")
        if not isinstance(name, str) or not name or len(name) > 200 or any(
            ord(char) < 32 for char in name
        ):
            raise IcuHubSchemaError("ICUHUB advertised an invalid operation name")
        if name in names:
            raise IcuHubSchemaError("ICUHUB advertised a duplicate operation name")
        names.add(name)
        input_schema = spec.get("inputSchema")
        if not isinstance(input_schema, Mapping) or input_schema.get("type") != "object":
            raise IcuHubSchemaError(f"ICUHUB operation {name!r} has no object input schema")
        output_schema = spec.get("outputSchema")
        if output_schema is not None and not isinstance(output_schema, (Mapping, bool)):
            raise IcuHubSchemaError(f"ICUHUB operation {name!r} has an invalid output schema")


def _is_read(spec: Mapping[str, Any]) -> bool:
    annotations = spec.get("annotations")
    return (
        isinstance(annotations, Mapping)
        and annotations.get("readOnlyHint") is True
        and annotations.get("destructiveHint") is not True
    )


def _idempotency_key(
    principal: IcuHubExecutionPrincipal,
    tool_name: str,
    arguments: Mapping[str, Any],
    namespace: str,
) -> str:
    material = "\0".join((
        "aila-icuhub-action-v1",
        principal.grant_id,
        tool_name,
        namespace,
        _canonical_json(arguments),
    ))
    return f"aila-{hashlib.sha256(material.encode('utf-8')).hexdigest()}"


def _redact_result(value: Any) -> Any:
    return redact_icuhub_sensitive(value)


_BOUNDED_RESULT_METADATA_KEYS = (
    "kind",
    "coverage",
    "query_plan",
    "query_hash",
    "snapshot_id",
    "expires_at",
    "page",
    "total",
    "total_count",
    "total_returned",
    "artifacts",
)
_BOUNDED_METADATA_CHARS = 16 * 1024


def _snapshot_continuation(value: Mapping[str, Any]) -> dict[str, Any] | None:
    page = value.get("page")
    snapshot_id = value.get("snapshot_id")
    if (
        not isinstance(page, Mapping)
        or not isinstance(page.get("next_offset"), int)
        or isinstance(page.get("next_offset"), bool)
        or not isinstance(snapshot_id, str)
        or not snapshot_id
    ):
        return None
    continuation: dict[str, Any] = {
        "operation": "read_incident_page",
        "snapshot_id": snapshot_id,
        "offset": page["next_offset"],
        "limit": page.get("limit"),
    }
    if isinstance(value.get("query_hash"), str):
        continuation["expected_query_hash"] = value["query_hash"]
    return continuation


def _bounded_result(value: Any) -> Any:
    safe = _redact_result(value)
    encoded = _canonical_json(safe)
    if len(encoded) <= _MAX_RESULT_CHARS:
        return safe
    digest = hashlib.sha256(encoded.encode("utf-8")).hexdigest()
    output: dict[str, Any] = {
        "complete": False,
        "truncated": True,
        "sha256": digest,
        "preview": encoded[:16 * 1024],
        "preview_complete": False,
        "continuation": None,
    }
    omitted: list[str] = []
    if isinstance(safe, Mapping):
        for key in _BOUNDED_RESULT_METADATA_KEYS:
            if key not in safe:
                continue
            metadata = safe[key]
            if len(_canonical_json(metadata)) <= _BOUNDED_METADATA_CHARS:
                output[key] = metadata
            else:
                omitted.append(key)
        output["continuation"] = _snapshot_continuation(safe)
    if omitted:
        output["metadata_omitted"] = omitted
    return output


def _error_payload(message: str, *, kind: str = "upstream_error") -> dict[str, Any]:
    safe = _redact_result(message)
    return {
        "status": "error",
        "state": "error",
        "error": str(safe)[:2000],
        "error_kind": kind,
        "is_error": True,
    }


# Canonical agent-facing action boundary. ``ready`` is a completed read;
# ``completed`` and ``no_op`` are terminal writes. ``accepted`` means only that
# asynchronous execution was accepted, while ``pending`` covers submitted or
# executing work. Neither is completion. ``outcome_unknown`` is an attempted
# write whose result must be reconciled, never replayed or reported as success.
ICUHUB_TERMINAL_SUCCESS_STATES = frozenset({"ready", "completed", "no_op"})
ICUHUB_NONTERMINAL_STATES = frozenset({"accepted", "pending", "pending_approval"})
ICUHUB_TERMINAL_FAILURE_STATES = frozenset({"failed", "denied", "cancelled", "conflict"})
ICUHUB_UNKNOWN_OUTCOME_STATE = "outcome_unknown"

_ACTION_STATUS_OPERATIONS = frozenset({"get_action_status", "list_action_statuses"})


def _is_action_status_read(spec: Mapping[str, Any]) -> bool:
    name = spec.get("name")
    return (
        _is_read(spec)
        and isinstance(name, str)
        and name.rpartition(".")[2] in _ACTION_STATUS_OPERATIONS
    )

_ACTION_STATE_ALIASES = {
    "ready": "ready",
    "ok": "ready",
    "completed": "completed",
    "complete": "completed",
    "succeeded": "completed",
    "success": "completed",
    "accepted": "accepted",
    "accepted_async": "accepted",
    "submitted": "pending",
    "pending": "pending",
    "queued": "pending",
    "running": "pending",
    "waiting": "pending",
    "received": "pending",
    "approved": "pending",
    "executing": "pending",
    "reconciling": "pending",
    "pending_approval": "pending_approval",
    "no_op": "no_op",
    "no-op": "no_op",
    "noop": "no_op",
    "previewed": "no_op",
    "failed": "failed",
    "failure": "failed",
    "rejected": "denied",
    "error": "failed",
    "cancelled": "cancelled",
    "canceled": "cancelled",
    "denied": "denied",
    "expired": "denied",
    "revoked": "denied",
    "conflict": "conflict",
    "stale_plan": "conflict",
    "outcome_unknown": ICUHUB_UNKNOWN_OUTCOME_STATE,
    "unknown": ICUHUB_UNKNOWN_OUTCOME_STATE,
    "unverified": ICUHUB_UNKNOWN_OUTCOME_STATE,
}
_SAFE_UPSTREAM_ERROR_KINDS = frozenset({
    "upstream_error",
    "grant_inactive",
    "grant_revoked",
    "grant_disabled",
    "rate_limited",
    "unavailable",
    "timeout",
    "unauthorized",
    "forbidden",
    "not_found",
    "invalid_request",
    "conflict",
})


def _action_state(value: Any) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    normalized = value.strip().lower()
    return _ACTION_STATE_ALIASES.get(normalized, normalized)


def _action_result(
    raw: Mapping[str, Any],
    structured: Mapping[str, Any] | None,
) -> Any:
    return structured.get("result") if structured is not None else raw.get("result")


def _terminal_error_payload(
    state: str,
    raw: Mapping[str, Any],
    structured: Mapping[str, Any] | None,
) -> dict[str, Any]:
    return {
        "status": state,
        "state": state,
        "error": f"ICUHUB action ended in {state}",
        "error_kind": "action_failed" if state == "failed" else state,
        "is_error": True,
        "pending_approval": False,
        "result": _bounded_result(_action_result(raw, structured)),
    }


def _unknown_outcome_payload(
    raw: Mapping[str, Any],
    structured: Mapping[str, Any] | None,
) -> dict[str, Any]:
    return {
        "status": ICUHUB_UNKNOWN_OUTCOME_STATE,
        "state": ICUHUB_UNKNOWN_OUTCOME_STATE,
        "error": "ICUHUB action outcome is unknown; reconciliation is required and automatic replay is forbidden",
        "error_kind": ICUHUB_UNKNOWN_OUTCOME_STATE,
        "is_error": True,
        "pending_approval": False,
        "outcome": "unknown",
        "recovery": "reconcile",
        "automatic_replay": False,
        "result": _bounded_result(_action_result(raw, structured)),
    }


async def _normalize_tool_result(raw: Mapping[str, Any], spec: Mapping[str, Any]) -> dict[str, Any]:
    structured = raw.get("_mcp_structured")
    structured_mapping = structured if isinstance(structured, Mapping) else None
    if structured is not None and structured_mapping is None:
        return _error_payload(
            "ICUHUB structured result is not an object",
            kind="invalid_response",
        )
    common: dict[str, Any] = {}
    for key in ("action_id", "correlation_id"):
        value = (
            structured_mapping.get(key)
            if structured_mapping is not None and structured_mapping.get(key) is not None
            else raw.get(key)
        )
        if isinstance(value, str):
            common[key] = value

    read_only = _is_read(spec)
    status_read = _is_action_status_read(spec)
    # Structured fields on reads are domain data, not the current call's
    # lifecycle. In particular, action-status history may be failed or pending
    # without making the status read itself failed or nonterminal.
    state_containers = (raw,) if read_only else (raw, structured_mapping)
    states = {
        state
        for container in state_containers
        if container is not None
        for key in ("state", "status")
        if (state := _action_state(container.get(key))) is not None
    }
    if raw.get("status") == "error":
        supplied_kind = raw.get("error_kind")
        kind = (
            supplied_kind
            if isinstance(supplied_kind, str) and supplied_kind in _SAFE_UPSTREAM_ERROR_KINDS
            else "upstream_error"
        )
        explicit_failure = next(
            (
                state
                for state in ("denied", "cancelled", "conflict")
                if state in states
            ),
            None,
        )
        if kind == "conflict":
            explicit_failure = "conflict"
        if explicit_failure is not None:
            return _terminal_error_payload(
                explicit_failure,
                raw,
                structured_mapping,
            ) | common
        if ICUHUB_UNKNOWN_OUTCOME_STATE in states:
            return _unknown_outcome_payload(raw, structured_mapping) | common
        # Never reflect upstream free text into prompts, observables, or SSE.
        return _error_payload(f"ICUHUB operation failed ({kind})", kind=kind) | common

    known_states = (
        ICUHUB_TERMINAL_SUCCESS_STATES
        | ICUHUB_NONTERMINAL_STATES
        | ICUHUB_TERMINAL_FAILURE_STATES
        | {ICUHUB_UNKNOWN_OUTCOME_STATE}
    )
    unknown_states = states - known_states
    if unknown_states:
        result = _error_payload(
            "ICUHUB operation returned an unknown action state",
            kind="invalid_response",
        ) | common
        if not read_only:
            result.update({
                "outcome": "unknown",
                "recovery": "reconcile",
                "automatic_replay": False,
            })
        return result
    failed_state = next(
        (state for state in ("failed", "denied", "cancelled", "conflict") if state in states),
        None,
    )
    if failed_state is not None:
        return _terminal_error_payload(failed_state, raw, structured_mapping) | common
    if ICUHUB_UNKNOWN_OUTCOME_STATE in states:
        return _unknown_outcome_payload(raw, structured_mapping) | common
    nonterminal_states = states & ICUHUB_NONTERMINAL_STATES
    if nonterminal_states:
        # Contradictory progress states resolve conservatively: approval first,
        # then async acceptance, then submission. None can become completion.
        state = next(
            state for state in ("pending_approval", "accepted", "pending")
            if state in nonterminal_states
        )
        return {
            "status": state,
            "pending_approval": state == "pending_approval",
            "is_error": False,
            "state": state,
            "result": _bounded_result(_action_result(raw, structured_mapping)),
            **common,
        }

    if not states and not read_only:
        return _error_payload(
            "ICUHUB mutation omitted its terminal action state",
            kind="invalid_response",
        ) | common | {
            "outcome": "unknown",
            "recovery": "reconcile",
            "automatic_replay": False,
        }

    output_schema = spec.get("outputSchema")
    if output_schema is not None:
        if structured_mapping is None:
            return _error_payload(
                "ICUHUB operation omitted schema-required structuredContent",
                kind="invalid_response",
            ) | common
        try:
            await asyncio.to_thread(validate_with_schema, structured_mapping, output_schema)
        except IcuHubSchemaError as exc:
            return _error_payload(
                f"ICUHUB structured result failed output-schema validation: {exc}",
                kind="invalid_response",
            ) | common
    if structured_mapping is None:
        if "result" in raw and not status_read:
            structured_mapping = {"result": raw.get("result")}
        else:
            transport_keys = (
                {"status", "idempotency_key", "_mcp_structured"}
                if status_read
                else {
                    "status", "state", "action_id", "correlation_id",
                    "idempotency_key", "_mcp_structured",
                }
            )
            structured_mapping = {
                key: value for key, value in raw.items() if key not in transport_keys
            }
    # A status read returns the ActionStatus record itself. Its ``result``
    # member is the historical action's result, not an envelope to unwrap.
    data = structured_mapping if status_read else structured_mapping.get("result", structured_mapping)
    terminal_state = next(
        (state for state in ("no_op", "completed", "ready") if state in states),
        "ready",
    )
    return {
        "status": terminal_state,
        "is_error": False,
        "pending_approval": False,
        "state": terminal_state,
        "result": _bounded_result(data),
        **common,
    }


class IcuHubMcpGateway:
    """Stateless agent-facing dispatcher; principals live in call context only."""

    name = "icuhub"
    server_id = ICUHUB_SERVER_ID
    invalidate_principal = staticmethod(invalidate_principal)

    def __init__(self, *, recorder: Any | None = None) -> None:
        self._recorder = recorder

    async def deployment_identity(self) -> IcuHubDeploymentIdentity:
        """Resolve the current nonsecret deployment identity for binding."""

        return normalize_deployment_identity(
            await IcuHubTokenBroker().deployment_identity(),
        )

    async def _client(
        self,
        principal: IcuHubExecutionPrincipal,
        *,
        expected_identity: IcuHubDeploymentIdentity | None = None,
    ) -> tuple[McpClient, tuple[str, ...]]:
        broker = IcuHubTokenBroker()
        identity = normalize_deployment_identity(await broker.deployment_identity())
        if (
            expected_identity is not None
            and identity != normalize_deployment_identity(expected_identity)
        ):
            raise IcuHubDeploymentIdentityMismatchError(
                "ICUHUB deployment identity changed; request fresh approval",
            )
        base_url = identity.base_url
        namespace_key = _namespace_key(
            principal,
            base_url=base_url,
            client_id=identity.client_id,
        )

        async def authorize(context: McpRequestContext) -> Mapping[str, str]:
            issue_options = (
                {"expected_identity": identity}
                if expected_identity is not None
                else {}
            )
            issued = await broker.issue(
                principal,
                audience="icuhub-mcp",
                scope=context.scope or ICUHUB_MCP_SCOPE,
                **issue_options,
            )
            return {"Authorization": f"Bearer {issued.access_token}"}

        await _track_session_key(namespace_key)
        client = McpClient(
            server_id=ICUHUB_SERVER_ID,
            base_url=base_url,
            transport=TRANSPORT_MCP_HTTP,
            recorder=self._recorder,
            authorization_provider=authorize,
            session_namespace=_session_namespace(namespace_key),
        )
        return client, namespace_key

    async def _catalog_for(
        self,
        principal: IcuHubExecutionPrincipal,
        *,
        refresh: bool = False,
        expected_identity: IcuHubDeploymentIdentity | None = None,
    ) -> tuple[list[dict[str, Any]], tuple[str, ...]]:
        await _ensure_invalidation_listener()
        if expected_identity is None:
            client, namespace_key = await self._client(principal)
        else:
            client, namespace_key = await self._client(
                principal,
                expected_identity=expected_identity,
            )
        loop = asyncio.get_running_loop()
        lock = _CATALOG_LOCKS.setdefault(loop, asyncio.Lock())
        now = time.monotonic()
        async with lock:
            catalogs = _CATALOGS.setdefault(loop, OrderedDict())
            cached = catalogs.get(namespace_key)
            if not refresh and cached is not None and cached.expires_at > now:
                catalogs.move_to_end(namespace_key)
                return copy.deepcopy(list(cached.specs)), namespace_key
            if cached is not None:
                catalogs.pop(namespace_key, None)
        try:
            raw_specs = await client.list_tool_specs(context=McpRequestContext(
                method="tools/list",
                scope=ICUHUB_MCP_SCOPE,
                replay_safe=True,
            ))
            _validate_catalog(raw_specs)
            specs = [
                spec for spec in raw_specs
                if not is_credential_management_operation(spec["name"], spec)
            ]
            verify_or_record_tool_specs(
                "personal",
                ICUHUB_SERVER_ID,
                specs,
                strict=True,
                namespace="\0".join(namespace_key),
            )
        except _SERVICE_ERRORS:
            await _close_session_key(namespace_key)
            raise
        finally:
            await client.aclose()
        entry = _CatalogEntry(
            expires_at=now + _CATALOG_TTL_SECONDS,
            specs=tuple(copy.deepcopy(specs)),
        )
        async with lock:
            catalogs = _CATALOGS.setdefault(loop, OrderedDict())
            catalogs[namespace_key] = entry
            catalogs.move_to_end(namespace_key)
            while len(catalogs) > _CATALOG_CAPACITY:
                catalogs.popitem(last=False)
        return copy.deepcopy(specs), namespace_key

    async def list_tool_specs(
        self,
        *,
        user_id: str | None = None,
        team_id: str | None = None,
        refresh: bool = False,
        expected_identity: IcuHubDeploymentIdentity | None = None,
    ) -> list[dict[str, Any]]:
        """Return only the current user's authorized operations; no link = none."""
        principal = await current_icuhub_call_principal(user_id=user_id, team_id=team_id)
        if principal is None:
            return []
        catalog_options: dict[str, Any] = {}
        if refresh:
            catalog_options["refresh"] = True
        if expected_identity is not None:
            catalog_options["expected_identity"] = expected_identity
        specs, _ = await self._catalog_for(principal, **catalog_options)
        return specs

    async def call(
        self,
        tool_name: str,
        arguments: Mapping[str, Any] | None = None,
        *,
        user_id: str | None = None,
        team_id: str | None = None,
        idempotency_namespace: str | None = None,
        refresh_catalog: bool = False,
        expected_spec: Mapping[str, Any] | None = None,
        expected_identity: IcuHubDeploymentIdentity | None = None,
    ) -> dict[str, Any]:
        """Validate and execute one operation under the call-time principal."""
        attempted = False
        read_only = False
        try:
            assert_safe_agent_arguments(arguments, tool_name=tool_name)
            principal = await current_icuhub_call_principal(
                user_id=user_id,
                team_id=team_id,
            )
            if principal is None:
                return _error_payload(
                    "No active personal ICUHUB grant is linked for this user",
                    kind="grant_required",
                )
            if not isinstance(arguments, Mapping):
                return _error_payload("ICUHUB tool arguments must be an object", kind="schema_validation")
            args = dict(arguments)
            catalog_options: dict[str, Any] = {}
            if refresh_catalog:
                catalog_options["refresh"] = True
            if expected_identity is not None:
                catalog_options["expected_identity"] = expected_identity
            specs, _ = await self._catalog_for(principal, **catalog_options)
            spec = next((item for item in specs if item.get("name") == tool_name), None)
            if spec is None:
                return _error_payload(
                    f"ICUHUB operation {tool_name!r} is not in this grant's live catalog",
                    kind="not_authorized",
                )
            if (
                expected_spec is not None
                and _canonical_json(spec) != _canonical_json(expected_spec)
            ):
                return _error_payload(
                    "ICUHUB operation schema or annotations changed; request fresh approval",
                    kind="schema_drift",
                )
            try:
                await asyncio.to_thread(validate_with_schema, args, spec["inputSchema"])
            except IcuHubSchemaError as exc:
                return _error_payload(str(exc), kind="schema_validation")

            read_only = _is_read(spec)
            meta: dict[str, Any] = {}
            correlation_id: str | None = None
            if not read_only:
                if not isinstance(idempotency_namespace, str) or not idempotency_namespace.strip():
                    return _error_payload(
                        "ICUHUB action requires a stable execution idempotency namespace",
                        kind="idempotency_required",
                    )
                key = _idempotency_key(
                    principal,
                    tool_name,
                    args,
                    idempotency_namespace.strip(),
                )
                meta["idempotency_key"] = key
                correlation_id = hashlib.sha256(key.encode("ascii")).hexdigest()[:32]
            if expected_identity is None:
                client, _ = await self._client(principal)
            else:
                client, _ = await self._client(
                    principal,
                    expected_identity=expected_identity,
                )
            try:
                attempted = True
                raw = await client.call_tool(
                    tool_name,
                    args,
                    context=McpRequestContext(
                        method="tools/call",
                        scope=ICUHUB_MCP_SCOPE,
                        meta=meta,
                        replay_safe=read_only,
                        correlation_id=correlation_id,
                    ),
                )
            finally:
                await client.aclose()
            return await _normalize_tool_result(raw, spec)
        except IcuHubDeploymentIdentityMismatchError:
            return _error_payload(
                "ICUHUB deployment identity changed; request fresh approval",
                kind="deployment_drift",
            ) | {"outcome": "not_attempted"}
        except _GRANT_ABSENCE_ERRORS:
            return _error_payload(
                "The personal ICUHUB grant is not active",
                kind="grant_inactive",
            )
        except IcuHubSecretArgumentError as exc:
            return _error_payload(str(exc), kind="secret_arguments_rejected")
        except IcuHubSchemaError as exc:
            return _error_payload(str(exc), kind="schema_validation")
        except ToolDescriptionMismatchError:
            return _error_payload(
                "ICUHUB operation schema or annotations changed; request fresh approval",
                kind="schema_drift",
            )
        except _SERVICE_ERRORS as exc:
            result = _error_payload(
                f"ICUHUB request failed ({type(exc).__name__})",
                kind="upstream_error",
            )
            if attempted:
                result["outcome"] = "failed" if read_only else "unknown"
            else:
                result["outcome"] = "not_attempted"
            return result

    async def forward(
        self,
        action: str | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """ToolExecutor-compatible entry point without global bridge state."""
        idempotency_namespace = kwargs.pop(_INTERNAL_IDEMPOTENCY_NAMESPACE, None)
        if not action:
            return {"status": "ready", "tools": await self.list_tool_specs()}
        return await self.call(
            action,
            kwargs,
            idempotency_namespace=idempotency_namespace,
        )

    async def aclose(self) -> None:
        """The gateway owns no persistent client; shared sessions use bounded LRU."""


async def list_current_icuhub_tool_specs() -> list[dict[str, Any]]:
    """Convenience used by text-protocol reasoning-agent prompt builders."""
    return await IcuHubMcpGateway().list_tool_specs()
