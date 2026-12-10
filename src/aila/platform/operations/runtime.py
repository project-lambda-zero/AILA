"""Module-runtime-action and direct ToolRegistry operation adapters."""
from __future__ import annotations

import asyncio
import inspect
import logging
from typing import Any, cast

from pydantic import BaseModel

from aila.api.constants import (
    AUDIT_ACTION_TOOL_INVOKE,
    AUDIT_STAGE_TOOL,
    ROLE_ADMIN,
)
from aila.platform.contracts.audit import AUDIT_STATUS_COMPLETED
from aila.platform.services.audit import record_audit_event
from aila.storage.database import async_session_scope

from .catalog import OperationCatalog
from .errors import EXPECTED_INVOCATION_ERRORS, ModuleActionExecutionError
from .models import (
    ModuleActionOperationBinding,
    OperationContext,
    OperationDelivery,
    OperationDescriptor,
    OperationError,
    OperationResult,
    OperationRisk,
    ToolOperationBinding,
)
from .policy import (
    resolve_json_schema,
    sanitize_error_text,
    sanitize_operation_data,
    schema_contains_sensitive_data,
)

__all__ = [
    "discover_module_actions",
    "discover_tools",
    "invoke_module_action",
    "invoke_tool",
]

_log = logging.getLogger(__name__)
_EMPTY_OBJECT_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "maxProperties": 0,
}
_GENERIC_OBJECT_SCHEMA = {
    "type": "object",
    "additionalProperties": True,
    "maxProperties": 64,
}


def discover_module_actions(platform: Any, catalog: OperationCatalog) -> None:
    """Project every registered capability profile without module dispatch code."""

    for profile in platform.runtime.module_registry.capability_profiles():
        catalog.module_action_total += 1
        source = f"module_action {profile.action_id}"
        included = getattr(profile, "include_in_chat", True) is True
        exclusion_reason = str(getattr(profile, "chat_exclusion_reason", "") or "").strip()
        if not included:
            if exclusion_reason:
                catalog.exclude(source, "module_action", exclusion_reason, profile.module_id)
            else:
                catalog.unclassified.append(source)
            continue
        if exclusion_reason:
            catalog.unclassified.append(source)
            continue
        input_schema = _module_input_schema(profile)
        if schema_contains_sensitive_data(input_schema):
            catalog.exclude(
                source,
                "module_action",
                "credential_or_secret_input_schema",
                profile.module_id,
            )
            continue
        risk = getattr(profile, "risk", "write")
        if risk not in {"read", "write", "destructive", "external", "sensitive"}:
            catalog.unclassified.append(source)
            continue
        delivery = getattr(profile, "delivery", "json")
        if delivery not in {"json", "task", "upload", "stream", "download", "ui"}:
            catalog.unclassified.append(source)
            continue
        required_role = getattr(profile, "required_role", None) or (
            "reader" if risk == "read" else "operator"
        )
        description = str(profile.description or "")
        catalog.add(
            OperationDescriptor(
                operation_id=f"module:{profile.action_id}",
                origin="module_action",
                module_id=profile.module_id,
                summary=description.splitlines()[0] if description else profile.action_id,
                description=description,
                examples=list(profile.examples),
                input_schema=input_schema,
                risk=cast(OperationRisk, risk),
                delivery=cast(OperationDelivery, delivery),
                required_role=required_role,
                presentation="progress" if delivery == "task" else None,
                binding=ModuleActionOperationBinding(action_id=profile.action_id),
                approval=(
                    "never"
                    if risk == "read"
                    else "always"
                    if risk in {"destructive", "sensitive"}
                    else "consequential"
                ),
            ),
            source,
        )


