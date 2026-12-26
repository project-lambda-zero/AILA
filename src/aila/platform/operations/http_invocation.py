"""Authenticated in-process ASGI execution for JSON HTTP operations."""
from __future__ import annotations

import json
import logging
import re
from typing import Any
from urllib.parse import quote, unquote, urlencode
from uuid import uuid4

from aila.api.auth import AuthContext

from .errors import EXPECTED_INVOCATION_ERRORS
from .models import (
    HttpOperationBinding,
    OperationContext,
    OperationDescriptor,
    OperationError,
    OperationResult,
)
from .policy import (
    MAX_OPERATION_RESULT_BYTES,
    redact_secure_values,
    sanitize_error_text,
    sanitize_operation_data,
)

__all__ = ["invoke_http_operation"]

_PATH_PARAMETER = re.compile(r"\{([^}:]+)(?::([^}]+))?\}")
_AUTH_HEADER_NAMES = frozenset({"authorization", "cookie", "x-csrf-token", "x-api-key"})
_log = logging.getLogger(__name__)


async def invoke_http_operation(
    descriptor: OperationDescriptor,
    arguments: dict[str, Any],
    context: OperationContext,
    *,
    confirmation_values: list[str] | tuple[str, ...] = (),
) -> OperationResult:
    """Invoke the trusted binding through the real application and dependencies."""

    binding = descriptor.binding
    if not isinstance(binding, HttpOperationBinding):
        return _failure(
            descriptor.operation_id,
            "invalid_binding",
            "The HTTP operation does not have an HTTP binding.",
        )
    if descriptor.delivery != "json" and descriptor.delivery != "task":
        return OperationResult(
            status="requires_ui",
            operation_id=descriptor.operation_id,
            data={"binding": binding.model_dump(mode="json"), "arguments": arguments},
        )
    try:
        converters = descriptor.provider_state.get("path_converters")
        path = _render_path(
            binding.path,
            arguments.get("path", {}),
            converters=converters if isinstance(converters, dict) else None,
        )
        query = _render_query(arguments.get("query", {}))
        body = _render_body(arguments)
    except (TypeError, ValueError, KeyError) as exc:
        return OperationResult(
            status="failed",
            operation_id=descriptor.operation_id,
            error=OperationError(
                kind="validation",
                message=sanitize_error_text(
                    redact_secure_values(str(exc), confirmation_values)
                ),
                retryable=False,
            ),
        )
    if descriptor.idempotency_required and not context.idempotency_key:
        return _failure(
            descriptor.operation_id,
            "idempotency_key_required",
            "An Idempotency-Key is required before this operation can execute.",
        )
    headers = _request_headers(
        descriptor, context, len(body), method=binding.method
    )
    app = context.asgi_app
    if app is None:
        return _failure(
            descriptor.operation_id,
            "missing_asgi_app",
            "No request-scoped ASGI application is available.",
        )
    correlation_id = _correlation_id(context)
    headers.append((b"x-correlation-id", correlation_id.encode("utf-8")))
    raw_path = path.encode("ascii")
    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": binding.method,
        "scheme": "http",
        "path": unquote(path),
        "raw_path": raw_path,
        "query_string": query.encode("ascii"),
        "root_path": "",
        "headers": headers,
        "client": ("127.0.0.1", 0),
        "server": ("aila.internal", 80),
    }
    if not any(name.casefold() in _AUTH_HEADER_NAMES for name in context.auth_headers):
        # Durable workers never persist credentials. Their already-revalidated
        # principal crosses only this server-built ASGI scope; network clients
        # cannot supply ASGI state or turn headers into an AuthContext.
        scope["state"] = {
            "auth_context": AuthContext(
                user_id=context.user_id,
                role=context.role,
                auth_type=context.auth_type,
                team_id=context.team_id,
                home_team_id=None if context.is_platform_admin else context.team_id,
                is_platform_admin=context.is_platform_admin,
            )
        }
    received = False

    async def receive() -> dict[str, Any]:
        nonlocal received
        if not received:
            received = True
            return {"type": "http.request", "body": body, "more_body": False}
        return {"type": "http.disconnect"}

    status_code: int | None = None
    response_headers: list[tuple[bytes, bytes]] = []
    response_body = bytearray()
    total_bytes = 0

    async def send(message: dict[str, Any]) -> None:
        nonlocal status_code, response_headers, total_bytes
        if message["type"] == "http.response.start":
            status_code = int(message["status"])
            response_headers = list(message.get("headers", []))
            return
        if message["type"] != "http.response.body":
            return
        chunk = message.get("body", b"")
        total_bytes += len(chunk)
        remaining = MAX_OPERATION_RESULT_BYTES + 1 - len(response_body)
        if remaining > 0:
            response_body.extend(chunk[:remaining])

    try:
        await app(scope, receive, send)
    except EXPECTED_INVOCATION_ERRORS as exc:
        _log.warning(
            "HTTP operation %s raised %s after dispatch",
            descriptor.operation_id,
            type(exc).__name__,
            exc_info=True,
        )
        return _dispatch_failure(
            descriptor,
            "asgi_invocation_error",
            f"The route raised {type(exc).__name__}; no complete response was received.",
            status_code=status_code,
        )
    if status_code is None:
        return _dispatch_failure(
            descriptor,
            "invalid_asgi_response",
            "The route completed without an HTTP response.",
        )
    expected_route_name = descriptor.provider_state.get("route_name")
    matched_route_name = getattr(scope.get("route"), "name", None)
    if (
        isinstance(expected_route_name, str)
        and matched_route_name is not None
        and matched_route_name != expected_route_name
    ):
        _log.error(
            "HTTP operation %s executed route %r instead of approved route %r",
            descriptor.operation_id,
            matched_route_name,
            expected_route_name,
        )
        return _dispatch_failure(
            descriptor,
            "route_binding_mismatch",
            "The executed route did not match the approved method/path binding.",
            status_code=status_code,
        )
    content_type = ""
    for name, value in response_headers:
        if name.lower() == b"content-type":
            content_type = value.decode("latin-1").casefold()
            break
    is_json = content_type.startswith("application/json") or "+json" in content_type
    truncated = total_bytes > MAX_OPERATION_RESULT_BYTES
    parsed: Any = None
    if response_body and not truncated and is_json:
        try:
            parsed = json.loads(bytes(response_body))
        except (ValueError, UnicodeDecodeError):
            return _dispatch_failure(
                descriptor,
                "invalid_json_response",
                "The route returned malformed JSON.",
                status_code=status_code,
            )
    elif response_body and not is_json and status_code >= 400:
        parsed = bytes(response_body).decode("utf-8", errors="replace")
    elif response_body and 200 <= status_code < 300 and not truncated:
        return _dispatch_failure(
            descriptor,
            "delivery_mismatch",
            "The route returned a non-JSON response; no JSON success is inferred.",
            status_code=status_code,
        )
    if truncated:
        parsed = {"truncated": True, "original_bytes": total_bytes}
    if confirmation_values:
        parsed = redact_secure_values(parsed, confirmation_values)
    sanitized = sanitize_operation_data(parsed)
    if 200 <= status_code < 300:
        has_durable_id, queued = _task_response_markers(sanitized)
        inferred_task = (
            descriptor.delivery == "json"
            and binding.method not in {"GET", "HEAD", "OPTIONS"}
            and queued
            and has_durable_id
        )
        if descriptor.delivery == "task" or inferred_task:
            if not has_durable_id:
                return _dispatch_failure(
                    descriptor,
                    "missing_task_identity",
                    "The accepted response did not preserve a durable task/run/workflow id.",
                    status_code=status_code,
                )
            return OperationResult(
                status="accepted",
                operation_id=descriptor.operation_id,
                data=sanitized,
            )
        return OperationResult(
            status="completed",
            operation_id=descriptor.operation_id,
            data=sanitized,
        )
    return _http_error(descriptor, status_code, parsed, sanitized)


