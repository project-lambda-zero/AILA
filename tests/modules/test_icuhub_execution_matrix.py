"""Cross-module exact-principal contracts for personal ICUHUB admission."""
from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest

from aila.modules._template.agents.tool_executor import (
    ToolExecutor as TemplateToolExecutor,
)
from aila.modules.forensics.agents import panel_actions
from aila.modules.malware.agents.tool_executor import (
    ToolExecutor as MalwareToolExecutor,
)
from aila.modules.pentest.live.db_models import PentestMcpAllowanceRecord
from aila.modules.pentest.live.services import knowledge as pentest_knowledge
from aila.modules.vr.agents.tool_executor import ToolExecutor as VRToolExecutor
from aila.platform.agents.tool_execution import ToolExecutionResult
from aila.platform.contracts.reasoning import ReasoningTurnDecision
from aila.platform.mcp import icuhub_gateway as gateway_module
from aila.platform.mcp.icuhub_gateway import IcuHubMcpGateway
from aila.platform.services.icuhub import (
    IcuHubExecutionPrincipal,
    IcuHubGrantInactiveError,
    IcuHubGrantNotFoundError,
    IcuHubGrantRequiredError,
    bind_icuhub_principal,
)

pytestmark = pytest.mark.asyncio

_MODULES = ("vr", "malware", "forensics", "pentest", "template")
_TOOL_NAME = "connection.read"
_ARGUMENTS = {"query": "public"}
_SPEC = {
    "name": _TOOL_NAME,
    "description": "Read through the exact personal grant",
    "inputSchema": {
        "type": "object",
        "properties": {"query": {"type": "string", "minLength": 1}},
        "required": ["query"],
        "additionalProperties": False,
    },
    "annotations": {
        "readOnlyHint": True,
        "destructiveHint": False,
        "idempotentHint": True,
        "openWorldHint": True,
    },
}


class _Client:
    def __init__(self, module_id: str) -> None:
        self.module_id = module_id
        self.calls: list[dict[str, Any]] = []

    async def call_tool(
        self, tool_name: str, arguments: dict[str, Any], context: Any
    ) -> dict[str, Any]:
        self.calls.append({
            "tool_name": tool_name,
            "arguments": arguments,
            "context": context,
        })
        return {"_mcp_structured": {"result": {"module": self.module_id}}}

    async def aclose(self) -> None:
        return None


def _reasoning_executor(module_id: str, monkeypatch: pytest.MonkeyPatch) -> Any:
    executor_class = {
        "vr": VRToolExecutor,
        "malware": MalwareToolExecutor,
        "template": TemplateToolExecutor,
    }[module_id]
    executor = executor_class()
    # Keep the real parser, module/phase/authority admission, dynamic personal
    # bridge, gateway, and adapter. Only unrelated DB/config persistence is
    # replaced for this focused identity contract.
    for name, result in (
        ("_write_error_message", "error-message"),
        ("_persist_result_and_observables", "result-message"),
        ("_hard_block_repeat_limit", None),
        ("_count_prior_failures", 0),
        ("_count_prior_error_class", 0),
        ("_post_dispatch", None),
        ("_on_tool_success", None),
        ("_on_tool_failure", None),
    ):
        monkeypatch.setattr(executor, name, AsyncMock(return_value=result))
    monkeypatch.setattr(
        executor,
        "_maybe_claim_prewarm",
        AsyncMock(return_value=(None, None)),
    )
    return executor


