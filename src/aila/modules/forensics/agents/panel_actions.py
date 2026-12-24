"""Analyzer actions for forensics panel branches.

The platform investigation loop hands every non-terminal panel decision to
:class:`PanelActionDispatcher`. Script, shell, and artifact-query decisions
run through the same analyzer actions the free-flow investigator uses
(:mod:`aila.modules.forensics.services.analyzer_actions`). Each executed
action is recorded twice in one transaction: as an ``AgentStepRecord`` on the
investigation (the step list and write-up read these) and as an engine
message on the branch (the panel researcher renders the branch's recent
results from these on its next turn).

The analyzer connection is resolved from the investigation's project and its
managed system row on every action, so a re-driven or sibling task needs no
connection details in its task kwargs.
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from typing import Any

from sqlalchemy import func as sa_func
from sqlmodel import select

from aila.config import get_settings
from aila.modules.forensics.db_models import (
    AgentStepRecord,
    ForensicsInvestigationBranchRecord,
    ForensicsInvestigationMessageRecord,
    ForensicsProjectRecord,
    InvestigationRunRecord,
)
from aila.modules.forensics.services import analyzer_actions
from aila.modules.forensics.services.agent_steps import bound_text, build_step_record
from aila.modules.forensics.services.integration import build_integration_payload
from aila.platform.agents.tool_execution import ToolExecutionResult, parse_command
from aila.platform.contracts.enums import SenderKind
from aila.platform.contracts.mcp_payload import PayloadKind
from aila.platform.contracts.reasoning import ReasoningTurnDecision
from aila.platform.mcp.icuhub_gateway import (
    ICUHUB_NONTERMINAL_STATES,
    ICUHUB_TERMINAL_SUCCESS_STATES,
    IcuHubMcpGateway,
)
from aila.platform.uow import UnitOfWork
from aila.storage.db_models import ManagedSystemRecord

__all__ = [
    "PANEL_ACTION_SENDER_ID",
    "PANEL_ANALYZER_SERVER_ID",
    "PanelActionDispatcher",
    "PanelAnalyzerUnavailableError",
]

_log = logging.getLogger(__name__)

# ``sender_id`` on the branch message that records an executed action. The
# panel researcher selects its recent results by this marker.
PANEL_ACTION_SENDER_ID = "panel_actions"
# ``server_id`` reported to the platform loop for every analyzer action.
PANEL_ANALYZER_SERVER_ID = "analyzer"

_EXECUTED_ACTIONS = frozenset({"script_execute", "tool_run", "artifact_query"})


class PanelAnalyzerUnavailableError(RuntimeError):
    """The investigation's project or analyzer system row is missing."""


@dataclass(frozen=True)
class _AnalyzerContext:
    project_id: str
    team_id: str | None
    analyzer_os: str
    integration: dict[str, Any]


async def _load_analyzer_context(investigation_id: str) -> _AnalyzerContext:
    async with UnitOfWork() as uow:
        inv = (await uow.session.exec(
            select(InvestigationRunRecord).where(InvestigationRunRecord.id == investigation_id),
        )).first()
        if inv is None:
            raise PanelAnalyzerUnavailableError(f"investigation {investigation_id} not found")
        project = (await uow.session.exec(
            select(ForensicsProjectRecord).where(ForensicsProjectRecord.id == inv.project_id),
        )).first()
        if project is None:
            raise PanelAnalyzerUnavailableError(
                f"project {inv.project_id} of investigation {investigation_id} not found",
            )
        system = (await uow.session.exec(
            select(ManagedSystemRecord).where(ManagedSystemRecord.id == project.system_id),
        )).first()
        if system is None:
            raise PanelAnalyzerUnavailableError(
                f"analyzer system {project.system_id} of project {project.id} no longer exists",
            )
        return _AnalyzerContext(
            project_id=project.id,
            team_id=inv.team_id,
            analyzer_os=project.analyzer_os,
            integration=build_integration_payload(system),
        )


