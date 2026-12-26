"""Trusted identity and occurrence context supplied to automation handlers."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

__all__ = ["AutomationContext"]


@dataclass(frozen=True, slots=True)
class AutomationContext:
    """One fenced schedule occurrence and its authenticated execution identity."""

    schedule_id: str
    occurrence_at: datetime
    schedule_revision: int
    run_id: str
    task_id: str
    creator_user_id: str
    owner_user_id: str | None
    execution_user_id: str | None
    team_id: str | None
    icuhub_grant_id: str | None
