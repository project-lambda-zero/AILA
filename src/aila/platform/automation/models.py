"""Platform-owned automation schedule + run-history models."""
from __future__ import annotations

from datetime import datetime
from uuid import uuid4

from sqlalchemy import Column, DateTime, Text, UniqueConstraint
from sqlmodel import Field, SQLModel

from aila.platform.contracts import utc_now
from aila.storage.mixins import TeamScopedMixin

__all__ = [
    "AutomationRunRecord",
    "AutomationScheduleRecord",
    "ICUHUB_GRANT_INACTIVE_DISABLE_REASON",
    "ICUHUB_GRANT_NOT_FOUND_DISABLE_REASON",
    "ICUHUB_GRANT_REQUIRED_DISABLE_REASON",
    "ICUHUB_PRINCIPAL_DISABLE_REASON",
]

ICUHUB_GRANT_REQUIRED_DISABLE_REASON = "icuhub_grant_required"
ICUHUB_GRANT_NOT_FOUND_DISABLE_REASON = "icuhub_grant_not_found"
ICUHUB_GRANT_INACTIVE_DISABLE_REASON = "icuhub_grant_inactive"
ICUHUB_PRINCIPAL_DISABLE_REASON = "icuhub_principal_invalid"


class AutomationScheduleRecord(TeamScopedMixin, SQLModel, table=True):
    """Generic platform-owned automation schedule.

    Replaces module-owned ScheduledScanRecord. Any module can register
    automatable actions; schedules reference actions by action_id.

    Written by: CRUD API (POST /automation/schedules).
    Consumed by: AutomationRunner.tick() to evaluate due schedules.

    Timezone (#46-2): ``cron_expression`` is interpreted against
    ``cron_timezone`` (IANA name, default 'UTC') so a schedule like
    ``0 9 * * *`` fires at 9 AM in that zone rather than 9 AM UTC.
    A null or unrecognized zone name falls back to UTC in the runner.

    Disable-on-parse-error (#46-4b): when the runner cannot parse the
    cron expression or the timezone, it flips ``enabled`` to False and
    records the cause in ``disable_reason`` instead of raising every
    tick. Operators clear both fields to re-enable the schedule.
    """

    __tablename__ = "automation_schedule_records"

    id: str = Field(default_factory=lambda: str(uuid4()), primary_key=True)
    action_id: str = Field(index=True)
    target_name: str = Field(index=True)
    cron_expression: str
    cron_timezone: str | None = Field(default="UTC", nullable=True)
    action_kwargs_json: str = Field(default="{}", sa_column=Column(Text))
    enabled: bool = Field(default=True, index=True)
    disable_reason: str | None = Field(default=None, sa_column=Column(Text, nullable=True))
    created_by: str = Field(index=True)
    owner_user_id: str | None = Field(default=None, nullable=True, index=True)
    execution_user_id: str | None = Field(default=None, nullable=True, index=True)
    modified_by: str | None = Field(default=None, nullable=True)
    revision: int = Field(default=1, nullable=False)
    deleted_by: str | None = Field(default=None, nullable=True)
    deleted_at: datetime | None = Field(
        default=None, nullable=True, sa_type=DateTime(timezone=True)
    )
    deleted_reason: str | None = Field(
        default=None, sa_column=Column(Text, nullable=True)
    )
    # Opaque, creator-owned ICUHUB grant selected explicitly for this schedule.
    # No token, subject credential, connection secret, or vendor config is stored.
    icuhub_grant_id: str | None = Field(default=None, sa_column=Column(Text, nullable=True, index=True))
    created_at: datetime = Field(default_factory=utc_now, sa_type=DateTime(timezone=True))
    updated_at: datetime = Field(default_factory=utc_now, sa_type=DateTime(timezone=True))
    last_run_at: datetime | None = Field(default=None, nullable=True, sa_type=DateTime(timezone=True))
    cron_cursor_at: datetime | None = Field(
        default=None, nullable=True, sa_type=DateTime(timezone=True)
    )
    last_run_result: str | None = Field(default=None, nullable=True)


class AutomationRunRecord(SQLModel, table=True):
    """Durable, team-scoped state for one exact schedule occurrence.

    ``UNIQUE(schedule_id, occurrence_at)`` is the cross-process claim backstop.
    ``task_id`` is the deterministic TaskRecord/ARQ identity known before queue
    submission. ``schedule_revision`` fences worker admission and all schedule
    latest-field mutations; a terminal transition only edits this occurrence.
    ``lease_expires_at`` schedules bounded orphan reconciliation, never blind
    replay. ``linked_assessment_id`` is dispatch lineage, not an assessment
    terminal result. ``coalesced`` rows audit occurrences suppressed by the
    latest-occurrence-only downtime policy.
    """

    __tablename__ = "automation_run_records"
    __table_args__ = (
        UniqueConstraint(
            "schedule_id",
            "occurrence_at",
            name="uq_automation_run_schedule_occurrence",
        ),
    )

    id: str = Field(default_factory=lambda: str(uuid4()), primary_key=True)
    schedule_id: str = Field(index=True)
    team_id: str | None = Field(default=None, nullable=True, index=True)
    schedule_revision: int = Field(default=1, nullable=False)
    occurrence_at: datetime = Field(sa_type=DateTime(timezone=True))
    started_at: datetime = Field(sa_type=DateTime(timezone=True))
    finished_at: datetime | None = Field(default=None, nullable=True, sa_type=DateTime(timezone=True))
    lease_expires_at: datetime | None = Field(
        default=None, nullable=True, sa_type=DateTime(timezone=True), index=True
    )
    outcome: str
    detail: str | None = Field(default=None, sa_column=Column(Text, nullable=True))
    task_id: str | None = Field(default=None, nullable=True, index=True)
    linked_assessment_id: str | None = Field(default=None, nullable=True, index=True)
    coalesced_into_run_id: str | None = Field(default=None, nullable=True, index=True)
    runner_id: str | None = Field(default=None, nullable=True)
