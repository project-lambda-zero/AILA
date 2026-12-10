"""Forensics module runtime: handles action requests.

ForensicsRuntime is constructed by ForensicsModule.build_runtime() and
receives scoped tools via ModuleContext. It validates the incoming payload
and delegates to the platform's ``DurableStateMachine`` via task.py
functions, or directly through ``FORENSICS_DISPATCHER_V1`` which uses the
platform two-phase dispatch pattern (``is_dispatcher=True``).
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from aila.modules.forensics.contracts import (
    ForensicsAnalysisPayload,
    ForensicsInvestigationPayload,
    ForensicsOptions,
)
from aila.platform.contracts.runtime import PlatformResponse
from aila.platform.modules import ModuleCapabilityProfile, ModuleRequest

if TYPE_CHECKING:
    from aila.platform.tools.ssh import SSHCommandTool


__all__ = ["ForensicsRuntime"]

_log = logging.getLogger(__name__)


@dataclass(slots=True)
class ForensicsRuntime:
    """Stateless dispatch object for forensics module actions.

    Constructed once per platform instance by ForensicsModule.build_runtime().
    """

    module_id: str
    analyze_action_id: str
    investigate_action_id: str
    capability_profiles: list[ModuleCapabilityProfile]
    ssh_tool: SSHCommandTool | None = field(default=None)
    workflow_model: Any = field(default=None)
    readiness_service: Any = field(default=None)

    async def handle(self, request: ModuleRequest) -> PlatformResponse:
        """Dispatch a forensics action request via DurableStateMachine.

        Uses the platform's durable workflow engine for execution, giving us
        cursor persistence, audit logging, retries, and resumability.
        """
        if request.action_id == self.analyze_action_id:
            if request.options:
                raise ValueError("Forensics analysis does not accept options.")
            payload = ForensicsAnalysisPayload.model_validate(request.payload or {})
            return await self._run_analysis(request, payload)
        if request.action_id == self.investigate_action_id:
            payload = ForensicsInvestigationPayload.model_validate(request.payload or {})
            options = ForensicsOptions.model_validate(request.options or {})
            return await self._run_investigation(request, payload, options)

        raise ValueError(
            f"Forensics module cannot handle action {request.action_id!r}. "
            f"Expected one of: {self.analyze_action_id!r}, {self.investigate_action_id!r}."
        )

    async def _run_analysis(
        self,
        request: ModuleRequest,
        payload: ForensicsAnalysisPayload,
    ) -> PlatformResponse:
        """Execute the full evidence analysis workflow via DurableStateMachine."""
        from aila.modules.forensics.workflow.task import run_forensics_analysis

        synthetic_ctx: dict[str, Any] = {
            "job_id": request.run_id,
            "job_try": 1,
        }

        project_id = payload.project_id
        integration = payload.integration.model_dump(mode="json", exclude_none=True)

        result = await run_forensics_analysis(
            synthetic_ctx,
            project_id=project_id,
            evidence_directory=payload.evidence_directory,
            integration=integration,
            analyzer_os=payload.analyzer_os.value,
            run_id=request.run_id,
        )
        return PlatformResponse(
            run_id=request.run_id,
            action_id=request.action_id,
            message=f"Forensics analysis completed for project {project_id}.",
            module_payload=result,
            artifacts={},
        )

    async def _run_investigation(
        self,
        request: ModuleRequest,
        payload: ForensicsInvestigationPayload,
        options: ForensicsOptions,
    ) -> PlatformResponse:
        """Execute a bounded free-flow investigation via DurableStateMachine."""
        from aila.modules.forensics.workflow.task import run_forensics_investigation

        synthetic_ctx: dict[str, Any] = {
            "job_id": request.run_id,
            "job_try": 1,
        }

        if not payload.investigation_id.strip():
            raise ValueError("Forensics investigation requires investigation_id.")
        if not payload.question.strip():
            raise ValueError("Forensics investigation requires a non-empty question.")

        integration = payload.integration.model_dump(mode="json", exclude_none=True)

        result = await run_forensics_investigation(
            synthetic_ctx,
            investigation_id=payload.investigation_id,
            project_id=payload.project_id,
            question=payload.question,
            max_attempts=options.max_attempts,
            integration=integration,
            analyzer_os=payload.analyzer_os.value,
            run_id=request.run_id,
        )
        return PlatformResponse(
            run_id=request.run_id,
            action_id=request.action_id,
            message=f"Investigation completed: {payload.question[:80]}",
            module_payload=result,
            artifacts={},
        )