def _module_input_schema(profile: Any) -> dict[str, Any]:
    properties: dict[str, Any] = {}
    for name in ("payload", "options"):
        model = getattr(profile, f"{name}_model", None)
        if model is None:
            properties[name] = dict(_EMPTY_OBJECT_SCHEMA)
            continue
        schema = model.model_json_schema()
        properties[name] = resolve_json_schema(schema, schema)
    return {
        "type": "object",
        "properties": properties,
        "required": [],
        "additionalProperties": False,
    }


async def invoke_module_action(
    platform: Any,
    descriptor: OperationDescriptor,
    arguments: dict[str, Any],
    context: OperationContext,
) -> OperationResult:
    binding = descriptor.binding
    if not isinstance(binding, ModuleActionOperationBinding):
        return _adapter_failure(descriptor, "invalid_binding", "Invalid module action binding")
    payload = arguments.get("payload", {})
    options = arguments.get("options", {})
    try:
        response = await platform.execute_action(
            binding.action_id,
            payload,
            options,
            operation_context=context,
        )
    except ModuleActionExecutionError as exc:
        cause_name = (
            type(exc.__cause__).__name__
            if exc.__cause__ is not None
            else type(exc).__name__
        )
        _log.warning(
            "Module action %s reached %s: %s",
            binding.action_id,
            exc.status,
            cause_name,
            exc_info=True,
        )
        return OperationResult(
            status=exc.status,
            operation_id=descriptor.operation_id,
            error=OperationError(
                kind="module_action_error",
                message="Module action execution failed."
                if exc.status == "failed"
                else "Module action outcome is unknown after dispatch.",
                retryable=False,
            ),
        )
    except EXPECTED_INVOCATION_ERRORS as exc:
        _log.warning(
            "Module action %s raised %s before a reliable dispatch outcome",
            binding.action_id,
            type(exc).__name__,
            exc_info=True,
        )
        return _adapter_failure(
            descriptor,
            "module_action_error",
            f"Module action raised {type(exc).__name__}.",
        )
    return OperationResult(
        status="accepted" if descriptor.delivery == "task" else "completed",
        operation_id=descriptor.operation_id,
        data=sanitize_operation_data(_runtime_response_data(response)),
    )


def _runtime_response_data(response: Any) -> Any:
    if isinstance(response, BaseModel):
        data = response.model_dump(mode="json")
        if isinstance(data, dict):
            data.pop("state_history", None)
        return data
    if isinstance(response, dict):
        return {key: value for key, value in response.items() if key != "state_history"}
    return response


def discover_tools(platform: Any, catalog: OperationCatalog) -> None:
    """Include every registry key, including tools absent from capability profiles."""

    registry = platform.runtime.tool_registry
    for key in registry.keys:
        catalog.tool_total += 1
        source = f"tool {key}"
        try:
            tool = registry.require(key)
        except (KeyError, TypeError, RuntimeError):
            catalog.unclassified.append(source)
            continue
        input_schema = _tool_input_schema(tool)
        sensitive_identity = key == "registry.systems" or any(
            marker in key.casefold() for marker in ("secret", "credential", "browser_token")
        )
        if sensitive_identity or schema_contains_sensitive_data(input_schema):
            catalog.exclude(
                source,
                "tool",
                "credential_or_secret_management_payload",
                _tool_module_id(key),
            )
            continue
        operator_invocable = getattr(tool, "operator_invocable", False) is True
        read_only = getattr(tool, "read_only", False) is True
        declared_risk = getattr(tool, "operation_risk", None)
        risk = (
            declared_risk
            if declared_risk in {"write", "destructive", "external", "sensitive"}
            else "read"
            if read_only
            else "write"
        )
        catalog.add(
            OperationDescriptor(
                operation_id=f"tool:{key}",
                origin="tool",
                module_id=_tool_module_id(key),
                summary=str(getattr(tool, "name", "") or key),
                description=str(getattr(tool, "description", "") or ""),
                input_schema=input_schema,
                output_schema=None,
                risk=risk,
                delivery="json",
                required_role="operator" if operator_invocable else "admin",
                presentation="structured",
                binding=ToolOperationBinding(tool_key=key),
                approval=(
                    "never"
                    if risk == "read"
                    else "always"
                    if risk in {"destructive", "sensitive"}
                    else "consequential"
                ),
            ),
            source,
        )


