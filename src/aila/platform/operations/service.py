"""Platform-owned universal operation discovery and invocation service."""
from __future__ import annotations

import asyncio
import hashlib
from collections import Counter
from typing import Any

from fastapi import FastAPI

from aila.platform.mcp.icuhub_safety import (
    IcuHubSecretArgumentError,
    assert_safe_agent_arguments,
)

from .catalog import OperationCatalog, OperationCoverageReport
from .errors import (
    OperationAuthorizationError,
    OperationCatalogDriftError,
    OperationCatalogError,
    OperationCatalogUnavailableError,
    OperationNotFoundError,
    OperationValidationError,
)
from .http_catalog import discover_http_operations
from .http_invocation import invoke_http_operation
from .models import (
    McpOperationBinding,
    OperationContext,
    OperationDescriptor,
    OperationError,
    OperationProposal,
    OperationResult,
    OperationSearchResult,
)
from .policy import (
    contains_secure_inputs,
    materialize_secure_inputs,
    redact_secure_values,
    role_sufficient,
    sanitize_error_text,
    sanitize_operation_data,
    seal_secure_inputs,
    validate_json_schema,
    with_fingerprint,
    without_secure_inputs,
)
from .runtime import (
    discover_module_actions,
    discover_tools,
    invoke_module_action,
    invoke_tool,
)

__all__ = ["OperationService", "build_operation_service"]

_ORIGINS = frozenset({"module_action", "http", "tool", "mcp"})
_NON_JSON_DELIVERIES = frozenset({"upload", "stream", "download", "ui"})


