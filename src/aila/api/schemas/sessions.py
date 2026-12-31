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
    "SessionAttachmentChunkPageResponse",
    "SessionAttachmentChunkResponse",
    "SessionAttachmentExport",
    "SessionAttachmentMetadata",
    "SessionAttachmentRemoveResponse",
    "SessionEventResponse",
    "SessionQuestionAnswerRequest",
    "SessionQuestionDeclineRequest",
    "SessionQuestionState",
    "SessionQuestionSettlementResponse",
    "SessionTurnEventsResponse",
    "SessionTurnCancelRequest",
    "SessionTurnEditRequest",
    "SessionTurnAlternative",
    "SessionTurnAlternativesResponse",
    "SessionBranchSelectionResponse",
    "SessionTurnState",
    "SessionTurnStatusResponse",
    "SessionTurnSubmissionResponse",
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

    @field_validator("title")
    @classmethod
    def _reject_nul(cls, value: str) -> str:
        if "\x00" in value:
            raise ValueError("title must not contain NUL characters")
        return value


class SessionAttachmentMetadata(APIModel):
    """Public, non-storage metadata for one staged conversation document."""

    attachment_id: str
    filename: str
    media_type: str
    size_bytes: int = Field(ge=0)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    status: Literal["parsing", "ready", "failed", "deleting"]
    chunk_count: int = Field(default=0, ge=0)
    character_count: int = Field(default=0, ge=0)
    error: str | None = None
    session_id: str | None = None
    message_id: str | None = None
    created_at: datetime | None = None
    expires_at: datetime | None = None


class SessionAttachmentChunkResponse(APIModel):
    sequence: int = Field(ge=1)
    content: str
    source_locator: dict[str, object]


class SessionAttachmentChunkPageResponse(APIModel):
    attachment_id: str
    chunks: list[SessionAttachmentChunkResponse]
    next_sequence: int = Field(ge=0)
    has_more: bool


class SessionAttachmentExport(APIModel):
    attachment: SessionAttachmentMetadata
    chunks: list[SessionAttachmentChunkResponse] = Field(default_factory=list)
    content_base64: str


class SessionAttachmentRemoveResponse(APIModel):
    attachment_id: str
    removed: bool


class SessionMessageRequest(APIModel):
    """Request body for POST /sessions/{id}/messages (D-11, TASK-03)."""

    content: str = Field(..., min_length=1, description="Message text from the user")
    attachment_ids: list[str] = Field(default_factory=list, max_length=16)

    @field_validator("attachment_ids")
    @classmethod
    def validate_attachment_ids(cls, values: list[str]) -> list[str]:
        if any(not value or len(value) > 64 or value.strip() != value for value in values):
            raise ValueError("attachment ids must be non-empty, trimmed, and at most 64 characters")
        if len(set(values)) != len(values):
            raise ValueError("attachment ids must be unique")
        return values


class SessionTurnEditRequest(APIModel):
    """Create a durable edited-prompt alternative without mutating its source."""

    content: str = Field(..., min_length=1, max_length=100_000)
    attachment_ids: list[str] | None = Field(
        default=None,
        max_length=16,
        description="Null inherits source attachments; an empty list intentionally removes them.",
    )

    @field_validator("attachment_ids")
    @classmethod
    def validate_attachment_ids(cls, values: list[str] | None) -> list[str] | None:
        if values is None:
            return None
        return SessionMessageRequest.validate_attachment_ids(values)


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
    active_turn_id: str | None = None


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
    turn_id: str | None = None
    role: Literal["user", "assistant"]
    content: str
    parts: list[dict[str, object]] = Field(default_factory=list)
    attachments: list[SessionAttachmentMetadata] = Field(default_factory=list)
    run_id: str | None = None
    created_at: datetime
    actions: list[SessionOperationAction] = Field(default_factory=list)


