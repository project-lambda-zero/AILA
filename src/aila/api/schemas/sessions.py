"""Pydantic schemas for conversation sessions and generic operation actions."""
from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import ConfigDict, Field, SecretStr, field_validator

from aila.api.schemas.common import APIModel, PaginatedResponse
from aila.platform.operations.models import (
    OperationDelivery,
    OperationError,
    OperationResult,
    OperationRisk,
)

__all__ = [
    "OperationConfirmationRequest",
    "OperationInvocationRequest",
    "OperationInvocationResponse",
    "SessionCreateRequest",
    "SessionExportResponse",
    "SessionMessageRequest",
    "SessionResponse",
    "SessionUpdateRequest",
    "SessionMessageResponse",
    "SessionMessagesResponse",
    "SessionOperationAction",
    "SessionSummary",
    "SessionListResponse",
]


class SessionCreateRequest(APIModel):
    """Request body for POST /sessions (D-10, TASK-02)."""

    title: str = Field(default="Untitled", description="Human-readable session title")


class SessionMessageRequest(APIModel):
    """Request body for POST /sessions/{id}/messages (D-11, TASK-03)."""

    content: str = Field(..., min_length=1, description="Message text from the user")


class SessionUpdateRequest(APIModel):
    """Rename or move a caller-owned session between active and archived lists."""

    title: str | None = Field(default=None, min_length=1, max_length=200)
    archived: bool | None = None

    @field_validator("title")
    @classmethod
    def strip_title(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        if not stripped:
            raise ValueError("title must not be blank")
        return stripped


class SessionResponse(APIModel):
    """Response for a single session (TASK-02)."""

    session_id: str
    user_id: str
    title: str
    created_at: datetime
    archived_at: datetime | None = None


class SessionOperationAction(APIModel):
    """One server-created operation proposal and its durable execution state."""

    id: str
    kind: Literal["operation"] = "operation"
    operation_id: str
    label: str
    summary: str
    arguments: dict[str, object]
    risk: OperationRisk
    delivery: OperationDelivery
    fingerprint: str
    idempotency_key: str
    status: Literal[
        "pending",
        "running",
        "ready",
        "requires_ui",
        "completed",
        "accepted",
        "pending_approval",
        "failed",
        "denied",
        "cancelled",
        "conflict",
        "unknown",
        "expired",
    ]
    result: OperationResult | None = None
    error: OperationError | None = None
    created_at: datetime
    updated_at: datetime
    confirmed_at: datetime | None = None
    completed_at: datetime | None = None


class OperationConfirmationRequest(APIModel):
    """Exact secret values for the stored proposal, hidden from validation errors."""

    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    secrets: dict[str, SecretStr] = Field(default_factory=dict)


class OperationInvocationRequest(APIModel):
    """Operator-supplied arguments for a trusted catalog operation."""

    arguments: dict[str, object] = Field(default_factory=dict)


class SessionMessageResponse(APIModel):
    """A durable conversation message with generic operation actions."""

    message_id: str
    role: Literal["user", "assistant"]
    content: str
    run_id: str | None = None
    created_at: datetime
    actions: list[SessionOperationAction] = Field(default_factory=list)


class SessionExportResponse(APIModel):
    """Complete caller-owned transcript in chronological order."""

    session: SessionResponse
    messages: list[SessionMessageResponse]


class OperationInvocationResponse(APIModel):
    """Truthful operation result plus any durable proposal/result message."""

    action: SessionOperationAction | None = None
    result: OperationResult
    message: SessionMessageResponse | None = None


SessionMessagesResponse = PaginatedResponse[SessionMessageResponse]


class SessionSummary(APIModel):
    """Lightweight session summary for /sessions list endpoint (Phase 176c).

    Includes a last-message preview so the chat sidebar can render title +
    timestamp + snippet without a second round-trip per session.
    """

    session_id: str
    user_id: str
    title: str
    created_at: datetime
    archived_at: datetime | None = None
    last_message_at: datetime | None = None
    last_message_preview: str | None = None
    message_count: int = 0


class SessionListResponse(APIModel):
    """Response for GET /sessions -- paginated session summaries for the caller."""

    total: int
    items: list[SessionSummary]
