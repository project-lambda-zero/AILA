"""Registry and validation contracts for schedulable automation actions."""
from __future__ import annotations

__all__ = [
    "AutomationAction",
    "AutomationRegistry",
    "AutomationScheduleValidationError",
    "AssessmentExporter",
    "GovernanceExporter",
    "ScheduleValidator",
]

import inspect
import logging
import threading
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Protocol

_log = logging.getLogger(__name__)


class AutomationScheduleValidationError(ValueError):
    """Permanent, operator-correctable schedule validation failure.

    ``reason`` is a stable, nonsecret outcome/disable code. Module validators
    may use ``source_review_required`` for material source drift.
    """

    def __init__(self, message: str, *, reason: str = "module_validation_failed") -> None:
        super().__init__(message)
        self.reason = reason


class ScheduleValidator(Protocol):
    def __call__(
        self,
        *,
        session: Any,
        target_name: str,
        action_kwargs: dict[str, Any],
        team_id: str | None,
        owner_user_id: str | None,
        execution_user_id: str | None,
        icuhub_grant_id: str | None,
        schedule: Any | None,
        enabling: bool,
    ) -> Awaitable[None]: ...


class AssessmentExporter(Protocol):
    def __call__(
        self,
        *,
        session: Any,
        team_id: str,
        assessment_ids: list[str],
    ) -> Awaitable[list[dict[str, Any]]]: ...


class GovernanceExporter(Protocol):
    def __call__(
        self,
        *,
        session: Any,
        team_id: str,
    ) -> Awaitable[dict[str, list[dict[str, Any]]]]: ...


@dataclass(frozen=True)
class AutomationAction:
    """Immutable descriptor of a single automatable action.

    ``target_kind`` selects the platform target validator. Module actions use a
    module-owned kind plus ``validate_schedule``; the default retains managed
    system validation for existing maintenance schedules.
    """

    action_id: str
    handler_fn: Callable[..., object]
    description: str
    module_id: str
    param_schema: dict | None = None
    requires_icuhub_grant: bool = False
    target_kind: str = "managed_system"
    validate_schedule: ScheduleValidator | None = None
    export_assessments: AssessmentExporter | None = None
    export_governance: GovernanceExporter | None = None


class AutomationRegistry:
    """Thread-safe registry of immutable automation action descriptors."""

    def __init__(self) -> None:
        self._actions: dict[str, AutomationAction] = {}
        self._lock = threading.Lock()

    def register(self, action: AutomationAction) -> None:
        """Register one complete descriptor, rejecting every duplicate id."""
        if not action.action_id or not action.target_kind:
            raise ValueError("Automation actions require action_id and target_kind")
        if action.target_kind != "managed_system" and action.validate_schedule is None:
            raise ValueError(
                f"Module target kind {action.target_kind!r} requires validate_schedule"
            )
        if action.validate_schedule is not None and not inspect.iscoroutinefunction(
            action.validate_schedule
        ):
            raise TypeError("validate_schedule must be an async callable")
        if action.export_assessments is not None and not inspect.iscoroutinefunction(
            action.export_assessments
        ):
            raise TypeError("export_assessments must be an async callable")
        if action.export_governance is not None and not inspect.iscoroutinefunction(
            action.export_governance
        ):
            raise TypeError("export_governance must be an async callable")
        with self._lock:
            if action.action_id in self._actions:
                raise ValueError(f"Duplicate automation action: {action.action_id!r}")
            self._actions[action.action_id] = action
        _log.info(
            "Registered automation action: %s (module=%s, target_kind=%s)",
            action.action_id,
            action.module_id,
            action.target_kind,
        )

    def register_action(
        self,
        action_id: str,
        handler_fn: Callable[..., object],
        description: str,
        module_id: str,
        param_schema: dict | None = None,
        requires_icuhub_grant: bool = False,
        target_kind: str = "managed_system",
        validate_schedule: ScheduleValidator | None = None,
        export_assessments: AssessmentExporter | None = None,
        export_governance: GovernanceExporter | None = None,
    ) -> None:
        """Register an action using the original keyword-oriented surface."""
        self.register(
            AutomationAction(
                action_id=action_id,
                handler_fn=handler_fn,
                description=description,
                module_id=module_id,
                param_schema=param_schema,
                requires_icuhub_grant=requires_icuhub_grant,
                target_kind=target_kind,
                validate_schedule=validate_schedule,
                export_assessments=export_assessments,
                export_governance=export_governance,
            )
        )

    def get_action(self, action_id: str) -> AutomationAction | None:
        with self._lock:
            return self._actions.get(action_id)

    def require_action(self, action_id: str) -> AutomationAction:
        with self._lock:
            action = self._actions.get(action_id)
        if action is None:
            raise KeyError(f"Unknown automation action: {action_id!r}")
        return action

    def list_actions(self) -> list[AutomationAction]:
        with self._lock:
            actions = list(self._actions.values())
        actions.sort(key=lambda action: action.action_id)
        return actions
