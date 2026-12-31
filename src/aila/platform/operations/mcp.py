"""Live, caller-authorized MCP operations for the generic chat catalog."""
from __future__ import annotations

import asyncio
import copy
import hashlib
import json
import logging
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Protocol

import httpx
from sqlalchemy.exc import SQLAlchemyError

from aila.api.constants import ROLE_ADMIN, ROLE_OPERATOR
from aila.platform.mcp.client import ResolvedInstance
from aila.platform.mcp.factory import make_bridge
from aila.platform.mcp.icuhub_gateway import (
    ICUHUB_SERVER_ID,
    IcuHubMcpGateway,
    IcuHubSchemaError,
    validate_with_schema,
)
from aila.platform.mcp.icuhub_safety import (
    IcuHubSecretArgumentError,
    assert_safe_agent_arguments,
    is_credential_management_operation,
    redact_icuhub_sensitive,
)
from aila.platform.mcp.instance_catalog import (
    McpInstanceCatalog,
    McpServerInstance,
    decode_capability_tags,
)
from aila.platform.mcp.server_specs import SERVER_SPECS
from aila.platform.mcp.tool_hash import ToolDescriptionMismatchError
from aila.platform.services.icuhub import (
    IcuHubDeploymentIdentity,
    IcuHubDeploymentIdentityMismatchError,
    IcuHubExecutionPrincipal,
    IcuHubGrantInactiveError,
    IcuHubGrantNotFoundError,
    IcuHubGrantRequiredError,
    bind_icuhub_principal,
    normalize_deployment_identity,
    resolve_icuhub_principal,
)

from .errors import OperationCatalogDriftError, OperationCatalogUnavailableError
from .models import (
    McpOperationBinding,
    OperationCatalogIssue,
    OperationCompleteness,
    OperationConnection,
    OperationContext,
    OperationDescriptor,
    OperationError,
    OperationResult,
)

__all__ = ["McpOperationProvider"]

_log = logging.getLogger(__name__)

_MAX_RESULT_CHARS = 64 * 1024
_MAX_DESCRIPTION_CHARS = 4000
_MAX_ERROR_CHARS = 2000
_TRANSPORT_ERRORS = (
    OSError,
    TimeoutError,
    RuntimeError,
    ValueError,
    TypeError,
    SQLAlchemyError,
    httpx.HTTPError,
)
_GRANT_ERRORS = (
    IcuHubGrantRequiredError,
    IcuHubGrantNotFoundError,
    IcuHubGrantInactiveError,
)
_DENIED_ERROR_KINDS = frozenset({
    "grant_required",
    "grant_inactive",
    "grant_revoked",
    "grant_disabled",
    "not_authorized",
    "unauthorized",
    "forbidden",
})
_RETRYABLE_READ_ERRORS = frozenset({
    "upstream_error",
    "unavailable",
    "timeout",
    "rate_limited",
    "connect_error",
})
_UNKNOWN_MUTATION_ERRORS = frozenset({
    "upstream_error",
    "unavailable",
    "timeout",
    "connect_error",
})
_CONFLICT_ERROR_KINDS = frozenset({
    "schema_drift",
    "deployment_drift",
    "server_binding_drift",
})
_STATE_ALIASES = {
    "ok": "ready",
    "ready": "ready",
    "complete": "completed",
    "completed": "completed",
    "success": "completed",
    "succeeded": "completed",
    "accepted": "accepted",
    "pending": "pending",
    "queued": "queued",
    "running": "running",
    "waiting": "pending",
    "pending_approval": "pending_approval",
    "failed": "failed",
    "failure": "failed",
    "error": "failed",
    "rejected": "failed",
    "denied": "denied",
    "unauthorized": "denied",
    "forbidden": "denied",
    "cancelled": "cancelled",
    "canceled": "cancelled",
    "conflict": "conflict",
    "no_op": "completed",
    "unknown": "unknown",
}
_PENDING_STATES = frozenset({"pending", "queued", "running", "pending_approval"})
_TERMINAL_FAILURE_STATES = frozenset({"failed", "denied", "cancelled", "conflict"})


@dataclass(frozen=True, slots=True)
class _ServerConfig:
    server_id: str
    module_id: str
    instance: McpServerInstance | None = None


class _InstanceCatalog(Protocol):
    async def list_instances(
        self,
        *,
        include_disabled: bool,
        approved_only: bool,
    ) -> list[McpServerInstance]: ...


def _interactive_user(context: OperationContext) -> bool:
    return (
        context.auth_type == "user"
        and bool(context.user_id)
        and context.user_id != "system"
    )


def _operator_user(context: OperationContext) -> bool:
    return _interactive_user(context) and context.role in {ROLE_ADMIN, ROLE_OPERATOR}


def _canonical_json(value: Any) -> str:
    return json.dumps(
        value,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    )


def _spec_fingerprint(spec: Mapping[str, Any]) -> str:
    return hashlib.sha256(
        _canonical_json(spec).encode("utf-8"),
    ).hexdigest()


def _approved_catalog_hash(specs: list[dict[str, Any]]) -> str:
    """Match the admin approval pin over the exact callable tool policy."""

    payload = [
        {
            "name": str(spec.get("name") or ""),
            "params": [
                {
                    "name": str(param.get("name") or ""),
                    "type": str(param.get("type") or "any"),
                    "required": bool(param.get("required")),
                    **({"default": param["default"]} if "default" in param else {}),
                }
                for param in sorted(
                    spec.get("params") or [],
                    key=lambda item: str(item.get("name") or ""),
                )
                if isinstance(param, Mapping)
            ],
            "inputSchema": spec.get("inputSchema") or {},
            "outputSchema": spec.get("outputSchema"),
            "annotations": spec.get("annotations") or {},
            "_meta": spec.get("_meta") or {},
        }
        for spec in sorted(specs, key=lambda item: str(item.get("name") or ""))
    ]
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


_COMPLETENESS_KEYS = frozenset({
    "coverage",
    "query_plan",
    "page",
    "snapshot_id",
    "total",
    "total_count",
    "total_returned",
    "next_offset",
    "artifacts",
    "continuation",
    "export_id",
    "row_count",
    "byte_count",
    "sha256",
    "expires_at",
})


