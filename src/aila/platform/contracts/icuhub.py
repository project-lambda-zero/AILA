"""Typed wire contracts for the standalone ICUHUB HTTP API.

These models deliberately mirror ICUHUB's public HTTP contract without importing
ICUHUB server or connector implementation into AILA.
"""
from __future__ import annotations

from datetime import datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, SecretStr

__all__ = [
    "ActionState",
    "Approval",
    "ApprovalDecision",
    "AuditEntry",
    "AuditVerification",
    "Connection",
    "ConnectionCreate",
    "ConnectionUpdate",
    "ConnectorDescriptor",
    "EvidenceBundle",
    "Finding",
    "HealthStatus",
    "ImportAccepted",
    "OperationDescriptor",
    "OperationDispatch",
    "PolicyDecision",
    "PolicyRule",
    "PolicyRuleCreate",
    "PolicyRulePatch",
    "RouteCreate",
    "RoutePatch",
    "SecretRotation",
    "SourceArchiveRequest",
    "SourceArchiveResponse",
    "SyncAccepted",
    "SyncRequest",
    "TicketRoute",
    "WebhookEndpoint",
    "WebhookRotation",
]


class _Contract(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ConnectionCreate(_Contract):
    kind: str = Field(min_length=1, max_length=64)
    slug: str = Field(min_length=1, max_length=64)
    display_name: str = Field(min_length=1, max_length=200)
    config: dict[str, Any] = Field(default_factory=dict)
    secrets: dict[str, SecretStr] = Field(default_factory=dict)
    egress_class: str = "vendor_tenant"
    allowed_operations: list[str] | None = None


class ConnectionUpdate(_Contract):
    display_name: str | None = Field(default=None, min_length=1, max_length=200)
    config: dict[str, Any] | None = None
    secrets: dict[str, SecretStr] | None = None
    allowed_operations: list[str] | None = None
    # ``paused`` is present in ICUHUB's current OpenAPI contract. ICUHUB may
    # reject it at runtime; AILA does not disguise that upstream behavior.
    status: Literal["active", "paused", "disabled"] | None = None


class Connection(BaseModel):
    id: str
    kind: str
    slug: str
    display_name: str
    status: str
    allowed_operations: list[str] | None


class SourceArchiveRequest(_Contract):
    repository: str | None = Field(default=None, min_length=1, max_length=1024)
    ref: str | None = Field(default=None, min_length=1, max_length=256)


class SourceArchiveResponse(BaseModel):
    """A bounded archive materialized on disk plus its verified metadata."""

    archive_path: Path
    file_name: str
    content_type: str
    resolved_ref: str = Field(min_length=1, max_length=256)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    repository: str = Field(min_length=1, max_length=2048)
    size_bytes: int = Field(gt=0)


class SecretRotation(_Contract):
    value: SecretStr = Field(min_length=1)


class OperationDispatch(_Contract):
    args: dict[str, Any] = Field(default_factory=dict)


class ConnectorDescriptor(BaseModel):
    kind: str
    capabilities: list[str]
    streams: list[str]
    operations: dict[str, str]
    actions: dict[str, str]
    importers: list[str]
    webhooks: list[str]


class OperationDescriptor(BaseModel):
    name: str
    surface: Literal["operation", "action"]
    classification: str
    decision: str


class ActionState(BaseModel):
    id: str
    connection_id: str
    action: str
    state: str
    classification: str
    decision: str
    args_digest: str
    result: Any = None
    error_class: str | None = None
    correlation_id: str | None = None
    created_at: datetime
    updated_at: datetime


class Finding(BaseModel):
    id: str
    connection_id: str
    stream: str
    status: str
    title: str | None
    severity_id: int
    first_seen: datetime
    last_seen: datetime
    resolved_at: datetime | None


class EvidenceBundle(BaseModel):
    """Signed case-evidence JSON; its envelope is versioned by ICUHUB."""

    model_config = ConfigDict(extra="allow")


class Approval(BaseModel):
    id: str
    action_request_id: str
    approver_group: str | None
    expires_at: datetime
    decision: str | None
    created_at: datetime


class ApprovalDecision(_Contract):
    decision: Literal["approved", "rejected"]
    reason: str | None = Field(default=None, max_length=2000)
    change_ref: str | None = Field(default=None, max_length=500)


class PolicyRuleCreate(_Contract):
    priority: int = Field(ge=0, le=100000)
    name: str = Field(min_length=1, max_length=200)
    match_json: dict[str, Any]
    decision: Literal["allow", "deny", "require_approval", "preview"]
    auto_execute_enabled: bool = False
    approver_group: str | None = Field(default=None, max_length=200)
    approval_ttl_s: int = Field(default=86400, ge=60, le=2592000)


class PolicyRule(PolicyRuleCreate):
    id: str


class PolicyRulePatch(_Contract):
    priority: int | None = None
    name: str | None = None
    match: dict[str, Any] | None = None
    decision: Literal["allow", "deny", "require_approval"] | None = None
    approver_group: str | None = None
    approval_ttl_s: int | None = Field(default=None, ge=60)
    auto_execute_enabled: bool | None = None


class PolicyDecision(BaseModel):
    action_id: str
    state: str


class AuditEntry(BaseModel):
    seq: int
    ts: datetime
    caller_id: str
    connection_id: str | None
    operation: str
    classification: str | None
    decision: str | None
    status: str
    correlation_id: str | None


class AuditVerification(BaseModel):
    ok: bool
    checked: int
    failures: list[dict[str, Any]]


class RouteCreate(_Contract):
    name: str = Field(min_length=1, max_length=200)
    connection_id: str
    action: str = "create_issue"
    enabled: bool = True
    match: dict[str, Any] = Field(default_factory=dict)
    template: dict[str, Any] = Field(default_factory=dict)
    status_policy: dict[str, Any] = Field(default_factory=dict)


class RoutePatch(_Contract):
    enabled: bool | None = None
    match: dict[str, Any] | None = None
    template: dict[str, Any] | None = None
    status_policy: dict[str, Any] | None = None


class TicketRoute(BaseModel):
    id: str
    name: str
    connection_id: str
    action: str
    enabled: bool
    match: dict[str, Any]
    template: dict[str, Any]
    status_policy: dict[str, Any]


class SyncRequest(_Contract):
    stream: str
    mode: Literal["incremental", "full", "targeted"] = "incremental"
    target_id: str | None = None


class SyncAccepted(BaseModel):
    job_id: str
    state: str


class ImportAccepted(BaseModel):
    import_id: str
    state: str
    digest: str


class WebhookEndpoint(BaseModel):
    endpoint_id: str
    secret: SecretStr
    url: str


class WebhookRotation(BaseModel):
    endpoint_id: str
    secret: SecretStr


class HealthStatus(BaseModel):
    status: str