def _task_response_markers(value: Any) -> tuple[bool, bool]:
    """Find durable handoff identity and a nonterminal queued status."""

    pending = [value]
    has_durable_id = False
    queued = False
    while pending:
        current = pending.pop()
        if isinstance(current, dict):
            for key, item in current.items():
                if key in {"task_id", "run_id", "workflow_id"} and (
                    isinstance(item, int) and not isinstance(item, bool)
                    or isinstance(item, str) and bool(item.strip())
                ):
                    has_durable_id = True
                if key == "status" and isinstance(item, str) and item.casefold() in {
                    "accepted",
                    "already_queued",
                    "pending",
                    "queued",
                    "submitted",
                }:
                    queued = True
                if isinstance(item, (dict, list)):
                    pending.append(item)
        elif isinstance(current, list):
            pending.extend(item for item in current if isinstance(item, (dict, list)))
    return has_durable_id, queued


def _decoded_path_forms(value: str) -> tuple[str, ...]:
    """Unfold nested percent encoding with a hard bound for validation."""

    forms = [value]
    decoded = value
    for _ in range(5):
        unfolded = unquote(decoded)
        if unfolded == decoded:
            return tuple(forms)
        forms.append(unfolded)
        decoded = unfolded
    raise ValueError("Path parameter has excessive nested percent encoding")


def _validate_path_value(name: str, value: str, converter: str | None) -> None:
    for decoded in _decoded_path_forms(value):
        if any(ord(character) < 32 or ord(character) == 127 for character in decoded):
            raise ValueError(f"Path parameter {name!r} contains a control character")
        if "\\" in decoded:
            raise ValueError(f"Path parameter {name!r} contains a segment separator")
        if converter != "path" and "/" in decoded:
            raise ValueError(f"Path parameter {name!r} must stay within one segment")
        if any(segment in {".", ".."} for segment in decoded.split("/")):
            raise ValueError(f"Path parameter {name!r} contains a traversal segment")