def _completeness_projection(value: Any) -> dict[str, Any]:
    if not isinstance(value, Mapping):
        return {}
    return {
        key: copy.deepcopy(value[key])
        for key in _COMPLETENESS_KEYS
        if key in value
    }


def _contains_truncation(value: Any, *, depth: int = 0) -> bool:
    if depth > 8:
        return False
    if isinstance(value, Mapping):
        if value.get("truncated") is True or value.get("complete") is False:
            return True
        return any(
            _contains_truncation(item, depth=depth + 1)
            for key, item in value.items()
            if key in {"result", "coverage", "_mcp_structured", "data"}
        )
    return False


def _bounded(value: Any) -> Any:
    safe = redact_icuhub_sensitive(value)
    encoded = _canonical_json(safe)
    if len(encoded) <= _MAX_RESULT_CHARS:
        return safe
    digest = hashlib.sha256(encoded.encode("utf-8")).hexdigest()
    result = safe.get("result") if isinstance(safe, Mapping) else None
    projected_result: dict[str, Any] = {
        "complete": False,
        "truncated": True,
        "sha256": digest,
        "preview": {
            "encoding": "canonical_json_prefix",
            "text": encoded[: 16 * 1024],
            "complete": False,
        },
    }
    projected_result.update(_completeness_projection(result))
    output: dict[str, Any] = {}
    if isinstance(safe, Mapping):
        for key in (
            "status", "state", "action_id", "correlation_id", "outcome",
            "recovery", "automatic_replay",
        ):
            if key in safe:
                output[key] = safe[key]
    output.update({
        "complete": False,
        "truncated": True,
        "sha256": digest,
        "result": projected_result,
    })
    return output


def _result_completeness(raw: Mapping[str, Any], data: Any) -> OperationCompleteness | None:
    if not _contains_truncation(raw) and not _contains_truncation(data):
        return None
    result = raw.get("result")
    result = result if isinstance(result, Mapping) else {}
    coverage = result.get("coverage")
    coverage = coverage if isinstance(coverage, Mapping) else {}
    reason_value = coverage.get("reason")
    reason = (
        _safe_text(reason_value, limit=120)
        if reason_value
        else "incomplete_coverage" if coverage.get("complete") is False else "result_truncated"
    )
    digest = data.get("sha256") if isinstance(data, Mapping) else None
    if not isinstance(digest, str) and isinstance(result.get("sha256"), str):
        digest = result["sha256"]
    artifacts = result.get("artifacts")
    if not isinstance(artifacts, list) and isinstance(raw.get("artifacts"), list):
        artifacts = raw["artifacts"]
    safe_artifacts = [
        copy.deepcopy(dict(redact_icuhub_sensitive(item)))
        for item in (artifacts or [])[:8]
        if isinstance(item, Mapping)
    ]
    continuation = result.get("continuation")
    if not isinstance(continuation, Mapping):
        continuation = raw.get("continuation")
    continuation_output = (
        copy.deepcopy(dict(redact_icuhub_sensitive(continuation)))
        if isinstance(continuation, Mapping)
        else None
    )
    page = result.get("page")
    snapshot_id = result.get("snapshot_id")
    if (
        continuation_output is None
        and isinstance(page, Mapping)
        and isinstance(page.get("next_offset"), int)
        and isinstance(snapshot_id, str)
    ):
        continuation_output = {
            "operation": "read_incident_page",
            "snapshot_id": snapshot_id,
            "offset": page["next_offset"],
            "limit": page.get("limit"),
        }
    if len(_canonical_json(safe_artifacts)) > 16 * 1024:
        safe_artifacts = []
    if (
        continuation_output is not None
        and len(_canonical_json(continuation_output)) > 16 * 1024
    ):
        continuation_output = None
    if not isinstance(digest, str) or len(digest) != 64 or any(
        char not in "0123456789abcdef" for char in digest
    ):
        digest = None
    return OperationCompleteness(
        complete=False,
        reason=reason,
        truncated=(
            reason == "result_truncated"
            or (isinstance(data, Mapping) and data.get("truncated") is True)
            or result.get("truncated") is True
        ),
        sha256=digest if isinstance(digest, str) else None,
        artifacts=safe_artifacts,
        continuation=continuation_output,
    )


def _finalize_raw_result(
    descriptor: OperationDescriptor,
    raw: Mapping[str, Any],
    *,
    personal: bool,
) -> OperationResult:
    result = _result_from_raw(descriptor, raw, personal=personal)
    completeness = _result_completeness(raw, result.data)
    if completeness is not None:
        result = result.model_copy(update={"completeness": completeness})
    return result


def _safe_text(value: Any, *, limit: int) -> str:
    return str(redact_icuhub_sensitive(value))[:limit]


def _error(
    descriptor: OperationDescriptor,
    *,
    status: str,
    kind: str,
    message: str,
    retryable: bool = False,
    data: Any = None,
    details: Any = None,
) -> OperationResult:
    return OperationResult(
        status=status,  # type: ignore[arg-type]
        operation_id=descriptor.operation_id,
        data=data,
        error=OperationError(
            kind=kind,
            message=_safe_text(message, limit=_MAX_ERROR_CHARS),
            retryable=retryable,
            details=details,
        ),
    )


def _tool_name(descriptor: OperationDescriptor) -> str | None:
    binding = descriptor.binding
    if not isinstance(binding, McpOperationBinding):
        return None
    if not descriptor.server_id or binding.server_id != descriptor.server_id:
        return None
    private_name = descriptor.provider_state.get("tool_name")
    if private_name is not None and private_name != binding.tool_name:
        return None
    return binding.tool_name if binding.tool_name else None


def _schema_for_descriptor(schema: Any) -> dict[str, Any] | None:
    if schema is None:
        return None
    if schema is True:
        return {}
    if schema is False:
        return {"not": {}}
    if not isinstance(schema, Mapping):
        raise IcuHubSchemaError("MCP output schema must be an object or boolean")
    return copy.deepcopy(dict(schema))


