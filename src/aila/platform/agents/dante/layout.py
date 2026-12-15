"""Validated, transient frontend layout contracts for Dante responses.

Layout context is request-scoped UI state supplied by the caller. Layout actions
are model-authored directives only; they never authorize operations and are not
persisted with the durable transcript.
"""
from __future__ import annotations

import contextvars
import logging
from collections.abc import Generator
from contextlib import contextmanager
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

__all__ = [
    "DANTE_LAYOUT_CONTEXT",
    "LayoutAction",
    "LayoutContext",
    "LayoutPane",
    "LayoutPaneContext",
    "layout_context_scope",
    "validate_layout_actions",
]

_log = logging.getLogger(__name__)

_MAX_LAYOUT_ACTIONS = 16
_MAX_LAYOUT_PANES = 64
_REGISTRY_KEY_PATTERN = (
    r"^[A-Za-z0-9][A-Za-z0-9_-]*"
    r"(?::[A-Za-z0-9][A-Za-z0-9_-]*){0,3}$"
)

_LayoutId = Annotated[str, Field(min_length=1, max_length=128)]
_ModuleId = Annotated[str, Field(min_length=1, max_length=64)]
_Title = Annotated[str, Field(min_length=1, max_length=200)]
_RegistryKey = Annotated[
    str,
    Field(min_length=1, max_length=160, pattern=_REGISTRY_KEY_PATTERN),
]
_Section = Annotated[str, Field(min_length=1, max_length=128)]


class _LayoutContract(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class LayoutPaneContext(_LayoutContract):
    """One existing pane visible to the model as read-only UI context."""

    id: _LayoutId
    kind: Literal["orchestrator", "specialist", "page"]
    title: _Title
    module_id: _ModuleId
    registry_key: _RegistryKey | None = None
    section: _Section | None = None
    investigation_id: _LayoutId | None = None
    branch_id: _LayoutId | None = None
    pinned: bool


class LayoutContext(_LayoutContract):
    """Current workstream geometry supplied with one session message."""

    workstream_id: _LayoutId
    module_id: _ModuleId
    active_pane_id: _LayoutId
    panes: list[LayoutPaneContext] = Field(max_length=_MAX_LAYOUT_PANES)


class LayoutPane(_LayoutContract):
    """Content for a new agent-requested pane; identifiers stay server/UI-owned."""

    kind: Literal["specialist", "page"]
    title: _Title
    module_id: _ModuleId
    registry_key: _RegistryKey | None = None
    section: _Section | None = None
    investigation_id: _LayoutId | None = None
    branch_id: _LayoutId | None = None


class LayoutAction(_LayoutContract):
    """One bounded pane directive returned through the structured LLM path."""

    id: _LayoutId
    action: Literal["open", "split", "focus", "close", "arrange"]
    pane_id: _LayoutId | None = None
    pane_ids: list[_LayoutId] | None = Field(default=None, max_length=_MAX_LAYOUT_PANES)
    pane: LayoutPane | None = None
    focus: bool | None = None

    @model_validator(mode="after")
    def _validate_action_requirements(self) -> LayoutAction:
        if self.action in {"open", "split"} and self.pane is None:
            raise ValueError(f"{self.action} requires pane")
        if self.action in {"focus", "close"} and self.pane_id is None:
            raise ValueError(f"{self.action} requires pane_id")
        if self.action == "arrange":
            if not self.pane_ids:
                raise ValueError("arrange requires nonempty pane_ids")
            if len(set(self.pane_ids)) != len(self.pane_ids):
                raise ValueError("arrange requires unique pane_ids")
        elif self.pane_ids is not None:
            raise ValueError("pane_ids is only valid for arrange")
        return self


DANTE_LAYOUT_CONTEXT: contextvars.ContextVar[LayoutContext | None] = (
    contextvars.ContextVar("aila_dante_layout_context", default=None)
)


@contextmanager
def layout_context_scope(context: LayoutContext | None) -> Generator[None, None, None]:
    """Bind one request's layout without leaking it across tasks or requests."""
    token = DANTE_LAYOUT_CONTEXT.set(context)
    try:
        yield
    finally:
        DANTE_LAYOUT_CONTEXT.reset(token)


def validate_layout_actions(raw: object) -> list[LayoutAction]:
    """Drop invalid model directives without changing reply/operation behavior."""
    if raw is None:
        return []
    if not isinstance(raw, list) or len(raw) > _MAX_LAYOUT_ACTIONS:
        _log.warning("dante: rejected invalid layout_actions container")
        return []

    validated: list[LayoutAction] = []
    for index, entry in enumerate(raw):
        try:
            validated.append(LayoutAction.model_validate(entry))
        except ValidationError:
            _log.warning("dante: rejected invalid layout directive at index %d", index)
    return validated