async def _invoke_module(
    module_id: str,
    monkeypatch: pytest.MonkeyPatch,
    *,
    user_id: str,
    team_id: str | None,
) -> Any:
    if module_id in {"vr", "malware", "template"}:
        executor = _reasoning_executor(module_id, monkeypatch)
        assert "icuhub" in executor._AGENT_ALLOWED_SERVERS
        return await executor.execute(
            "investigation-1",
            "branch-1",
            json.dumps({"tool": f"icuhub.{_TOOL_NAME}", "args": _ARGUMENTS}),
            at_turn=3,
        )
    if module_id == "forensics":
        decision = ReasoningTurnDecision(
            reasoning="use the selected personal operation",
            action="tool_run",
            command=json.dumps({
                "tool": f"icuhub.{_TOOL_NAME}", "args": _ARGUMENTS
            }),
        )
        _server, _tool, outcome = await panel_actions._run_action(
            decision,
            cast(Any, None),
            investigation_id="investigation-1",
            branch_id="branch-1",
            at_turn=3,
        )
        return outcome

    # Pentest receives only the persisted operator-fixed allowance. There is
    # no agent-selected server, operation, or argument override on this path.
    allowance = PentestMcpAllowanceRecord(
        team_id=team_id or "global-team",
        campaign_id="campaign-1",
        name="fixed-personal-read",
        server_id="icuhub",
        tool_name=_TOOL_NAME,
        arguments_json=json.dumps(_ARGUMENTS),
        created_by="operator-1",
    )
    monkeypatch.setattr(
        pentest_knowledge,
        "make_bridge",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            AssertionError("Pentest ICUHUB must not enter the ordinary bridge")
        ),
    )
    campaign = SimpleNamespace(
        id=allowance.campaign_id,
        team_id=allowance.team_id,
    )
    return await pentest_knowledge.run_mcp_call(
        cast(Any, None),
        campaign=cast(Any, campaign),
        allowance=allowance,
        user_id=user_id,
        team_id=team_id,
    )


def _assert_succeeded(module_id: str, outcome: Any) -> None:
    if module_id in {"vr", "malware", "template"}:
        assert isinstance(outcome, ToolExecutionResult)
        assert outcome.success is True
        assert outcome.server_id == "icuhub"
        assert outcome.tool_name == _TOOL_NAME
    elif module_id == "forensics":
        assert outcome["status"] == "ready"
        assert outcome["exit_code"] == 0
        assert outcome["result"] == {"module": module_id}
    else:
        assert outcome.status == "succeeded"
        assert outcome.error is None
        assert json.loads(outcome.result_json)["result"] == {"module": module_id}


def _assert_denied(module_id: str, outcome: Any) -> None:
    if module_id in {"vr", "malware", "template"}:
        assert isinstance(outcome, ToolExecutionResult)
        assert outcome.success is False
        assert outcome.pending_approval is False
        assert "returned error" in (outcome.error or "")
    elif module_id == "forensics":
        assert outcome["status"] == "error"
        assert outcome["exit_code"] == 1
        assert outcome["result"] is None
    else:
        assert outcome.status == "failed"
        assert outcome.error in {"grant_required", "grant_inactive"}


@pytest.mark.parametrize("module_id", _MODULES)
async def test_selected_god_tier_exact_principal_reaches_real_module_gateway(
    monkeypatch: pytest.MonkeyPatch,
    module_id: str,
) -> None:
    principal = IcuHubExecutionPrincipal(
        user_id="god-user",
        team_id="team-selected",
        grant_id="grant-selected",
        icuhub_subject="subject-god",
    )
    resolver = AsyncMock(return_value=principal)
    client = _Client(module_id)
    catalog_principals: list[IcuHubExecutionPrincipal] = []
    catalog_refreshes: list[bool] = []

    async def catalog_for(
        call_principal: IcuHubExecutionPrincipal,
        *,
        refresh: bool = False,
    ) -> tuple[list[dict[str, Any]], tuple[str, ...]]:
        catalog_principals.append(call_principal)
        catalog_refreshes.append(refresh)
        return [_SPEC], ("test", module_id)

    monkeypatch.setattr(gateway_module, "resolve_icuhub_principal", resolver)
    monkeypatch.setattr(IcuHubMcpGateway, "_catalog_for", staticmethod(catalog_for))
    client_factory = AsyncMock(return_value=(client, ("test", module_id)))
    monkeypatch.setattr(IcuHubMcpGateway, "_client", client_factory)

    async with bind_icuhub_principal(principal):
        outcome = await _invoke_module(
            module_id,
            monkeypatch,
            user_id=principal.user_id,
            team_id=principal.team_id,
        )

    _assert_succeeded(module_id, outcome)
    resolver.assert_awaited_once_with(
        "god-user", team_id="team-selected", grant_id="grant-selected"
    )
    assert catalog_principals == [principal]
    if module_id == "pentest":
        assert catalog_refreshes == [True]
    client_factory.assert_awaited_once_with(principal)
    assert len(client.calls) == 1
    assert client.calls[0]["tool_name"] == _TOOL_NAME
    assert client.calls[0]["arguments"] == _ARGUMENTS