def _validate_schema_examples(
    schema: Any,
    *,
    tool_name: str,
    schema_kind: str,
) -> None:
    if not isinstance(schema, Mapping) or "examples" not in schema:
        return
    examples = schema.get("examples")
    if not isinstance(examples, list) or len(examples) > 16:
        raise IcuHubSchemaError(
            f"MCP tool {tool_name!r} {schema_kind} examples must be a bounded array"
        )
    for example in examples:
        try:
            validate_with_schema(example, schema)
        except IcuHubSchemaError as exc:
            raise IcuHubSchemaError(
                f"MCP tool {tool_name!r} has an invalid {schema_kind} example"
            ) from exc


def _normalized_specs(raw_specs: Any) -> list[dict[str, Any]]:
    if not isinstance(raw_specs, list):
        raise IcuHubSchemaError("MCP catalog did not return a tools array")
    names: set[str] = set()
    normalized: list[dict[str, Any]] = []
    for raw in raw_specs:
        if not isinstance(raw, Mapping):
            raise IcuHubSchemaError("MCP catalog contains a non-object tool")
        spec = copy.deepcopy(dict(redact_icuhub_sensitive(raw)))
        name = spec.get("name")
        if (
            not isinstance(name, str)
            or not name
            or len(name) > 200
            or any(ord(char) < 32 for char in name)
        ):
            raise IcuHubSchemaError("MCP catalog contains an invalid tool name")
        if name in names:
            raise IcuHubSchemaError("MCP catalog contains a duplicate tool name")
        names.add(name)
        input_schema = spec.get("inputSchema")
        if input_schema is None:
            input_schema = {
                "type": "object",
                "additionalProperties": True,
                "maxProperties": 64,
            }
            spec["inputSchema"] = input_schema
        if not isinstance(input_schema, Mapping) or input_schema.get("type") != "object":
            raise IcuHubSchemaError(f"MCP tool {name!r} has no object input schema")
        _schema_for_descriptor(spec.get("outputSchema"))
        _validate_schema_examples(input_schema, tool_name=name, schema_kind="input")
        _validate_schema_examples(spec.get("outputSchema"), tool_name=name, schema_kind="output")
        try:
            _canonical_json(spec)
        except (TypeError, ValueError) as exc:
            raise IcuHubSchemaError("MCP catalog entries must be finite JSON") from exc
        normalized.append(spec)
    return normalized


def _icuhub_metadata(spec: Mapping[str, Any]) -> Mapping[str, Any]:
    """Return only the documented namespaced, nonsecret ICUHUB metadata."""

    meta = spec.get("_meta")
    if not isinstance(meta, Mapping):
        return {}
    namespaced = meta.get("icuhub")
    return namespaced if isinstance(namespaced, Mapping) else {}


def _bounded_string_list(value: Any, *, item_limit: int = 500) -> list[str]:
    if not isinstance(value, list):
        return []
    output: list[str] = []
    for item in value[:64]:
        if not isinstance(item, str):
            continue
        text = _safe_text(item, limit=item_limit).strip()
        if text and text not in output:
            output.append(text)
    return output


def _connection_metadata(meta: Mapping[str, Any]) -> OperationConnection | None:
    raw = meta.get("connection")
    if not isinstance(raw, Mapping):
        return None
    kind = _safe_text(raw.get("kind"), limit=128).strip() if isinstance(raw.get("kind"), str) else ""
    slug = _safe_text(raw.get("slug"), limit=200).strip() if isinstance(raw.get("slug"), str) else ""
    if not kind or not slug:
        return None
    display_name = _safe_text(raw.get("display_name"), limit=240).strip() if isinstance(raw.get("display_name"), str) else ""
    manifest_version = _safe_text(raw.get("manifest_version"), limit=80).strip() if isinstance(raw.get("manifest_version"), str) else ""
    health_status = _safe_text(raw.get("health_status"), limit=80).strip() if isinstance(raw.get("health_status"), str) else ""
    return OperationConnection(
        kind=kind,
        slug=slug,
        display_name=display_name,
        manifest_version=manifest_version or None,
        health_status=health_status or None,
    )


def _intent_examples(meta: Mapping[str, Any]) -> list[str]:
    raw = meta.get("intent_examples")
    if not isinstance(raw, list):
        return []
    examples: list[str] = []
    for item in raw[:32]:
        value = item
        if isinstance(item, Mapping):
            value = item.get("intent") or item.get("example")
        if not isinstance(value, str):
            continue
        text = _safe_text(value, limit=500).strip()
        if text and text not in examples:
            examples.append(text)
    return examples


def _effect(spec: Mapping[str, Any], *, personal: bool) -> tuple[str, str, str | None, bool]:
    annotations = spec.get("annotations")
    annotations = annotations if isinstance(annotations, Mapping) else {}
    destructive = annotations.get("destructiveHint") is True
    replay_safe = annotations.get("readOnlyHint") is True and not destructive
    declared_risk = _icuhub_metadata(spec).get("risk")
    sensitive_read = replay_safe and declared_risk == "sensitive"
    if destructive:
        risk, approval = "destructive", "always"
    elif sensitive_read:
        # Approval and replay safety are independent: an export can be
        # idempotent while still requiring an operator's durable confirmation.
        risk, approval = "sensitive", "always"
    elif replay_safe:
        risk, approval = "read", "never"
    elif annotations.get("openWorldHint") is True:
        risk, approval = "external", "consequential"
    else:
        risk, approval = "write", "consequential"
    required_role = ROLE_OPERATOR if not replay_safe or sensitive_read or not personal else None
    return risk, approval, required_role, replay_safe


def _replay_safe(descriptor: OperationDescriptor) -> bool:
    value = descriptor.provider_state.get("replay_safe")
    return value if isinstance(value, bool) else descriptor.risk == "read"


