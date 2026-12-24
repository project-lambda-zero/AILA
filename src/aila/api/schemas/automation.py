"""Versioned request/response contracts for platform automation."""
from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, JsonValue

__all__ = [
    "AutomationActionResponse",
    "AutomationExportResponse",
    "AutomationExportAssessmentResponse",
    "AutomationExportScheduleResponse",
    "AutomationGovernanceAuthorizationResponse",
    "AutomationModuleGovernanceExport",
    "AutomationSourceMutationExportResponse",
    "AutomationRunResponse",
    "AutomationScheduleCreate",
    "AutomationScheduleResponse",
    "AutomationScheduleUpdate",
]


class _StrictRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")


class AutomationScheduleCreate(_StrictRequest):
    action_id: str
    target_name: str = Field(min_length=1, max_length=512)
    cron_expression: str
    cron_timezone: str = "UTC"
    action_kwargs: dict[str, Any] = Field(default_factory=dict)
    enabled: bool = True
    icuhub_grant_id: str | None = Field(default=None, min_length=1)


class AutomationScheduleUpdate(_StrictRequest):
    cron_expression: str | None = None
    cron_timezone: str | None = None
    action_kwargs: dict[str, Any] | None = None
    enabled: bool | None = None
    icuhub_grant_id: str | None = Field(default=None, min_length=1)
    owner_user_id: str | None = Field(default=None, min_length=1)


class AutomationScheduleResponse(BaseModel):
    id: str
    action_id: str
    target_name: str
    cron_expression: str
    cron_timezone: str
    action_kwargs: dict[str, Any]
    enabled: bool
    disable_reason: str | None
    team_id: str | None
    created_by: str
    owner_user_id: str | None
    execution_user_id: str | None
    modified_by: str | None
    revision: int
    icuhub_grant_id: str | None
    created_at: str
    updated_at: str
    last_run_at: str | None
    last_run_result: str | None
    deleted_by: str | None
    deleted_at: str | None
    deleted_reason: str | None


class AutomationActionResponse(BaseModel):
    action_id: str
    description: str
    module_id: str
    target_kind: str
    param_schema: dict[str, Any] | None = None
    requires_icuhub_grant: bool = False


class AutomationRunResponse(BaseModel):
    id: str
    schedule_id: str
    team_id: str | None
    schedule_revision: int
    occurrence_at: str
    started_at: str
    finished_at: str | None
    outcome: str
    detail: str | None
    task_id: str | None
    linked_assessment_id: str | None
    coalesced_into_run_id: str | None


class AutomationExportScheduleResponse(BaseModel):
    """Schedule governance projection; deliberately omits action payload JSON."""

    id: str
    action_id: str
    target_name: str
    cron_expression: str
    cron_timezone: str
    enabled: bool
    disable_reason: str | None
    team_id: str | None
    created_by: str
    owner_user_id: str | None
    execution_user_id: str | None
    modified_by: str | None
    revision: int
    icuhub_grant_id: str | None
    created_at: str
    updated_at: str
    last_run_at: str | None
    last_run_result: str | None
    deleted_by: str | None
    deleted_at: str | None
    deleted_reason: str | None


class AutomationExportAssessmentResponse(BaseModel):
    assessment_id: str
    purged: bool
    origin: str | None = None
    source_fingerprint: str | None = None
    target_profile_fingerprint: str | None = None
    campaign_fingerprint: str | None = None
    authorization_version: int | None = None
    credential_generation: int | None = None


class AutomationSourceMutationExportResponse(BaseModel):
    """Non-secret source/connection mutation evidence."""

    model_config = ConfigDict(extra="forbid")

    mutation_id: str
    integration_id: str
    action: str
    actor_user_id: str | None = None
    occurred_at: datetime
    source_key: str | None = None
    credential_generation: int | None = None
    enabled: bool | None = None
    fingerprint: str | None = None


class AutomationGovernanceAuthorizationResponse(BaseModel):
    """One complete authorization version, including revocation evidence."""

    model_config = ConfigDict(extra="forbid")

    authorization_id: str
    target_id: str
    stage: str
    status: str
    version: int
    approver_user_id: str | None = None
    created_at: datetime
    expires_at: datetime | None = None
    revoked_at: datetime | None = None
    revoked_by: str | None = None
    revocation_reason: str | None = None
    source_fingerprint: str
    profile_fingerprint: str | None = None
    campaign_fingerprint: str | None = None
    allow_recurring: bool
    limits: dict[str, JsonValue] | None = None


class AutomationModuleGovernanceExport(BaseModel):
    """Complete governance history supplied by one module-owned action."""

    model_config = ConfigDict(extra="forbid")

    source_mutations: list[AutomationSourceMutationExportResponse] = Field(
        default_factory=list
    )
    authorizations: list[AutomationGovernanceAuthorizationResponse] = Field(
        default_factory=list
    )


class AutomationExportResponse(BaseModel):
    """Stable sanitized control-plane export; secrets and payloads are excluded."""

    schema_version: str = "aila.automation.export.v1"
    team_id: str
    exported_at: str
    schedules: list[AutomationExportScheduleResponse]
    runs: list[AutomationRunResponse]
    assessments: list[AutomationExportAssessmentResponse] = Field(default_factory=list)
    module_governance: dict[str, AutomationModuleGovernanceExport] = Field(
        default_factory=dict
    )