@pytest.mark.parametrize("module_id", _MODULES)
@pytest.mark.parametrize(
    ("identity", "resolve_error"),
    [
        ("unlinked", IcuHubGrantRequiredError("unlinked")),
        ("revoked", IcuHubGrantInactiveError("revoked")),
        ("superseded", IcuHubGrantInactiveError("superseded")),
        ("foreign", IcuHubGrantNotFoundError("foreign")),
        ("api-key", IcuHubGrantInactiveError("not a personal user")),
        ("system", IcuHubGrantRequiredError("system has no personal grant")),
    ],
)
async def test_module_icuhub_identities_fail_closed_before_catalog_or_transport(
    monkeypatch: pytest.MonkeyPatch,
    module_id: str,
    identity: str,
    resolve_error: Exception,
) -> None:
    personal = identity in {"unlinked", "revoked", "superseded", "foreign"}
    user_id = f"{identity}-user"
    team_id = "team-selected" if personal or identity == "api-key" else None
    principal = IcuHubExecutionPrincipal(
        user_id=user_id,
        team_id=team_id,
        grant_id=f"grant-{identity}",
        icuhub_subject=f"subject-{identity}",
    )
    resolver = AsyncMock(side_effect=resolve_error)
    catalog = AsyncMock(side_effect=AssertionError("denied catalog access"))
    transport = AsyncMock(side_effect=AssertionError("denied transport access"))
    monkeypatch.setattr(gateway_module, "resolve_icuhub_principal", resolver)
    monkeypatch.setattr(IcuHubMcpGateway, "_catalog_for", catalog)
    monkeypatch.setattr(IcuHubMcpGateway, "_client", transport)

    if personal:
        async with bind_icuhub_principal(principal):
            outcome = await _invoke_module(
                module_id, monkeypatch, user_id=user_id, team_id=team_id
            )
    else:
        outcome = await _invoke_module(
            module_id, monkeypatch, user_id=user_id, team_id=team_id
        )

    _assert_denied(module_id, outcome)
    catalog.assert_not_awaited()
    transport.assert_not_awaited()
    if personal or module_id == "pentest":
        resolver.assert_awaited_once_with(
            user_id, team_id=team_id, grant_id=principal.grant_id if personal else None
        )
    else:
        resolver.assert_not_awaited()


@pytest.mark.parametrize(
    "status",
    [
        "ready",
        "completed",
        "no_op",
        "accepted",
        "pending",
        "pending_approval",
        "failed",
        "cancelled",
        "outcome_unknown",
        "error",
    ],
)
async def test_shared_executor_distinguishes_completion_progress_and_failure(
    monkeypatch: pytest.MonkeyPatch,
    status: str,
) -> None:
    executor = _reasoning_executor("template", monkeypatch)
    is_error = status in {"failed", "cancelled", "outcome_unknown", "error"}
    raw = {
        "status": status,
        "state": status,
        "is_error": is_error,
        "pending_approval": status == "pending_approval",
        "action_id": "action-1",
        "result": {"public": "bounded"},
    }
    if is_error:
        raw["error"] = f"ICUHUB {status}"
    if status == "outcome_unknown":
        raw.update({
            "outcome": "unknown",
            "recovery": "reconcile",
            "automatic_replay": False,
        })
    dispatch = AsyncMock(return_value=raw)
    monkeypatch.setattr(executor, "_dispatch_via_router", dispatch)

    result = await executor.execute(
        "investigation-1",
        "branch-1",
        json.dumps({"tool": f"icuhub.{_TOOL_NAME}", "args": _ARGUMENTS}),
        at_turn=3,
    )

    assert result.success is (status in {"ready", "completed", "no_op"})
    assert result.pending_approval is (status == "pending_approval")
    assert result.approval_id == ("action-1" if status == "pending_approval" else None)
    if status in {"accepted", "pending", "pending_approval"}:
        assert result.error == ""
        executor._write_error_message.assert_not_called()
        executor._persist_result_and_observables.assert_awaited_once()
        payload = executor._persist_result_and_observables.await_args.kwargs["payload"]
        assert payload["status"] == status
        assert payload["is_error"] is False
        assert "not completed" in payload["text"]
    elif result.success:
        assert result.error == ""
        executor._write_error_message.assert_not_called()
    else:
        assert result.error
        executor._write_error_message.assert_awaited_once()
        if status == "outcome_unknown":
            assert "outcome_unknown" in result.error