async def _run_action(
    decision: ReasoningTurnDecision,
    ctx: _AnalyzerContext,
    *,
    investigation_id: str,
    branch_id: str,
    at_turn: int,
) -> tuple[str, str, dict[str, Any]]:
    """Run one analyzer or personal ICUHUB action."""
    settings = get_settings()
    if decision.action == "script_execute":
        script = decision.script_content or ""
        if not script.strip():
            return PANEL_ANALYZER_SERVER_ID, "run_script", {
                "stderr": "script_execute requires a non-empty script_content", "exit_code": 1,
            }
        result = await analyzer_actions.execute_script(
            settings=settings,
            integration=ctx.integration,
            analyzer_os=ctx.analyzer_os,
            investigation_id=investigation_id,
            script_content=script,
        )
        return PANEL_ANALYZER_SERVER_ID, "run_script", {"script_content": script, **result}
    if decision.action == "tool_run":
        parsed = parse_command(decision.command or "")
        if parsed is not None and parsed[0].partition(".")[0] == "icuhub":
            tool_id, args = parsed
            _, _, tool_name = tool_id.partition(".")
            raw = await IcuHubMcpGateway().call(
                tool_name,
                args,
                idempotency_namespace=(
                    f"forensics:{investigation_id}:{branch_id}:{at_turn}"
                ),
            )
            status = raw.get("status")
            terminal_success = status in ICUHUB_TERMINAL_SUCCESS_STATES
            nonterminal = status in ICUHUB_NONTERMINAL_STATES
            outcome = {
                "mcp_server_id": "icuhub",
                "tool_name": tool_name,
                "status": status,
                "result": raw.get("result"),
                "action_id": raw.get("action_id"),
                "correlation_id": raw.get("correlation_id"),
                "outcome": raw.get("outcome"),
                "recovery": raw.get("recovery"),
                "automatic_replay": raw.get("automatic_replay"),
                "exit_code": 0 if terminal_success else (None if nonterminal else 1),
                "stdout": "",
                "stderr": str(raw.get("error") or "") if raw.get("is_error") is True else "",
            }
            return "icuhub", tool_name, outcome
        try:
            shell_command = analyzer_actions.parse_tool_run_command(decision.command or "")
        except analyzer_actions.ToolRunContractError as exc:
            return PANEL_ANALYZER_SERVER_ID, "run_command", {"stderr": str(exc), "exit_code": 1}
        result = await analyzer_actions.execute_command(
            settings=settings,
            integration=ctx.integration,
            investigation_id=investigation_id,
            command=shell_command,
        )
        return PANEL_ANALYZER_SERVER_ID, "run_command", {"command": shell_command, **result}
    observables = decision.observables or {}
    result = await analyzer_actions.execute_artifact_query(
        settings=settings,
        project_id=ctx.project_id,
        search_text=(decision.command or "").strip(),
        artifact_family=str(observables.get("_artifact_family") or ""),
        artifact_type=str(observables.get("_artifact_type") or ""),
    )
    return PANEL_ANALYZER_SERVER_ID, "artifact_query", result