class SessionTurnState(APIModel):
    """Public execution snapshot; provider checkpoints remain server-private."""

    turn_id: str
    session_id: str
    idempotency_key: str
    user_message_id: str
    assistant_message_id: str | None = None
    parent_turn_id: str | None = None
    branch_kind: Literal["submit", "edit", "regenerate"] = "submit"
    task_id: str | None = None
    status: Literal[
        "queued",
        "running",
        "waiting_for_user",
        "cancelling",
        "completed",
        "failed",
        "cancelled",
    ]
    attempt: int = Field(ge=0)
    error: str | None = None
    created_at: datetime
    updated_at: datetime
    started_at: datetime | None = None
    completed_at: datetime | None = None


class SessionTurnCancelRequest(APIModel):
    expected_attempt: int | None = Field(default=None, ge=1)


class SessionTurnSubmissionResponse(APIModel):
    turn: SessionTurnState
    message: SessionMessageResponse
    cursor: int = Field(ge=0)
    created: bool
    active_turn_id: str | None = None


class SessionTurnAlternative(APIModel):
    turn: SessionTurnState
    user_message: SessionMessageResponse
    assistant_message: SessionMessageResponse | None = None
    alternative_index: int = Field(ge=1)
    alternative_count: int = Field(ge=1)
    selected: bool


class SessionTurnAlternativesResponse(APIModel):
    session_id: str
    source_turn_id: str
    parent_turn_id: str | None = None
    active_turn_id: str | None = None
    selected_turn_id: str | None = None
    items: list[SessionTurnAlternative] = Field(default_factory=list)


class SessionBranchSelectionResponse(APIModel):
    session_id: str
    active_turn_id: str
    cursor: int = Field(ge=0)
    changed: bool


class SessionTurnStatusResponse(APIModel):
    turn: SessionTurnState
    pending_question: SessionQuestionState | None = None
    cursor: int = Field(ge=0)


class SessionQuestionState(APIModel):
    question_id: str
    turn_id: str
    provider_tool_call_id: str
    prompt: str
    options: list[dict[str, object]]
    allow_freeform: bool
    multi_select: bool = False
    dismissible: bool
    status: Literal["pending", "answered", "declined", "cancelled"]
    response: dict[str, object] | None = None
    created_at: datetime
    updated_at: datetime
    settled_at: datetime | None = None


class SessionQuestionAnswerRequest(APIModel):
    selected_option_ids: list[str] = Field(default_factory=list, max_length=32)
    freeform_text: str | None = Field(default=None, max_length=4000)
    decline: bool = False
    cancel: bool = False

    @field_validator("selected_option_ids")
    @classmethod
    def validate_selected_option_ids(cls, values: list[str]) -> list[str]:
        if any(not value or len(value) > 128 for value in values):
            raise ValueError("selected option IDs must be non-empty and bounded to 128 characters")
        if len(set(values)) != len(values):
            raise ValueError("selected option IDs must be unique")
        return values


class SessionQuestionDeclineRequest(APIModel):
    """Explicit decline body for a dismissible question."""

    declined: Literal[True] = True


class SessionQuestionSettlementResponse(APIModel):
    question: SessionQuestionState
    turn: SessionTurnState


class SessionEventResponse(APIModel):
    event_id: str
    sequence: int = Field(ge=1)
    event_type: str
    payload: dict[str, object]
    created_at: datetime


class SessionTurnEventsResponse(APIModel):
    session_id: str
    events: list[SessionEventResponse]
    next_sequence: int = Field(ge=0)
    has_more: bool


class SessionExportResponse(APIModel):
    """Complete caller-owned transcript in chronological order."""

    session: SessionResponse
    messages: list[SessionMessageResponse]
    turns: list[SessionTurnState] = Field(default_factory=list)
    questions: list[SessionQuestionState] = Field(default_factory=list)
    attachments: list[SessionAttachmentExport] = Field(default_factory=list)
    events: list[SessionEventResponse] = Field(default_factory=list)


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
    active_turn_id: str | None = None
    active_turn_status: Literal[
        "queued", "running", "waiting_for_user", "cancelling", "completed", "failed", "cancelled"
    ] | None = None
    latest_turn_id: str | None = None
    latest_turn_status: Literal[
        "queued", "running", "waiting_for_user", "cancelling", "completed", "failed", "cancelled"
    ] | None = None


class SessionListResponse(APIModel):
    """Response for GET /sessions -- paginated session summaries for the caller."""

    total: int
    items: list[SessionSummary]
