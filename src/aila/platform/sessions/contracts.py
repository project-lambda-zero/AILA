"""Provider-checkpointed contracts for durable interactive chat turns."""
from __future__ import annotations

from typing import Any, Literal, Protocol

from pydantic import BaseModel, ConfigDict, Field, model_validator

__all__ = [
    "ChatAnswer",
    "ChatAttachmentRange",
    "ChatExecutionHooks",
    "ChatProviderCheckpoint",
    "ChatQuestion",
    "ChatQuestionOption",
    "ChatToolEvent",
    "ChatTurnResume",
    "ChatTurnSuspended",
]


class ChatContract(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ChatQuestionOption(ChatContract):
    id: str = Field(min_length=1, max_length=128)
    label: str = Field(min_length=1, max_length=512)
    description: str = Field(default="", max_length=4096)


class ChatQuestion(ChatContract):
    """Informational operator input, independent of operation approvals."""

    prompt: str = Field(min_length=1, max_length=16384)
    options: list[ChatQuestionOption] = Field(default_factory=list, max_length=32)
    freeform: bool = True
    multi_select: bool = False
    dismissible: bool = False

    @model_validator(mode="after")
    def _unique_option_ids(self) -> ChatQuestion:
        ids = [option.id for option in self.options]
        if len(ids) != len(set(ids)):
            raise ValueError("ask_user option IDs must be unique")
        if self.multi_select and not self.options:
            raise ValueError("multi_select requires at least one option")
        if not self.freeform and not self.options and not self.dismissible:
            raise ValueError(
                "ask_user must allow freeform input, options, or dismissal"
            )
        return self


class ChatAnswer(ChatContract):
    selected_option_ids: list[str] = Field(default_factory=list, max_length=32)
    freeform_text: str | None = Field(default=None, max_length=4000)
    decline: bool = False
    cancel: bool = False

    @model_validator(mode="after")
    def _one_answer_shape(self) -> ChatAnswer:
        if self.decline and self.cancel:
            raise ValueError("decline and cancel are mutually exclusive")
        if (self.decline or self.cancel) and (
            self.selected_option_ids or self.freeform_text is not None
        ):
            raise ValueError("decline or cancel cannot also contain a response")
        return self


class ChatAttachmentRange(ChatContract):
    """Optional half-open character range within an attachment chunk."""

    start: int = Field(ge=0)
    end: int = Field(ge=0)

    @model_validator(mode="after")
    def _ordered(self) -> ChatAttachmentRange:
        if self.end < self.start:
            raise ValueError("attachment range end must be >= start")
        return self


class ChatProviderCheckpoint(ChatContract):
    """Exact provider messages plus the number of consumed tool rounds."""

    messages: list[dict[str, Any]]
    tool_steps: int = Field(ge=0)
    pending_tool_call_id: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class ChatTurnResume(ChatContract):
    """Answer the one outstanding native tool call in a saved conversation."""

    checkpoint: ChatProviderCheckpoint
    tool_call_id: str = Field(min_length=1)
    answer: ChatAnswer


class ChatToolEvent(ChatContract):
    """A redacted, bounded observation of one real provider tool call."""

    phase: Literal["started", "completed", "failed"]
    tool_call_id: str
    name: str
    arguments: str
    step: int = Field(ge=1)
    result: str | None = None
    error: str | None = None


class ChatExecutionHooks(Protocol):
    """Session-owned persistence and attachment authorization boundary."""

    async def on_checkpoint(self, checkpoint: ChatProviderCheckpoint) -> None:
        """Persist an exact provider conversation snapshot."""
        ...

    async def on_tool_event(self, event: ChatToolEvent) -> None:
        """Persist tool start, completion, or failure in provider order."""
        ...

    async def ask_user(
        self,
        *,
        question: ChatQuestion,
        tool_call_id: str,
        checkpoint: ChatProviderCheckpoint,
    ) -> None:
        """Validate and durably persist a question before suspension."""
        ...

    async def read_attachment(
        self,
        *,
        attachment_id: str,
        chunk: int | None,
        range: ChatAttachmentRange | None,
    ) -> str:
        """Authorize and read an opaque attachment; never accepts a path."""
        ...


class ChatTurnSuspended(Exception):  # noqa: N818 - control-flow suspension, not an error
    """A durable ask_user question paused the provider conversation."""

    def __init__(
        self,
        *,
        question: ChatQuestion,
        tool_call_id: str,
        checkpoint: ChatProviderCheckpoint,
    ) -> None:
        super().__init__("Chat turn is waiting for operator input")
        self.question = question
        self.tool_call_id = tool_call_id
        self.checkpoint = checkpoint