def _render_path(
    template: str,
    values: Any,
    *,
    converters: dict[str, str] | None = None,
) -> str:
    if not isinstance(values, dict):
        raise TypeError("HTTP path arguments must be an object")

    def replace(match: re.Match[str]) -> str:
        name = match.group(1)
        converter = (
            converters.get(name, match.group(2))
            if converters is not None
            else match.group(2)
        )
        if name not in values:
            raise KeyError(f"Missing path parameter {name!r}")
        value = values[name]
        if value is None or isinstance(value, (dict, list)):
            raise TypeError(f"Path parameter {name!r} must be a scalar")
        rendered = str(value).lower() if isinstance(value, bool) else str(value)
        _validate_path_value(name, rendered, converter)
        return quote(rendered, safe="/" if converter == "path" else "")

    return _PATH_PARAMETER.sub(replace, template)


def _render_query(values: Any) -> str:
    if not isinstance(values, dict):
        raise TypeError("HTTP query arguments must be an object")
    normalized: dict[str, Any] = {}
    for name, value in values.items():
        if value is None:
            continue
        if isinstance(value, bool):
            normalized[name] = "true" if value else "false"
        elif isinstance(value, list):
            normalized[name] = [
                ("true" if item else "false") if isinstance(item, bool) else item
                for item in value
            ]
        else:
            normalized[name] = value
    return urlencode(normalized, doseq=True)


def _render_body(arguments: dict[str, Any]) -> bytes:
    if "body" not in arguments:
        return b""
    return json.dumps(
        arguments["body"],
        ensure_ascii=False,
        allow_nan=False,
        separators=(",", ":"),
    ).encode("utf-8")


def _request_headers(
    descriptor: OperationDescriptor,
    context: OperationContext,
    body_length: int,
    *,
    method: str,
) -> list[tuple[bytes, bytes]]:
    headers: list[tuple[bytes, bytes]] = [
        (b"host", b"aila.internal"),
        (b"accept", b"application/json"),
        (b"user-agent", b"aila-operation-core"),
    ]
    for name, value in context.auth_headers.items():
        lowered = name.casefold()
        if lowered in _AUTH_HEADER_NAMES:
            headers.append((lowered.encode("ascii"), str(value).encode("latin-1")))
    if context.team_id is not None:
        headers.append((b"x-aila-team-id", context.team_id.encode("utf-8")))
    if body_length:
        headers.append((b"content-type", b"application/json"))
        headers.append((b"content-length", str(body_length).encode("ascii")))
    elif method in {"POST", "PUT", "PATCH"}:
        headers.append((b"content-length", b"0"))
    if context.idempotency_key and descriptor.idempotency_supported:
        headers.append((b"idempotency-key", context.idempotency_key.encode("utf-8")))
    return headers


def _correlation_id(context: OperationContext) -> str:
    if context.session_id or context.message_id:
        return f"operation:{context.session_id or '-'}:{context.message_id or uuid4().hex}"
    return f"operation:{uuid4().hex}"


def _http_error(
    descriptor: OperationDescriptor,
    status_code: int,
    parsed: Any,
    sanitized: Any,
) -> OperationResult:
    operation_id = descriptor.operation_id
    kind = "http_error"
    result_status = "failed"
    retryable = False
    if status_code == 401:
        kind, result_status = "authentication", "denied"
    elif status_code == 403:
        kind, result_status = "authorization", "denied"
    elif status_code == 404:
        kind = "not_found"
    elif status_code == 409:
        kind, result_status = "conflict", "conflict"
    elif status_code == 422:
        kind = "validation"
    elif status_code == 429:
        kind = "rate_limited"
        retryable = descriptor.risk == "read"
    elif status_code >= 500:
        kind = "upstream_error"
        retryable = descriptor.risk == "read"
        if descriptor.risk != "read":
            result_status = "unknown"
    message = f"HTTP {status_code}"
    if isinstance(parsed, dict):
        detail = parsed.get("detail")
        candidate = parsed.get("message") or parsed.get("code")
        if isinstance(detail, str):
            message = sanitize_error_text(detail)
        elif isinstance(candidate, str):
            message = sanitize_error_text(candidate)
        elif status_code == 422 and detail is not None:
            message = "Request validation failed"
    elif isinstance(parsed, str):
        message = sanitize_error_text(parsed)
    return OperationResult(
        status=result_status,  # type: ignore[arg-type]
        operation_id=operation_id,
        error=OperationError(
            kind=kind,
            message=message,
            retryable=retryable,
            details={"status_code": status_code, "response": sanitized},
        ),
    )


def _dispatch_failure(
    descriptor: OperationDescriptor,
    kind: str,
    message: str,
    *,
    status_code: int | None = None,
) -> OperationResult:
    if descriptor.risk == "read":
        return _failure(
            descriptor.operation_id,
            kind,
            message,
            status_code=status_code,
        )
    return OperationResult(
        status="unknown",
        operation_id=descriptor.operation_id,
        error=OperationError(
            kind=kind,
            message=message,
            retryable=False,
            details={"status_code": status_code} if status_code is not None else None,
        ),
    )


def _failure(
    operation_id: str,
    kind: str,
    message: str,
    *,
    status_code: int | None = None,
) -> OperationResult:
    return OperationResult(
        status="failed",
        operation_id=operation_id,
        error=OperationError(
            kind=kind,
            message=message,
            retryable=False,
            details={"status_code": status_code} if status_code is not None else None,
        ),
    )