def _tool_input_schema(tool: Any) -> dict[str, Any]:
    raw = getattr(tool, "inputs", None)
    if not isinstance(raw, dict) or not raw:
        return dict(_GENERIC_OBJECT_SCHEMA)
    if raw.get("type") == "object" and isinstance(raw.get("properties"), dict):
        return resolve_json_schema(raw, raw)
    properties: dict[str, Any] = {}
    required: list[str] = []
    for name, declaration in raw.items():
        if not isinstance(declaration, dict):
            properties[name] = {}
            continue
        schema = resolve_json_schema(declaration, declaration)
        if not isinstance(schema, dict):
            schema = {}
        is_required = schema.pop("required", False) is True
        properties[name] = schema
        if is_required:
            required.append(name)
    return {
        "type": "object",
        "properties": properties,
        "required": required,
        "additionalProperties": False,
        "maxProperties": 64,
    }


def _tool_module_id(key: str) -> str:
    return key.split(".", maxsplit=1)[0] if "." in key else "platform"


async def invoke_tool(
    platform: Any,
    descriptor: OperationDescriptor,
    arguments: dict[str, Any],
    context: OperationContext,
) -> OperationResult:
    binding = descriptor.binding
    if not isinstance(binding, ToolOperationBinding):
        return _adapter_failure(descriptor, "invalid_binding", "Invalid direct tool binding")
    try:
        tool = platform.runtime.tool_registry.require(binding.tool_key)
    except (KeyError, TypeError, RuntimeError):
        return _adapter_failure(descriptor, "tool_not_found", "The tool is no longer registered")
    operator_invocable = getattr(tool, "operator_invocable", False) is True
    is_platform_admin = context.role == ROLE_ADMIN and context.team_id is None
    if not operator_invocable and not is_platform_admin:
        return OperationResult(
            status="denied",
            operation_id=descriptor.operation_id,
            error=OperationError(
                kind="authorization",
                message="This tool is restricted to platform administrators.",
                retryable=False,
            ),
        )
    error: str | None = None
    try:
        result = await asyncio.to_thread(tool.forward, **arguments)
        if inspect.isawaitable(result):
            result = await result
    except EXPECTED_INVOCATION_ERRORS as exc:
        _log.warning(
            "Tool %s raised %s", binding.tool_key, type(exc).__name__, exc_info=True
        )
        result = None
        error = sanitize_error_text(type(exc).__name__)
    outcome = (
        AUDIT_STATUS_COMPLETED
        if error is None
        else "failed"
        if descriptor.risk == "read"
        else "unknown"
    )
    async with async_session_scope() as session:
        record_audit_event(
            session,
            run_id=binding.tool_key,
            stage=AUDIT_STAGE_TOOL,
            action=AUDIT_ACTION_TOOL_INVOKE,
            status=outcome,
            target=binding.tool_key,
            user_id=context.user_id,
            team_id=context.team_id,
            details={"error": error} if error else {},
        )
        await session.commit()
    if error is not None:
        return _adapter_failure(
            descriptor,
            "tool_error",
            f"Tool execution raised {error}.",
            post_dispatch=True,
        )
    return OperationResult(
        status="completed",
        operation_id=descriptor.operation_id,
        data=sanitize_operation_data(result),
    )


def _adapter_failure(
    descriptor: OperationDescriptor,
    kind: str,
    message: str,
    *,
    post_dispatch: bool = False,
) -> OperationResult:
    status = "unknown" if post_dispatch and descriptor.risk != "read" else "failed"
    return OperationResult(
        status=status,  # type: ignore[arg-type]
        operation_id=descriptor.operation_id,
        error=OperationError(kind=kind, message=message, retryable=False),
    )