def _descriptor(
    spec: Mapping[str, Any],
    *,
    server_id: str,
    module_id: str | None,
    principal: IcuHubExecutionPrincipal | None = None,
    instance_id: str | None = None,
    server_binding: Mapping[str, Any] | None = None,
) -> OperationDescriptor:
    tool_name = str(spec["name"])
    personal = principal is not None
    risk, approval, required_role, replay_safe = _effect(spec, personal=personal)
    metadata = _icuhub_metadata(spec)
    description = _safe_text(
        spec.get("description") or tool_name,
        limit=_MAX_DESCRIPTION_CHARS,
    ).strip()
    summary = (description.splitlines()[0] if description else tool_name)[:240]
    scope = "" if module_id in (None, "platform") else f"{module_id}:"
    spec_fingerprint = _spec_fingerprint(spec)
    if personal:
        if server_binding is None:
            raise IcuHubSchemaError("Personal ICUHUB descriptors require a deployment binding")
        fingerprint = _spec_fingerprint({
            "spec": spec,
            "server_binding": dict(server_binding),
        })
    else:
        fingerprint = spec_fingerprint
    return OperationDescriptor(
        operation_id=f"mcp:{scope}{server_id}:{tool_name}",
        origin="mcp",
        module_id=module_id,
        server_id=server_id,
        summary=summary,
        description=description,
        examples=_intent_examples(metadata),
        capability_tags=_bounded_string_list(
            metadata.get("capability_tags"), item_limit=80
        ),
        connection=_connection_metadata(metadata),
        input_schema=copy.deepcopy(dict(spec["inputSchema"])),
        output_schema=_schema_for_descriptor(spec.get("outputSchema")),
        risk=risk,  # type: ignore[arg-type]
        delivery="json",
        required_role=required_role,
        grant_required=personal,
        fingerprint=fingerprint,
        presentation="structured",
        binding=McpOperationBinding(server_id=server_id, tool_name=tool_name),
        approval=approval,  # type: ignore[arg-type]
        connection_required=personal,
        idempotency_supported=personal and not replay_safe,
        idempotency_required=personal and not replay_safe,
        provider_state={
            "tool_name": tool_name,
            "spec": copy.deepcopy(dict(spec)),
            "spec_fingerprint": spec_fingerprint,
            "replay_safe": replay_safe,
            "search_keywords": _bounded_string_list(
                metadata.get("search_keywords"), item_limit=120
            ),
            "grant_id": principal.grant_id if principal is not None else None,
            "module_id": module_id,
            "instance_id": instance_id,
            "server_binding": (
                copy.deepcopy(dict(server_binding))
                if server_binding is not None
                else None
            ),
        },
    )


def _raw_state(raw: Mapping[str, Any]) -> str | None:
    structured = raw.get("_mcp_structured")
    containers = [raw]
    if isinstance(structured, Mapping):
        containers.append(structured)
    supplied: list[str] = []
    for container in containers:
        for key in ("state", "status"):
            value = container.get(key)
            if isinstance(value, str) and value.strip():
                supplied.append(value.strip().lower())
    normalized = [_STATE_ALIASES.get(value, value) for value in supplied]
    for failure in ("failed", "denied", "cancelled", "conflict"):
        if failure in normalized:
            return failure
    if "pending_approval" in normalized:
        return "pending_approval"
    for pending in ("running", "queued", "pending"):
        if pending in normalized:
            return pending
    for value in normalized:
        if value not in {"ready", "completed", "accepted"}:
            return value
    for terminal in ("completed", "accepted", "ready"):
        if terminal in normalized:
            return terminal
    return None


def _raw_error_message(raw: Mapping[str, Any], *, personal: bool) -> str:
    for key in ("error", "detail", "message", "reason"):
        value = raw.get(key)
        if isinstance(value, str) and value.strip():
            return _safe_text(value, limit=_MAX_ERROR_CHARS)
    owner = "ICUHUB" if personal else "MCP"
    kind = raw.get("error_kind")
    return f"{owner} operation failed ({kind})" if kind else f"{owner} operation failed"


def _result_from_raw(
    descriptor: OperationDescriptor,
    raw: Mapping[str, Any],
    *,
    personal: bool,
) -> OperationResult:
    try:
        data = _bounded(raw)
    except (TypeError, ValueError) as exc:
        return _error(
            descriptor,
            status="unknown" if not _replay_safe(descriptor) else "failed",
            kind="invalid_response",
            message=f"MCP result was not finite JSON ({type(exc).__name__})",
        )
    kind_value = raw.get("error_kind")
    kind = kind_value if isinstance(kind_value, str) else "upstream_error"
    state = _raw_state(raw)
    if raw.get("outcome") == "unknown":
        return _error(
            descriptor,
            status="unknown",
            kind=kind,
            message=_raw_error_message(raw, personal=personal),
            data=data,
            details={"outcome": "unknown", "automatic_replay": False},
        )
    if raw.get("status") == "error" or raw.get("is_error") is True:
        if kind in _CONFLICT_ERROR_KINDS:
            return _error(
                descriptor,
                status="conflict",
                kind=kind,
                message=_raw_error_message(raw, personal=personal),
                data=data,
            )
        if state in _TERMINAL_FAILURE_STATES and (
            raw.get("status") != "error" or state != "failed"
        ):
            return _error(
                descriptor,
                status=state,
                kind=kind if isinstance(kind_value, str) else state,
                message=_raw_error_message(raw, personal=personal),
                data=data,
            )
        if (
            kind in _UNKNOWN_MUTATION_ERRORS
            and not _replay_safe(descriptor)
            and raw.get("outcome") != "not_attempted"
        ):
            return _error(
                descriptor,
                status="unknown",
                kind=kind,
                message=_raw_error_message(raw, personal=personal),
                data=data,
                details={"outcome": "unknown", "automatic_replay": False},
            )
        if kind == "invalid_response" and not _replay_safe(descriptor):
            return _error(
                descriptor,
                status="unknown",
                kind=kind,
                message=_raw_error_message(raw, personal=personal),
                data=data,
                details={"outcome": "unknown", "automatic_replay": False},
            )
        denied = kind in _DENIED_ERROR_KINDS
        return _error(
            descriptor,
            status="denied" if denied else "failed",
            kind=kind,
            message=_raw_error_message(raw, personal=personal),
            retryable=_replay_safe(descriptor) and kind in _RETRYABLE_READ_ERRORS,
            data=data,
        )

    if state in _PENDING_STATES:
        return OperationResult(
            status=state,  # type: ignore[arg-type]
            operation_id=descriptor.operation_id,
            data=data,
        )
    if state in _TERMINAL_FAILURE_STATES:
        return _error(
            descriptor,
            status=state,
            kind=kind if raw.get("status") == "error" else state,
            message=_raw_error_message(raw, personal=personal),
            data=data,
        )
    if state in {"ready", "completed", "accepted"}:
        return OperationResult(
            status=state,  # type: ignore[arg-type]
            operation_id=descriptor.operation_id,
            data=data,
        )
    if state == "unknown" or (state is None and not _replay_safe(descriptor)):
        return _error(
            descriptor,
            status="unknown",
            kind="unknown_outcome",
            message="The mutation outcome is unknown; automatic replay is forbidden",
            data=data,
            details={"outcome": "unknown", "automatic_replay": False},
        )
    if state is None and _replay_safe(descriptor):
        return OperationResult(
            status="ready", operation_id=descriptor.operation_id, data=data,
        )
    return _error(
        descriptor,
        status="unknown" if not _replay_safe(descriptor) else "failed",
        kind="invalid_response",
        message="MCP operation returned an unsupported result state",
        data=data,
        details={"outcome": "unknown"} if not _replay_safe(descriptor) else None,
    )