class OperationService:
    """Discover every static operation and authorize each caller-scoped call."""

    def __init__(self, platform: Any, app: FastAPI):
        self.platform = platform
        self.app = app
        self.mcp_provider: Any | None = None
        self._mcp_snapshot: dict[str, OperationDescriptor] | None = None
        self._mcp_snapshot_principal: tuple[
            str, str | None, str, str, str | None
        ] | None = None
        catalog = OperationCatalog()
        discover_http_operations(platform, app, catalog)
        discover_module_actions(platform, catalog)
        discover_tools(platform, catalog)
        catalog.validate()
        self._catalog = catalog
        self._static = {
            descriptor.operation_id: with_fingerprint(descriptor)
            for descriptor in catalog.descriptors
        }
        self.coverage_report: OperationCoverageReport = catalog.report()

    async def search(
        self,
        query: str,
        *,
        context: OperationContext,
        module_id: str | None = None,
        origin: str | None = None,
        limit: int = 20,
    ) -> list[OperationDescriptor]:
        return (
            await self.search_page(
                query,
                context=context,
                module_id=module_id,
                origin=origin,
                limit=limit,
            )
        ).items

    async def search_page(
        self,
        query: str,
        *,
        context: OperationContext,
        module_id: str | None = None,
        origin: str | None = None,
        limit: int = 20,
        offset: int = 0,
    ) -> OperationSearchResult:
        if not 1 <= limit <= 100:
            raise ValueError("Operation search limit must be between 1 and 100")
        if offset < 0:
            raise ValueError("Operation search offset must be non-negative")
        if origin is not None and origin not in _ORIGINS:
            raise ValueError(f"Unknown operation origin: {origin}")
        descriptors = await self._all_operations(
            context, include_mcp=origin is None or origin == "mcp"
        )
        searchable = [
            descriptor
            for descriptor in descriptors
            if self._visible(descriptor, context) and self._matches(descriptor, query)
        ]
        # Module facets ignore only the module selection, so one response keeps
        # every module switch reachable. The selected page and origin facets
        # still honor every active filter.
        origin_matches = [
            descriptor
            for descriptor in searchable
            if origin is None or descriptor.origin == origin
        ]
        module_counts = Counter(
            item.module_id or item.server_id or "platform" for item in origin_matches
        )
        matches = [
            descriptor
            for descriptor in origin_matches
            if module_id is None or descriptor.module_id == module_id
        ]
        matches.sort(key=lambda item: (-self._score(item, query), item.operation_id))
        origin_counts = Counter(item.origin for item in matches)
        return OperationSearchResult(
            items=matches[offset : offset + limit],
            total=len(matches),
            module_counts=dict(sorted(module_counts.items())),
            origin_counts=dict(sorted(origin_counts.items())),
        )

    async def describe(
        self, operation_id: str, *, context: OperationContext
    ) -> OperationDescriptor:
        descriptor = self._static.get(operation_id)
        if descriptor is None and self.mcp_provider is not None:
            dynamic = await self._list_mcp_live(context, strict=True)
            descriptor = dynamic.get(operation_id)
        if descriptor is None:
            raise OperationNotFoundError(operation_id)
        self._authorize(descriptor, context)
        return descriptor

    async def invoke(
        self,
        operation_id: str,
        arguments: dict[str, Any],
        *,
        context: OperationContext,
        confirmed: bool = False,
        expected_fingerprint: str | None = None,
        secrets: dict[str, str] | None = None,
    ) -> OperationResult:
        if operation_id.startswith(("mcp.", "mcp:")) and context.auth_type != "user":
            return OperationResult(
                status="denied",
                operation_id=operation_id,
                error=OperationError(
                    kind="interactive_user_required",
                    message="MCP operations require interactive user authentication.",
                    retryable=False,
                ),
            )
        try:
            descriptor = await self.describe(operation_id, context=context)
        except OperationCatalogDriftError:
            return OperationResult(
                status="conflict",
                operation_id=operation_id,
                error=OperationError(
                    kind="catalog_drift",
                    message=(
                        "The live operation schema or binding changed; "
                        "request a fresh proposal."
                    ),
                    retryable=False,
                ),
            )
        except OperationCatalogUnavailableError as exc:
            return OperationResult(
                status="failed",
                operation_id=operation_id,
                error=OperationError(
                    kind="authorization_unavailable",
                    message=(
                        "The live authorization catalog is unavailable; "
                        "no operation was executed."
                    ),
                    retryable=exc.retryable,
                ),
            )
        except OperationNotFoundError:
            if operation_id.startswith(("mcp.", "mcp:")) and context.icuhub_grant_id:
                return OperationResult(
                    status="denied",
                    operation_id=operation_id,
                    error=OperationError(
                        kind="grant_inactive",
                        message=(
                            "The operation is no longer available for the exact stored "
                            "personal grant; reauthorize or request fresh discovery."
                        ),
                        retryable=False,
                    ),
                )
            return OperationResult(
                status="failed",
                operation_id=operation_id,
                error=OperationError(
                    kind="not_found",
                    message="The operation is unavailable or excluded.",
                    retryable=False,
                ),
            )
        except OperationAuthorizationError:
            return OperationResult(
                status="denied",
                operation_id=operation_id,
                error=OperationError(
                    kind="authorization",
                    message="The caller does not satisfy the operation role requirement.",
                    retryable=False,
                ),
            )
        if expected_fingerprint is not None and expected_fingerprint != descriptor.fingerprint:
            return OperationResult(
                status="conflict",
                operation_id=operation_id,
                error=OperationError(
                    kind="fingerprint_mismatch",
                    message="The operation schema or policy changed; request a fresh proposal.",
                    retryable=False,
                    details={
                        "expected_fingerprint": expected_fingerprint,
                        "current_fingerprint": descriptor.fingerprint,
                    },
                ),
            )
        if descriptor.origin == "mcp" and descriptor.grant_required:
            stored_grant = context.icuhub_grant_id
            descriptor_grant = descriptor.provider_state.get("grant_id")
            if confirmed and not stored_grant:
                return OperationResult(
                    status="denied",
                    operation_id=operation_id,
                    error=OperationError(
                        kind="grant_binding_required",
                        message="Confirmation requires the exact stored personal grant binding.",
                        retryable=False,
                    ),
                )
            if stored_grant is not None and descriptor_grant != stored_grant:
                return OperationResult(
                    status="conflict",
                    operation_id=operation_id,
                    error=OperationError(
                        kind="grant_binding_mismatch",
                        message="The personal grant changed; request a fresh proposal.",
                        retryable=False,
                    ),
                )
        binding = descriptor.binding
        tool_name = (
            binding.tool_name
            if descriptor.origin == "mcp" and isinstance(binding, McpOperationBinding)
            else None
        )
        secure_declared = contains_secure_inputs(descriptor.input_schema)
        if secure_declared and (
            descriptor.origin != "http" or descriptor.delivery in _NON_JSON_DELIVERIES
        ):
            return OperationResult(
                status="failed",
                operation_id=operation_id,
                error=OperationError(
                    kind="secure_inputs_unsupported",
                    message=(
                        "Declared secure inputs are supported only for HTTP JSON operations."
                    ),
                    retryable=False,
                ),
            )
        if secrets and (not confirmed or not secure_declared):
            return OperationResult(
                status="failed",
                operation_id=operation_id,
                error=OperationError(
                    kind="secure_inputs_rejected",
                    message="Confirmation secrets are not valid for this invocation.",
                    retryable=False,
                ),
            )
        safe_arguments = (
            without_secure_inputs(arguments, descriptor.input_schema)
            if descriptor.origin == "http"
            else arguments
        )
        try:
            assert_safe_agent_arguments(safe_arguments, tool_name=tool_name)
        except IcuHubSecretArgumentError:
            return OperationResult(
                status="failed",
                operation_id=operation_id,
                error=OperationError(
                    kind="secret_arguments_rejected",
                    message=(
                        "Credential text is forbidden in operation arguments; "
                        "use an opaque secret reference or governed direct flow."
                    ),
                    retryable=False,
                ),
            )
        canonical_arguments = dict(arguments)
        confirmation_values: list[str] = []
        if secure_declared and confirmed:
            try:
                canonical_arguments = materialize_secure_inputs(
                    arguments, descriptor.input_schema, secrets
                )
                confirmation_values = list((secrets or {}).values())
            except OperationValidationError as exc:
                return OperationResult(
                    status="failed",
                    operation_id=operation_id,
                    error=OperationError(
                        kind="secure_input_confirmation",
                        message="Confirmation secrets do not match the stored proposal.",
                        retryable=False,
                        details={"errors": exc.errors},
                    ),
                )
        try:
            if descriptor.origin == "mcp":
                from aila.platform.mcp.icuhub_gateway import (  # noqa: PLC0415
                    IcuHubSchemaError,
                    validate_with_schema,
                )

                try:
                    await asyncio.to_thread(
                        validate_with_schema, canonical_arguments, descriptor.input_schema
                    )
                except IcuHubSchemaError as exc:
                    raise OperationValidationError([sanitize_error_text(exc)]) from exc
            else:
                validate_json_schema(
                    canonical_arguments,
                    descriptor.input_schema,
                    allow_binary_placeholders=descriptor.delivery == "upload",
                )
            if secure_declared and not confirmed:
                canonical_arguments = seal_secure_inputs(
                    arguments, descriptor.input_schema
                )
        except OperationValidationError as exc:
            return OperationResult(
                status="failed",
                operation_id=operation_id,
                error=OperationError(
                    kind="validation",
                    message="Operation arguments failed schema validation.",
                    retryable=False,
                    details={"errors": exc.errors},
                ),
            )
        if descriptor.idempotency_required and not context.idempotency_key:
            return OperationResult(
                status="failed",
                operation_id=operation_id,
                error=OperationError(
                    kind="idempotency_key_required",
                    message="An Idempotency-Key is required before execution.",
                    retryable=False,
                ),
            )
        requires_confirmation = (
            secure_declared or descriptor.risk != "read" or descriptor.approval != "never"
        )
        if not confirmed and requires_confirmation:
            return self._proposal(descriptor, canonical_arguments, "awaiting_confirmation")
        if descriptor.delivery in _NON_JSON_DELIVERIES:
            if not confirmed:
                return self._proposal(descriptor, canonical_arguments, "requires_ui")
            return OperationResult(
                status="requires_ui",
                operation_id=operation_id,
                data={
                    "descriptor": descriptor.model_dump(mode="json"),
                    "arguments": canonical_arguments,
                },
            )
        if descriptor.origin == "http":
            if context.asgi_app is not self.app:
                return OperationResult(
                    status="failed",
                    operation_id=operation_id,
                    error=OperationError(
                        kind="invalid_operation_context",
                        message="The request ASGI application does not match the catalog binding.",
                        retryable=False,
                    ),
                )
            result = await invoke_http_operation(
                descriptor,
                canonical_arguments,
                context,
                confirmation_values=confirmation_values,
            )
            if secure_declared:
                return self._sanitize_secure_result(
                    result, operation_id, confirmation_values
                )
            return result
        if descriptor.origin == "module_action":
            return await invoke_module_action(
                self.platform, descriptor, canonical_arguments, context
            )
        if descriptor.origin == "tool":
            return await invoke_tool(self.platform, descriptor, canonical_arguments, context)
        if descriptor.origin == "mcp" and self.mcp_provider is not None:
            result = await self.mcp_provider.invoke(
                descriptor,
                canonical_arguments,
                context,
                self._idempotency_namespace(operation_id, context),
            )
            return self._sanitize_provider_result(result, operation_id)
        return OperationResult(
            status="failed",
            operation_id=operation_id,
            error=OperationError(
                kind="invalid_operation",
                message="No authorized adapter is installed for this operation.",
                retryable=False,
            ),
        )

    async def _all_operations(
        self, context: OperationContext, *, include_mcp: bool
    ) -> list[OperationDescriptor]:
        descriptors = list(self._static.values())
        if include_mcp and self.mcp_provider is not None:
            dynamic = await self._list_mcp_search_snapshot(context)
            descriptors.extend(dynamic.values())
        return descriptors

    async def _list_mcp_search_snapshot(
        self, context: OperationContext
    ) -> dict[str, OperationDescriptor]:
        principal = (
            context.user_id,
            context.team_id,
            context.role,
            context.auth_type,
            context.icuhub_grant_id,
        )
        if self._mcp_snapshot is not None and self._mcp_snapshot_principal == principal:
            return self._mcp_snapshot
        try:
            snapshot = await self._list_mcp_live(context, strict=False)
        except (OperationCatalogDriftError, OperationCatalogUnavailableError):
            snapshot = {}
        self._mcp_snapshot = snapshot
        self._mcp_snapshot_principal = principal
        return snapshot

    async def _list_mcp_live(
        self, context: OperationContext, *, strict: bool = False
    ) -> dict[str, OperationDescriptor]:
        if self.mcp_provider is None:
            return {}
        listed = await self.mcp_provider.list_operations(context, strict=strict)
        output: dict[str, OperationDescriptor] = {}
        for raw in listed:
            descriptor = with_fingerprint(raw)
            if descriptor.operation_id in self._static or descriptor.operation_id in output:
                raise OperationCatalogError(
                    f"Duplicate MCP operation ID: {descriptor.operation_id}"
                )
            output[descriptor.operation_id] = descriptor
        return output

    @staticmethod
    def _visible(descriptor: OperationDescriptor, context: OperationContext) -> bool:
        if not role_sufficient(context.role, descriptor.required_role):
            return False
        return not (
            descriptor.grant_required
            and context.icuhub_grant_id is not None
            and descriptor.provider_state.get("grant_id") != context.icuhub_grant_id
        )

    @staticmethod
    def _authorize(descriptor: OperationDescriptor, context: OperationContext) -> None:
        if not role_sufficient(context.role, descriptor.required_role):
            raise OperationAuthorizationError(operation_role_message(descriptor))

    @staticmethod
    def _matches(descriptor: OperationDescriptor, query: str) -> bool:
        tokens = query.casefold().split()
        if not tokens:
            return True
        haystack = " ".join(
            [
                descriptor.operation_id,
                descriptor.module_id or "",
                descriptor.server_id or "",
                descriptor.summary,
                descriptor.description,
                *descriptor.examples,
            ]
        ).casefold()
        return all(token in haystack for token in tokens)

    @staticmethod
    def _score(descriptor: OperationDescriptor, query: str) -> int:
        normalized = query.strip().casefold()
        if not normalized:
            return 0
        operation_id = descriptor.operation_id.casefold()
        summary = descriptor.summary.casefold()
        score = 0
        if operation_id == normalized:
            score += 100
        if normalized in operation_id:
            score += 20
        if summary.startswith(normalized):
            score += 15
        elif normalized in summary:
            score += 10
        score += sum(2 for token in normalized.split() if token in summary)
        return score

    @staticmethod
    def _proposal(
        descriptor: OperationDescriptor,
        arguments: dict[str, Any],
        status: str,
    ) -> OperationResult:
        return OperationResult(
            status=status,  # type: ignore[arg-type]
            operation_id=descriptor.operation_id,
            proposal=OperationProposal(
                descriptor=descriptor,
                arguments=arguments,
                fingerprint=descriptor.fingerprint,
            ),
        )

    @staticmethod
    def _idempotency_namespace(operation_id: str, context: OperationContext) -> str:
        identity = "\0".join(
            [
                context.user_id,
                context.team_id or "",
                context.session_id or "",
                context.message_id or "",
                context.icuhub_grant_id or "",
                operation_id,
            ]
        )
        return hashlib.sha256(identity.encode("utf-8")).hexdigest()

    @staticmethod
    def _sanitize_secure_result(
        result: OperationResult,
        operation_id: str,
        secrets: list[str],
    ) -> OperationResult:
        error = result.error
        if error is not None:
            error = error.model_copy(
                update={
                    "message": redact_secure_values(error.message, secrets),
                    "details": redact_secure_values(error.details, secrets),
                }
            )
        redacted = result.model_copy(
            update={
                "data": redact_secure_values(result.data, secrets),
                "error": error,
            }
        )
        return OperationService._sanitize_provider_result(redacted, operation_id)

    @staticmethod
    def _sanitize_provider_result(
        result: OperationResult, operation_id: str
    ) -> OperationResult:
        error = result.error
        if error is not None:
            error = error.model_copy(
                update={
                    "message": sanitize_error_text(error.message),
                    "details": sanitize_operation_data(error.details),
                }
            )
        return result.model_copy(
            update={
                "operation_id": operation_id,
                "data": sanitize_operation_data(result.data),
                "error": error,
                "proposal": None,
            }
        )


def operation_role_message(descriptor: OperationDescriptor) -> str:
    return f"Operation requires role {descriptor.required_role or 'none'}"


def build_operation_service(platform: Any, app: FastAPI) -> OperationService:
    """Build the core service and install the live personal MCP provider."""

    from .mcp import McpOperationProvider  # noqa: PLC0415 -- avoid transport import cycles

    service = OperationService(platform, app)
    service.mcp_provider = McpOperationProvider(platform)
    return service
