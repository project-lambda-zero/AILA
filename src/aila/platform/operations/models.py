"""Serializable contracts for platform-owned chat operations."""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

__all__ = [
    "HttpOperationBinding",
    "McpOperationBinding",
    "ModuleActionOperationBinding",
    "OperationApproval",
    "OperationBinding",
    "OperationCatalogIssue",
    "OperationConnection",
    "OperationContext",
    "OperationCompleteness",
    "OperationDelivery",
    "OperationDescriptor",
    "OperationError",
    "OperationOrigin",
    "OperationProposal",
    "OperationResult",
    "OperationRisk",
    "OperationSearchResult",
    "OperationStatus",
    "ToolOperationBinding",
    "WizardOperationBinding",
]

OperationOrigin = Literal["module_action", "http", "tool", "mcp"]
OperationRisk = Literal["read", "write", "destructive", "external", "sensitive"]
OperationApproval = Literal["never", "consequential", "always"]
OperationDelivery = Literal["json", "task", "upload", "stream", "download", "ui"]
OperationStatus = Literal[
    "ready",
    "completed",
    "accepted",
    "awaiting_confirmation",
    "requires_ui",
    "pending",
    "queued",
    "running",
    "pending_approval",
    "failed",
    "denied",
    "cancelled",
    "conflict",
    "unknown",
]


class OperationModel(BaseModel):
    """Strict serializable operation contract."""

    model_config = ConfigDict(extra="forbid")


class OperationConnection(OperationModel):
    """Nonsecret live connection metadata supplied by an authorized MCP catalog."""

    kind: str = Field(max_length=128)
    slug: str = Field(max_length=200)
    display_name: str = Field(default="", max_length=240)
    manifest_version: str | None = Field(default=None, max_length=80)
    health_status: str | None = Field(default=None, max_length=80)


class OperationCatalogIssue(OperationModel):
    """A bounded discovery diagnostic; never proof of an empty source catalog."""

    source: str = Field(max_length=240)
    kind: Literal["unavailable", "drift", "denied"]
    message: str = Field(max_length=500)


class OperationCompleteness(OperationModel):
    """Explicit recovery metadata for a bounded or otherwise partial result."""

    complete: bool
    reason: str | None = Field(default=None, max_length=120)
    truncated: bool = False
    sha256: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    artifacts: list[dict[str, Any]] = Field(default_factory=list)
    continuation: dict[str, Any] | None = None


class HttpOperationBinding(OperationModel):
    method: str
    path: str


class ModuleActionOperationBinding(OperationModel):
    action_id: str


class ToolOperationBinding(OperationModel):
    tool_key: str


class McpOperationBinding(OperationModel):
    server_id: str
    tool_name: str


class WizardOperationBinding(OperationModel):
    wizard_id: str


OperationBinding = (
    HttpOperationBinding
    | ModuleActionOperationBinding
    | ToolOperationBinding
    | McpOperationBinding
    | WizardOperationBinding
)


class OperationDescriptor(OperationModel):
    """One discoverable operation with an adapter-owned trusted binding.

    Policy fields not present in the public wire shape remain private. In
    particular, ``provider_state`` can hold live MCP metadata without leaking
    it into prompts, HTTP responses, or durable proposals.
    """

    operation_id: str
    origin: OperationOrigin
    module_id: str | None = None
    server_id: str | None = None
    summary: str
    description: str = ""
    examples: list[str] = Field(default_factory=list)
    capability_tags: list[str] = Field(default_factory=list, max_length=64)
    connection: OperationConnection | None = None
    input_schema: dict[str, Any] = Field(default_factory=dict)
    output_schema: dict[str, Any] | None = None
    risk: OperationRisk = "write"
    delivery: OperationDelivery = "json"
    required_role: str | None = None
    grant_required: bool = False
    fingerprint: str = ""
    presentation: str | None = None
    binding: OperationBinding
    approval: OperationApproval = Field(default="consequential", exclude=True)
    requires_auth: bool = Field(default=True, exclude=True)
    connection_required: bool = Field(default=False, exclude=True)
    idempotency_supported: bool = Field(default=False, exclude=True)
    idempotency_required: bool = Field(default=False, exclude=True)
    provider_state: dict[str, Any] = Field(
        default_factory=dict, exclude=True, repr=False
    )


class OperationProposal(OperationModel):
    """Exact trusted invocation awaiting durable operator confirmation."""

    descriptor: OperationDescriptor
    arguments: dict[str, Any]
    fingerprint: str


class OperationError(OperationModel):
    """Typed, sanitized failure suitable for a chat transcript."""

    kind: str
    message: str
    retryable: bool = False
    details: Any = None


class OperationResult(OperationModel):
    """Truthful operation state; pending proposals never claim execution."""

    status: OperationStatus
    operation_id: str
    data: Any = None
    error: OperationError | None = None
    proposal: OperationProposal | None = None
    completeness: OperationCompleteness | None = None


class OperationSearchResult(OperationModel):
    """A bounded page plus caller-scoped facets and explicit catalog health."""

    items: list[OperationDescriptor]
    total: int = Field(ge=0)
    # Module counts honor query and origin but ignore module_id so the caller
    # does not need a second discovery request to populate the module filter.
    module_counts: dict[str, int] = Field(default_factory=dict)
    origin_counts: dict[str, int] = Field(default_factory=dict)
    next_offset: int | None = Field(default=None, ge=0)
    catalog_complete: bool = True
    catalog_errors: list[OperationCatalogIssue] = Field(default_factory=list)
    search_mode: Literal["lexical", "semantic", "hybrid"] = "lexical"
    semantic_status: Literal[
        "not_requested", "ready", "disabled", "unavailable"
    ] = "not_requested"
    embedding_model: str | None = None
    match_reasons: dict[str, list[str]] = Field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class OperationContext:
    """Request-scoped caller identity and credentials; never serialized."""

    user_id: str
    team_id: str | None
    role: str
    auth_type: str
    asgi_app: Any = None
    auth_headers: Mapping[str, str] = field(default_factory=dict, repr=False)
    session_id: str | None = None
    message_id: str | None = None
    idempotency_key: str | None = None
    icuhub_grant_id: str | None = field(default=None, repr=False)
    is_platform_admin: bool = False