def _catalog_fault_kind(exc: Exception) -> str:
    return "drift" if isinstance(
        exc,
        (
            IcuHubDeploymentIdentityMismatchError,
            IcuHubSchemaError,
            ToolDescriptionMismatchError,
            OperationCatalogDriftError,
        ),
    ) else "unavailable"


def _strict_catalog_fault(exc: Exception) -> Exception:
    if isinstance(
        exc,
        (
            IcuHubDeploymentIdentityMismatchError,
            IcuHubSchemaError,
            ToolDescriptionMismatchError,
        ),
    ):
        return OperationCatalogDriftError(
            "The live MCP catalog changed; request fresh discovery and approval",
        )
    return OperationCatalogUnavailableError(
        "The live MCP catalog could not be reauthorized",
        retryable=True,
    )


class McpOperationProvider:
    """Discover and invoke MCP tools without process-global caller state."""

    def __init__(
        self,
        platform: Any | None = None,
        *,
        gateway_factory: Callable[[], IcuHubMcpGateway] = IcuHubMcpGateway,
        bridge_factory: Callable[..., Any] = make_bridge,
        instance_catalog: _InstanceCatalog | None = None,
    ) -> None:
        del platform
        self._gateway_factory = gateway_factory
        self._bridge_factory = bridge_factory
        self._instance_catalog = (
            instance_catalog if instance_catalog is not None else McpInstanceCatalog()
        )

    async def _close(self, resource: Any) -> None:
        try:
            await resource.aclose()
        except (OSError, RuntimeError) as exc:
            _log.warning("MCP resource close failed (%s)", type(exc).__name__)

    async def _list_icuhub(self, context: OperationContext) -> list[OperationDescriptor]:
        if not _interactive_user(context):
            return []
        try:
            principal = await resolve_icuhub_principal(
                context.user_id,
                team_id=context.team_id,
                grant_id=context.icuhub_grant_id,
            )
        except IcuHubGrantRequiredError:
            return []
        if (
            principal.user_id != context.user_id
            or principal.team_id != context.team_id
            or (
                context.icuhub_grant_id is not None
                and principal.grant_id != context.icuhub_grant_id
            )
        ):
            return []
        gateway = self._gateway_factory()
        try:
            identity = normalize_deployment_identity(
                await gateway.deployment_identity(),
            )
            async with bind_icuhub_principal(principal):
                specs = await gateway.list_tool_specs(
                    user_id=context.user_id,
                    team_id=context.team_id,
                    refresh=True,
                    expected_identity=identity,
                )
        finally:
            await self._close(gateway)
        descriptors: list[OperationDescriptor] = []
        for spec in _normalized_specs(specs):
            if is_credential_management_operation(spec["name"], spec):
                continue
            descriptor = _descriptor(
                spec,
                server_id=ICUHUB_SERVER_ID,
                module_id=None,
                principal=principal,
                server_binding=identity.model_dump(mode="json"),
            )
            if descriptor.required_role is not None and context.role not in {
                ROLE_ADMIN,
                ROLE_OPERATOR,
            }:
                continue
            descriptors.append(descriptor)
        return descriptors

    async def _server_configs(self, context: OperationContext) -> list[_ServerConfig]:
        # Static REA/reverser-belt/audit/android servers are process-shared,
        # stateful, and target/path sensitive. They remain available only to
        # governed module dispatch; the generic operator catalog requires an
        # approved external instance with an exact schema/tool pin instead.
        configs: dict[tuple[str, str], _ServerConfig] = {}
        rows = await self._instance_catalog.list_instances(
            include_disabled=False,
            approved_only=True,
        )
        for row in rows:
            if getattr(row, "enabled", True) is not True:
                continue
            if getattr(row, "approval_state", "approved") != "approved":
                continue
            if row.name.casefold() == ICUHUB_SERVER_ID or row.name in SERVER_SPECS:
                continue
            if not isinstance(getattr(row, "approved_hash", None), str) or not row.approved_hash:
                # Approval without a callable-catalog pin is not per-tool
                # authorization. Legacy rows must be re-approved explicitly.
                continue
            if row.team_id is not None and row.team_id != context.team_id:
                # Team-pinned targets require an exact match; operator-approved
                # global targets are shared, while other teams' targets stay hidden.
                continue
            module_id = row.module_scope or "platform"
            configs[(module_id, row.name)] = _ServerConfig(
                row.name,
                module_id,
                row,
            )
        return [configs[key] for key in sorted(configs)]

    @staticmethod
    def _pin_instance(bridge: Any, row: McpServerInstance | None) -> None:
        if row is None:
            return
        bridge._resolved = ResolvedInstance(
            url=row.endpoint,
            source="catalog",
            instance_id=row.id,
            capability_tags=tuple(decode_capability_tags(row.capability_tags)),
            name=row.name,
            module_scope=row.module_scope,
            transport=row.transport,
        )

    @staticmethod
    async def _server_binding(bridge: Any, config: _ServerConfig) -> dict[str, Any]:
        if config.instance is not None:
            endpoint = config.instance.endpoint
            transport = config.instance.transport
            instance_id = config.instance.id
        else:
            resolved = await bridge._client.resolve()
            endpoint = resolved.url
            transport = await bridge._client._effective_transport()
            instance_id = resolved.instance_id
        return {
            "endpoint": endpoint,
            "transport": transport,
            "instance_id": instance_id,
            "module_id": config.module_id,
        }

    async def _list_bridge(self, config: _ServerConfig) -> list[OperationDescriptor]:
        bridge = self._bridge_factory(config.server_id, module_id=config.module_id)
        try:
            self._pin_instance(bridge, config.instance)
            binding = await self._server_binding(bridge, config)
            specs = _normalized_specs(await bridge.list_tool_specs())
            approved_hash = getattr(config.instance, "approved_hash", None)
            if not isinstance(approved_hash, str) or _approved_catalog_hash(specs) != approved_hash:
                raise OperationCatalogDriftError(
                    "The approved MCP tool policy changed; reapprove the exact live catalog"
                )
        finally:
            await self._close(bridge)
        return [
            _descriptor(
                spec,
                server_id=config.server_id,
                module_id=config.module_id,
                instance_id=binding["instance_id"],
                server_binding=binding,
            )
            for spec in specs
        ]

    async def _try_list_bridge(
        self,
        config: _ServerConfig,
        *,
        strict: bool,
    ) -> tuple[list[OperationDescriptor], OperationCatalogIssue | None]:
        try:
            return await self._list_bridge(config), None
        except (OperationCatalogDriftError, OperationCatalogUnavailableError) as exc:
            if strict:
                raise
            kind = "drift" if isinstance(exc, OperationCatalogDriftError) else "unavailable"
            return [], OperationCatalogIssue(
                source=f"mcp:{config.server_id}",
                kind=kind,
                message=_safe_text(exc, limit=500),
            )
        except _TRANSPORT_ERRORS as exc:
            if strict:
                raise _strict_catalog_fault(exc) from exc
            _log.info(
                "MCP catalog unavailable for %s/%s (%s)",
                config.module_id,
                config.server_id,
                type(exc).__name__,
            )
            return [], OperationCatalogIssue(
                source=f"mcp:{config.server_id}",
                kind=_catalog_fault_kind(exc),  # type: ignore[arg-type]
                message=f"Live catalog rejected or unavailable ({type(exc).__name__})",
            )

    async def list_operations_with_health(
        self,
        context: OperationContext,
        *,
        strict: bool = False,
    ) -> tuple[list[OperationDescriptor], list[OperationCatalogIssue]]:
        """Return only live authorized tools and every failed source explicitly."""

        if not _interactive_user(context):
            return [], []
        issues: list[OperationCatalogIssue] = []
        try:
            descriptors = await self._list_icuhub(context)
        except _GRANT_ERRORS as exc:
            # An unlinked optional account is a genuinely empty personal source;
            # an inactive/revoked selected grant is an explicit denial instead.
            descriptors = []
            if not isinstance(exc, IcuHubGrantRequiredError):
                issues.append(OperationCatalogIssue(
                    source="mcp:icuhub",
                    kind="denied",
                    message="The selected personal grant is inactive, revoked, or replaced",
                ))
        except (OperationCatalogDriftError, OperationCatalogUnavailableError) as exc:
            if strict:
                raise
            descriptors = []
            issues.append(OperationCatalogIssue(
                source="mcp:icuhub",
                kind="drift" if isinstance(exc, OperationCatalogDriftError) else "unavailable",
                message=_safe_text(exc, limit=500),
            ))
        except _TRANSPORT_ERRORS as exc:
            if strict:
                raise _strict_catalog_fault(exc) from exc
            _log.info("Personal ICUHUB catalog unavailable (%s)", type(exc).__name__)
            descriptors = []
            issues.append(OperationCatalogIssue(
                source="mcp:icuhub",
                kind=_catalog_fault_kind(exc),  # type: ignore[arg-type]
                message=f"Personal live catalog rejected or unavailable ({type(exc).__name__})",
            ))
        if _operator_user(context):
            try:
                configs = await self._server_configs(context)
            except _TRANSPORT_ERRORS as exc:
                if strict:
                    raise _strict_catalog_fault(exc) from exc
                _log.info("Configured MCP instance catalog unavailable (%s)", type(exc).__name__)
                configs = []
                issues.append(OperationCatalogIssue(
                    source="mcp:instances",
                    kind="unavailable",
                    message=f"Approved server catalog unavailable ({type(exc).__name__})",
                ))
            if configs:
                groups = await asyncio.gather(
                    *(self._try_list_bridge(config, strict=strict) for config in configs),
                )
                for group, issue in groups:
                    descriptors.extend(group)
                    if issue is not None:
                        issues.append(issue)
        return sorted(descriptors, key=lambda item: item.operation_id), issues

    async def list_operations(
        self,
        context: OperationContext,
        *,
        strict: bool = False,
    ) -> list[OperationDescriptor]:
        descriptors, _issues = await self.list_operations_with_health(
            context, strict=strict
        )
        return descriptors

    async def _resolve_invocation_principal(
        self,
        descriptor: OperationDescriptor,
        context: OperationContext,
    ) -> IcuHubExecutionPrincipal | OperationResult:
        grant_id = descriptor.provider_state.get("grant_id")
        if not isinstance(grant_id, str) or not grant_id:
            return _error(
                descriptor,
                status="denied",
                kind="grant_binding_required",
                message="The operation has no trusted personal ICUHUB grant binding",
            )
        context_grant_id = context.icuhub_grant_id
        if context_grant_id is not None and context_grant_id != grant_id:
            return _error(
                descriptor,
                status="conflict",
                kind="grant_binding_mismatch",
                message="The approved ICUHUB grant does not match this operation binding",
            )
        if not _replay_safe(descriptor) and context_grant_id is None:
            return _error(
                descriptor,
                status="conflict",
                kind="approved_grant_required",
                message="Mutation confirmation must reauthorize the exact approved ICUHUB grant",
            )
        try:
            principal = await resolve_icuhub_principal(
                context.user_id,
                team_id=context.team_id,
                grant_id=context_grant_id if context_grant_id is not None else grant_id,
            )
        except IcuHubGrantNotFoundError:
            return _error(
                descriptor,
                status="denied",
                kind="grant_revoked",
                message="The personal ICUHUB grant was revoked, replaced, or changed team",
            )
        except (IcuHubGrantRequiredError, IcuHubGrantInactiveError):
            return _error(
                descriptor,
                status="denied",
                kind="grant_inactive",
                message="The personal ICUHUB grant is not active",
            )
        except _TRANSPORT_ERRORS as exc:
            return _error(
                descriptor,
                status="failed",
                kind="authorization_unavailable",
                message=f"ICUHUB grant reauthorization failed ({type(exc).__name__})",
            )
        if (
            principal.user_id != context.user_id
            or principal.team_id != context.team_id
            or principal.grant_id != grant_id
        ):
            return _error(
                descriptor,
                status="conflict",
                kind="grant_binding_mismatch",
                message="ICUHUB reauthorization returned a different user, team, or grant",
            )
        return principal

    async def _invoke_icuhub(
        self,
        descriptor: OperationDescriptor,
        arguments: dict[str, Any],
        context: OperationContext,
        idempotency_namespace: str,
        tool_name: str,
    ) -> OperationResult:
        try:
            assert_safe_agent_arguments(arguments, tool_name=tool_name)
        except IcuHubSecretArgumentError as exc:
            return _error(
                descriptor,
                status="failed",
                kind="secret_arguments_rejected",
                message=str(exc),
            )
        if descriptor.required_role is not None and not _operator_user(context):
            return _error(
                descriptor,
                status="denied",
                kind="operator_required",
                message="An interactive operator user is required for this MCP mutation",
            )
        read_only = _replay_safe(descriptor)
        if not read_only and not idempotency_namespace.strip():
            return _error(
                descriptor,
                status="failed",
                kind="idempotency_required",
                message="A stable idempotency namespace is required for ICUHUB mutations",
            )
        principal = await self._resolve_invocation_principal(descriptor, context)
        if isinstance(principal, OperationResult):
            return principal
        expected_spec = descriptor.provider_state.get("spec")
        if not isinstance(expected_spec, Mapping):
            return _error(
                descriptor,
                status="conflict",
                kind="schema_drift",
                message="The trusted ICUHUB schema is unavailable; discover the operation again",
            )
        expected_binding = descriptor.provider_state.get("server_binding")
        if not isinstance(expected_binding, Mapping):
            return _error(
                descriptor,
                status="conflict",
                kind="deployment_binding_required",
                message="The trusted ICUHUB deployment binding is unavailable; discover again",
            )
        try:
            expected_identity = normalize_deployment_identity(
                IcuHubDeploymentIdentity(
                    base_url=expected_binding.get("base_url"),
                    client_id=expected_binding.get("client_id"),
                ),
            )
        except (TypeError, ValueError):
            return _error(
                descriptor,
                status="conflict",
                kind="deployment_binding_required",
                message="The trusted ICUHUB deployment binding is invalid; discover again",
            )
        gateway = self._gateway_factory()
        try:
            try:
                current_identity = normalize_deployment_identity(
                    await gateway.deployment_identity(),
                )
            except _GRANT_ERRORS:
                return _error(
                    descriptor,
                    status="denied",
                    kind="grant_inactive",
                    message="The personal ICUHUB grant is not active",
                )
            except _TRANSPORT_ERRORS as exc:
                return _error(
                    descriptor,
                    status="failed",
                    kind="authorization_unavailable",
                    message=f"ICUHUB deployment reauthorization failed ({type(exc).__name__})",
                    retryable=True,
                )
            if current_identity != expected_identity:
                return _error(
                    descriptor,
                    status="conflict",
                    kind="deployment_drift",
                    message="The ICUHUB deployment changed; request fresh approval",
                )
            async with bind_icuhub_principal(principal):
                raw = await gateway.call(
                    tool_name,
                    arguments,
                    user_id=context.user_id,
                    team_id=context.team_id,
                    idempotency_namespace=idempotency_namespace,
                    refresh_catalog=True,
                    expected_spec=expected_spec,
                    expected_identity=expected_identity,
                )
        except IcuHubDeploymentIdentityMismatchError:
            return _error(
                descriptor,
                status="conflict",
                kind="deployment_drift",
                message="The ICUHUB deployment changed; request fresh approval",
            )
        except ToolDescriptionMismatchError:
            return _error(
                descriptor,
                status="conflict",
                kind="schema_drift",
                message="The live ICUHUB schema changed; request fresh approval",
            )
        except _GRANT_ERRORS:
            return _error(
                descriptor,
                status="denied",
                kind="grant_inactive",
                message="The personal ICUHUB grant is not active",
            )
        except _TRANSPORT_ERRORS as exc:
            return _error(
                descriptor,
                status="failed" if read_only else "unknown",
                kind="upstream_error",
                message=f"ICUHUB request failed ({type(exc).__name__})",
                retryable=read_only,
                details=None if read_only else {
                    "outcome": "unknown",
                    "automatic_replay": False,
                },
            )
        finally:
            await self._close(gateway)
        if not isinstance(raw, Mapping):
            return _error(
                descriptor,
                status="failed" if read_only else "unknown",
                kind="invalid_response",
                message="ICUHUB returned a non-object result",
            )
        return _finalize_raw_result(descriptor, raw, personal=True)

    async def _invoke_bridge(
        self,
        descriptor: OperationDescriptor,
        arguments: dict[str, Any],
        context: OperationContext,
        tool_name: str,
    ) -> OperationResult:
        if not _operator_user(context):
            return _error(
                descriptor,
                status="denied",
                kind="operator_required",
                message="An interactive operator user is required for configured MCP tools",
            )
        state = descriptor.provider_state
        module_id = state.get("module_id")
        instance_id = state.get("instance_id")
        if not isinstance(module_id, str) or not module_id:
            return _error(
                descriptor,
                status="denied",
                kind="server_binding_required",
                message="The operation has no trusted MCP server binding",
            )
        try:
            configs = await self._server_configs(context)
        except _TRANSPORT_ERRORS as exc:
            return _error(
                descriptor,
                status="failed",
                kind="authorization_unavailable",
                message=f"MCP server reauthorization failed ({type(exc).__name__})",
            )
        config = next(
            (
                item
                for item in configs
                if item.server_id == descriptor.server_id
                and item.module_id == module_id
                and (item.instance.id if item.instance is not None else None) == instance_id
            ),
            None,
        )
        if config is None:
            return _error(
                descriptor,
                status="denied",
                kind="server_not_authorized",
                message="The MCP server is disabled, revoked, or no longer authorized for this team",
            )
        expected_spec = state.get("spec")
        if not isinstance(expected_spec, Mapping):
            return _error(
                descriptor,
                status="conflict",
                kind="schema_drift",
                message="The trusted MCP schema is unavailable; discover the operation again",
            )
        expected_binding = state.get("server_binding")
        if not isinstance(expected_binding, Mapping):
            return _error(
                descriptor,
                status="conflict",
                kind="server_binding_required",
                message="The trusted MCP server binding is unavailable; discover the operation again",
            )
        bridge = self._bridge_factory(config.server_id, module_id=config.module_id)
        attempted = False
        try:
            self._pin_instance(bridge, config.instance)
            current_binding = await self._server_binding(bridge, config)
            if current_binding != dict(expected_binding):
                return _error(
                    descriptor,
                    status="conflict",
                    kind="server_binding_drift",
                    message="The MCP server endpoint or transport changed; request fresh approval",
                )
            specs = _normalized_specs(await bridge.list_tool_specs())
            approved_hash = getattr(config.instance, "approved_hash", None)
            if not isinstance(approved_hash, str) or _approved_catalog_hash(specs) != approved_hash:
                return _error(
                    descriptor,
                    status="conflict",
                    kind="tool_policy_drift",
                    message="The approved MCP tool policy changed; reauthorize the live catalog",
                )
            spec = next((item for item in specs if item["name"] == tool_name), None)
            if spec is None:
                return _error(
                    descriptor,
                    status="denied",
                    kind="not_authorized",
                    message="The tool is absent from the server's live authorized catalog",
                )
            if _spec_fingerprint(spec) != state.get("spec_fingerprint"):
                return _error(
                    descriptor,
                    status="conflict",
                    kind="schema_drift",
                    message="The live MCP schema or annotations changed; request fresh approval",
                )
            try:
                await asyncio.to_thread(
                    validate_with_schema,
                    arguments,
                    spec["inputSchema"],
                )
            except IcuHubSchemaError as exc:
                return _error(
                    descriptor,
                    status="failed",
                    kind="schema_validation",
                    message=str(exc),
                )
            attempted = True
            raw = await bridge.invoke_tool(tool_name, arguments)
        except ToolDescriptionMismatchError:
            return _error(
                descriptor,
                status="conflict",
                kind="schema_drift",
                message="The live MCP schema or annotations changed; request fresh approval",
            )
        except IcuHubSchemaError as exc:
            return _error(
                descriptor,
                status="failed",
                kind="invalid_response",
                message=f"MCP catalog validation failed: {exc}",
            )
        except _TRANSPORT_ERRORS as exc:
            unknown = attempted and not _replay_safe(descriptor)
            return _error(
                descriptor,
                status="unknown" if unknown else "failed",
                kind="upstream_error",
                message=f"MCP request failed ({type(exc).__name__})",
                retryable=not attempted and _replay_safe(descriptor),
                details={
                    "outcome": "unknown",
                    "automatic_replay": False,
                } if unknown else None,
            )
        finally:
            await self._close(bridge)
        if not isinstance(raw, Mapping):
            return _error(
                descriptor,
                status="failed" if _replay_safe(descriptor) else "unknown",
                kind="invalid_response",
                message="MCP server returned a non-object result",
            )
        output_schema = spec.get("outputSchema")
        state_name = _raw_state(raw)
        should_validate = (
            output_schema is not None
            and raw.get("status") != "error"
            and raw.get("is_error") is not True
            and state_name not in _PENDING_STATES
            and state_name not in _TERMINAL_FAILURE_STATES
            and (state_name is not None or _replay_safe(descriptor))
        )
        if should_validate:
            structured = raw.get("_mcp_structured")
            if not isinstance(structured, Mapping):
                return _error(
                    descriptor,
                    status="failed" if _replay_safe(descriptor) else "unknown",
                    kind="invalid_response",
                    message="MCP operation omitted schema-required structured content",
                    details=None if _replay_safe(descriptor) else {
                        "outcome": "unknown",
                        "automatic_replay": False,
                    },
                )
            try:
                await asyncio.to_thread(
                    validate_with_schema,
                    dict(structured),
                    output_schema,
                )
            except IcuHubSchemaError as exc:
                return _error(
                    descriptor,
                    status="failed" if _replay_safe(descriptor) else "unknown",
                    kind="invalid_response",
                    message=f"MCP structured result failed output-schema validation: {exc}",
                    details=None if _replay_safe(descriptor) else {
                        "outcome": "unknown",
                        "automatic_replay": False,
                    },
                )
        return _finalize_raw_result(descriptor, raw, personal=False)

    async def invoke(
        self,
        descriptor: OperationDescriptor,
        arguments: dict[str, Any],
        context: OperationContext,
        idempotency_namespace: str,
    ) -> OperationResult:
        if not _interactive_user(context):
            return _error(
                descriptor,
                status="denied",
                kind="interactive_user_required",
                message="MCP operations require interactive user authentication; API keys are denied",
            )
        if descriptor.origin != "mcp":
            return _error(
                descriptor,
                status="failed",
                kind="invalid_operation",
                message="The operation is not an MCP descriptor",
            )
        if not isinstance(arguments, dict):
            return _error(
                descriptor,
                status="failed",
                kind="schema_validation",
                message="MCP tool arguments must be an object",
            )
        tool_name = _tool_name(descriptor)
        if tool_name is None:
            return _error(
                descriptor,
                status="failed",
                kind="invalid_binding",
                message="The MCP operation binding is invalid",
            )
        if descriptor.server_id == ICUHUB_SERVER_ID:
            return await self._invoke_icuhub(
                descriptor,
                arguments,
                context,
                idempotency_namespace,
                tool_name,
            )
        return await self._invoke_bridge(
            descriptor,
            arguments,
            context,
            tool_name,
        )
