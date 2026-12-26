"""Shared secret rejection and redaction for personal ICUHUB tool data.

Agent-facing operations never need vendor credential material: authorization is
owned by the bound grant and the direct browser transport.  This module is
dependency-free so the LLM, replay, allowance, and MCP boundaries can all apply
the same rules before their first persistence or logging projection.
"""
from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any

__all__ = [
    "IcuHubSecretArgumentError",
    "assert_safe_agent_arguments",
    "is_credential_management_operation",
    "redact_icuhub_sensitive",
]

_REDACTED = "[REDACTED]"
_MAX_DEPTH = 40
_MAX_CONTAINER_ITEMS = 2000
_JWT_RE = re.compile(
    r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b",
)
_AUTHORIZATION_RE = re.compile(
    r"(?P<prefix>\b(?:authorization\s*[:=]\s*)?(?:bearer|basic)\s+)"
    r"(?P<secret>[^\s,;&]+)",
    re.IGNORECASE,
)
_AUTHORIZATION_VALUE_RE = re.compile(
    r"(?P<prefix>\b(?:proxy-)?authorization\s*[:=]\s*)"
    r"(?P<secret>[^\s,;&]+)",
    re.IGNORECASE,
)
_CREDENTIAL_ASSIGNMENT_RE = re.compile(
    r"(?<![A-Za-z0-9_-])(?P<prefix>"
    r"(?:access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?(?:key|token)|"
    r"client[_-]?secret|private[_-]?key|password|passwd|passphrase|cookie|"
    r"credentials?|secret|token)"
    r"\s*[:=]\s*)"
    r"(?P<secret>\"[^\"\r\n]*\"|'[^'\r\n]*'|[^\s,;&]+)",
    re.IGNORECASE,
)
_URL_USERINFO_RE = re.compile(
    r"(?P<prefix>\b[A-Za-z][A-Za-z0-9+.-]*://)(?P<userinfo>[^\s/@]+)@",
)

# Normalized key names are exact or suffix matches, avoiding false positives
# such as ``token_count`` while catching camelCase and separator variants.
_SECRET_KEY_NAMES = frozenset({
    "authorization",
    "proxyauthorization",
    "accesstoken",
    "authtoken",
    "refreshtoken",
    "idtoken",
    "token",
    "apitoken",
    "apikey",
    "clientsecret",
    "secret",
    "password",
    "passwd",
    "passphrase",
    "cookie",
    "setcookie",
    "privatekey",
    "credential",
    "credentials",
    "bearer",
    "basic",
})
_SECRET_KEY_SUFFIXES = (
    "authorization",
    "accesstoken",
    "authtoken",
    "refreshtoken",
    "idtoken",
    "token",
    "apitoken",
    "apikey",
    "clientsecret",
    "privatekey",
    "password",
    "passphrase",
    "credential",
    "credentials",
    "secret",
)
_CREDENTIAL_MARKERS = (
    "credential",
    "secret",
    "oauth",
    "token",
    "password",
    "authorization",
    "privatekey",
)
_MANAGEMENT_MARKERS = (
    "setup",
    "rotate",
    "rotation",
    "create",
    "update",
    "set",
    "delete",
    "remove",
    "revoke",
    "relink",
    "link",
    "connect",
    "authorize",
    "exchange",
    "refresh",
    "issue",
    "store",
    "save",
    "register",
    "write",
    "patch",
    "edit",
    "upload",
    "callback",
)
_CONNECTION_MARKERS = ("connection", "connector", "integration", "grant", "account")
_ROTATION_MARKERS = ("rotate", "rotation", "rollover", "cycle")


class IcuHubSecretArgumentError(ValueError):
    """An agent supplied credential material instead of using its bound grant."""


def _normalized_key(key: object) -> str:
    return re.sub(r"[^a-z0-9]", "", str(key).lower())


def _is_secret_key(key: object) -> bool:
    normalized = _normalized_key(key)
    return normalized in _SECRET_KEY_NAMES or normalized.endswith(_SECRET_KEY_SUFFIXES)


def _contains_credential_text(value: str) -> bool:
    return any(
        pattern.search(value) is not None
        for pattern in (
            _JWT_RE,
            _AUTHORIZATION_RE,
            _AUTHORIZATION_VALUE_RE,
            _CREDENTIAL_ASSIGNMENT_RE,
        )
    )


def _scrub_text(value: str) -> str:
    safe = _JWT_RE.sub(_REDACTED, value)
    safe = _AUTHORIZATION_RE.sub(
        lambda match: f"{match.group('prefix')}{_REDACTED}", safe,
    )
    safe = _AUTHORIZATION_VALUE_RE.sub(
        lambda match: f"{match.group('prefix')}{_REDACTED}", safe,
    )
    safe = _CREDENTIAL_ASSIGNMENT_RE.sub(
        lambda match: f"{match.group('prefix')}{_REDACTED}", safe,
    )
    return _URL_USERINFO_RE.sub(
        lambda match: f"{match.group('prefix')}{_REDACTED}@", safe,
    )