class PanelActionDispatcher:
    """Platform ``ActionDispatcher`` for forensics panel branches."""

    async def __call__(
        self,
        *,
        investigation_id: str,
        branch_id: str,
        decision: ReasoningTurnDecision,
        at_turn: int,
        phase_allowed_servers: frozenset[str] | None,
    ) -> ToolExecutionResult | None:
        del phase_allowed_servers  # analyzer actions are not MCP servers
        if decision.action not in _EXECUTED_ACTIONS:
            return None
        ctx = await _load_analyzer_context(investigation_id)
        server_id, tool_name, outcome = await _run_action(
            decision,
            ctx,
            investigation_id=investigation_id,
            branch_id=branch_id,
            at_turn=at_turn,
        )
        exit_code = outcome.get("exit_code")
        result_status = outcome.get("status")
        nonterminal = outcome.get("mcp_server_id") == "icuhub" and result_status in ICUHUB_NONTERMINAL_STATES
        pending_approval = result_status == "pending_approval"
        success = exit_code == 0
        error = "" if success or nonterminal else str(
            outcome.get("stderr") or f"exit code {exit_code}"
        )
        message_id = await self._record(
            investigation_id=investigation_id,
            branch_id=branch_id,
            team_id=ctx.team_id,
            decision=decision,
            at_turn=at_turn,
            outcome=outcome,
        )
        _log.info(
            "panel action inv=%s branch=%s turn=%d action=%s exit=%s status=%s",
            investigation_id,
            branch_id,
            at_turn,
            decision.action,
            exit_code,
            outcome.get("status") or "-",
        )
        return ToolExecutionResult(
            server_id=server_id,
            tool_name=tool_name,
            message_id=message_id,
            success=success,
            error=error[:2000],
            pending_approval=pending_approval,
            approval_id=(
                outcome.get("action_id")
                if pending_approval and isinstance(outcome.get("action_id"), str)
                else None
            ),
        )

    async def _record(
        self,
        *,
        investigation_id: str,
        branch_id: str,
        team_id: str | None,
        decision: ReasoningTurnDecision,
        at_turn: int,
        outcome: dict[str, Any],
    ) -> str:
        """Write the step row and the branch message in one transaction."""
        async with UnitOfWork() as uow:
            branch = (await uow.session.exec(
                select(ForensicsInvestigationBranchRecord).where(
                    ForensicsInvestigationBranchRecord.id == branch_id,
                ),
            )).first()
            persona = (branch.persona_voice if branch is not None else None) or "primary"
            # Lock the investigation row so concurrent branches number their
            # steps without colliding.
            inv = (await uow.session.exec(
                select(InvestigationRunRecord)
                .where(InvestigationRunRecord.id == investigation_id)
                .with_for_update(),
            )).first()
            last_step = (await uow.session.exec(
                select(sa_func.coalesce(sa_func.max(AgentStepRecord.step_number), 0)).where(
                    AgentStepRecord.investigation_id == investigation_id,
                ),
            )).one()
            step_number = int(last_step or 0) + 1
            turn_result: dict[str, Any] = {
                "step_number": step_number,
                "action": decision.action,
                "reasoning": decision.reasoning,
                "expected_observation": decision.expected_observation,
                "contract": decision.contract.model_dump(mode="json") if decision.contract else {},
                "hypotheses": [h.model_dump(mode="json") for h in decision.hypotheses],
                "rejected": [r.model_dump(mode="json") for r in decision.rejected],
                "observables": dict(decision.observables or {}),
                "provenance": decision.provenance.model_dump(mode="json"),
                "submitted": False,
                **outcome,
            }
            uow.session.add(build_step_record(
                investigation_id=investigation_id,
                team_id=team_id,
                step_number=step_number,
                turn_result=turn_result,
                panel={"persona_voice": persona, "branch_id": branch_id, "at_turn": at_turn},
            ))
            if inv is not None:
                inv.attempts_used = step_number
                uow.session.add(inv)
            exit_code = outcome.get("exit_code")
            is_icuhub = outcome.get("mcp_server_id") == "icuhub"
            result_status = outcome.get("status")
            nonterminal = is_icuhub and result_status in ICUHUB_NONTERMINAL_STATES
            if is_icuhub:
                result_text = {
                    "ready": "operation ready",
                    "completed": "write completed successfully",
                    "no_op": "completed without applying a change",
                    "accepted": "asynchronous execution accepted; the action has not completed",
                    "pending": "submitted or executing; the action has not completed",
                    "pending_approval": "operator approval is required; the action has not completed",
                }.get(
                    result_status,
                    str(outcome.get("stderr") or f"operation ended in {result_status}"),
                )
                result_text = f"icuhub {result_status}: {result_text}"
            else:
                result_text = f"{decision.action} exit={exit_code}"
            payload = {
                "text": result_text,
                "action": decision.action,
                "reasoning": bound_text(decision.reasoning, 2000),
                "step_number": step_number,
                "command": analyzer_actions.sanitize_for_postgres_text(outcome.get("command")),
                "script_content": analyzer_actions.sanitize_for_postgres_text(
                    outcome.get("script_content"),
                ),
                "stdout": analyzer_actions.sanitize_for_postgres_text(outcome.get("stdout")),
                "stderr": analyzer_actions.sanitize_for_postgres_text(outcome.get("stderr")),
                "exit_code": exit_code,
                "is_error": (not nonterminal and exit_code != 0) if is_icuhub else exit_code != 0,
                "pending_approval": result_status == "pending_approval",
            }
            if is_icuhub:
                payload.update({
                    "tool": f"icuhub.{outcome.get('tool_name') or ''}",
                    "status": result_status,
                    "data": outcome.get("result"),
                    "action_id": outcome.get("action_id"),
                    "correlation_id": outcome.get("correlation_id"),
                    "outcome": outcome.get("outcome"),
                    "recovery": outcome.get("recovery"),
                    "automatic_replay": outcome.get("automatic_replay"),
                })
            message = ForensicsInvestigationMessageRecord(
                investigation_id=investigation_id,
                branch_id=branch_id,
                sender_kind=SenderKind.ENGINE.value,
                sender_id=PANEL_ACTION_SENDER_ID,
                payload_kind=PayloadKind.TEXT.value,
                payload_json=json.dumps(payload, default=str),
                at_turn=at_turn,
                evidence_refs_json="[]",
            )
            uow.session.add(message)
            await uow.commit()
            return message.id