def redact_icuhub_sensitive(value: Any, *, _key: str = "", _depth: int = 0) -> Any:
    """Recursively remove credentials without mutating the source value.

    Secret-looking mapping keys are replaced wholesale.  Remaining strings are
    scrubbed for JWTs, Bearer/Basic authorization, URL userinfo, and common
    credential assignments.  Depth and breadth bounds fail closed on hostile
    result structures rather than recursing indefinitely.
    """
    if _is_secret_key(_key):
        return _REDACTED
    if _depth > _MAX_DEPTH:
        return "[DEPTH LIMIT]"
    if isinstance(value, Mapping):
        out: dict[str, Any] = {}
        for index, (child_key, child) in enumerate(value.items()):
            if index >= _MAX_CONTAINER_ITEMS:
                out["_truncated"] = True
                break
            key_text = str(child_key)
            out[key_text] = redact_icuhub_sensitive(
                child, _key=key_text, _depth=_depth + 1,
            )
        return out
    if isinstance(value, (list, tuple)):
        items = [
            redact_icuhub_sensitive(child, _depth=_depth + 1)
            for child in value[:_MAX_CONTAINER_ITEMS]
        ]
        if len(value) > _MAX_CONTAINER_ITEMS:
            items.append("[TRUNCATED]")
        return items
    if isinstance(value, str):
        return _scrub_text(value)
    if value is None or isinstance(value, (bool, int, float)):
        return value
    return _scrub_text(str(value))


def _schema_has_secret_fields(schema: Any, *, depth: int = 0) -> bool:
    if depth > _MAX_DEPTH:
        return True
    if isinstance(schema, Mapping):
        for key, child in schema.items():
            if (
                key == "properties"
                and isinstance(child, Mapping)
                and any(_is_secret_key(name) for name in child)
            ):
                return True
            if _schema_has_secret_fields(child, depth=depth + 1):
                return True
    elif isinstance(schema, (list, tuple)):
        return any(
            _schema_has_secret_fields(child, depth=depth + 1)
            for child in schema[:_MAX_CONTAINER_ITEMS]
        )
    return False


def _schema_has_property(schema: Any, wanted: str, *, depth: int = 0) -> bool:
    if depth > _MAX_DEPTH:
        return True
    if isinstance(schema, Mapping):
        for key, child in schema.items():
            if key == "properties" and isinstance(child, Mapping) and wanted in child:
                return True
            if _schema_has_property(child, wanted, depth=depth + 1):
                return True
    elif isinstance(schema, (list, tuple)):
        return any(
            _schema_has_property(child, wanted, depth=depth + 1)
            for child in schema[:_MAX_CONTAINER_ITEMS]
        )
    return False


def is_credential_management_operation(
    tool_name: str | None,
    spec: Mapping[str, Any] | None = None,
) -> bool:
    """Return whether an operation can accept or manage credential material."""
    compact = _normalized_key(tool_name or "")
    has_credential_marker = any(marker in compact for marker in _CREDENTIAL_MARKERS)
    has_management_marker = any(marker in compact for marker in _MANAGEMENT_MARKERS)
    if has_credential_marker and has_management_marker:
        return True
    if (
        any(marker in compact for marker in _CONNECTION_MARKERS)
        and any(marker in compact for marker in _ROTATION_MARKERS)
    ):
        return True
    if spec is None:
        return False
    input_schema = spec.get("inputSchema", spec.get("input_schema"))
    if _schema_has_secret_fields(input_schema):
        return True
    # Generic manifests sometimes name only ``connections.update`` and accept
    # the replacement secret as ``value``.  Keep those writes direct-only too.
    return bool(
        input_schema is not None
        and any(marker in compact for marker in _CONNECTION_MARKERS)
        and any(marker in compact for marker in _MANAGEMENT_MARKERS)
        and _schema_has_property(input_schema, "value")
    )


def assert_safe_agent_arguments(
    arguments: Any,
    *,
    tool_name: str | None = None,
) -> None:
    """Reject credential operations/arguments before any agent persistence.

    The check is recursive and deliberately independent of JSON-Schema
    validation: an unknown extra property or a malformed native tool call must
    not provide a path around the first-boundary secret ban.
    """
    if is_credential_management_operation(tool_name):
        raise IcuHubSecretArgumentError(
            "Credential management is available only through the direct browser API",
        )

    def inspect(value: Any, *, depth: int = 0) -> None:
        if depth > _MAX_DEPTH:
            raise IcuHubSecretArgumentError("ICUHUB arguments exceed the safe nesting limit")
        if isinstance(value, Mapping):
            for key, child in value.items():
                if _is_secret_key(key):
                    raise IcuHubSecretArgumentError(
                        "Secret-bearing ICUHUB tool arguments are forbidden; use the bound grant",
                    )
                inspect(child, depth=depth + 1)
            return
        if isinstance(value, (list, tuple)):
            for child in value[:_MAX_CONTAINER_ITEMS]:
                inspect(child, depth=depth + 1)
            if len(value) > _MAX_CONTAINER_ITEMS:
                raise IcuHubSecretArgumentError("ICUHUB arguments exceed the safe size limit")
            return
        if isinstance(value, str) and _contains_credential_text(value):
            raise IcuHubSecretArgumentError(
                "Credential text in ICUHUB tool arguments is forbidden; use the bound grant",
            )

    inspect(arguments)
