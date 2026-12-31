"""Personal ICUHUB argument guards at the structured-decision boundary."""
from __future__ import annotations

import json
from importlib import import_module
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, Mock

import pytest

import aila.platform.agents.turn_runner as turn_runner_module
from aila.platform.agents.turn_runner import (
    AgentTurnRunnerBase,
    guard_personal_tool_decision,
)
from aila.platform.contracts.reasoning import ReasoningTurnDecision
from aila.platform.mcp.icuhub_safety import IcuHubSecretArgumentError


def _tool_decision(tool: str, arguments: dict) -> ReasoningTurnDecision:
    return ReasoningTurnDecision(
        reasoning="dispatch",
        action="tool_run",
        command=json.dumps({"tool": tool, "args": arguments}),
    )


def test_structured_personal_secret_is_rejected_without_echoing_value() -> None:
    secret = "structured-personal-secret"
    decision = _tool_decision(
        "icuhub.generic_git.read_branch",
        {"outer": [{"password": secret}]},
    )

    with pytest.raises(IcuHubSecretArgumentError) as excinfo:
        guard_personal_tool_decision(decision)

    assert secret not in str(excinfo.value)


def test_credential_management_operation_is_rejected_even_with_generic_value() -> None:
    decision = _tool_decision("icuhub.generic_git.rotate_credential", {"value": "new"})

    with pytest.raises(IcuHubSecretArgumentError):
        guard_personal_tool_decision(decision)


def test_safe_personal_command_is_the_only_projection_returned() -> None:
    decision = _tool_decision(
        "icuhub.generic_git.read_branch",
        {"repository": "org/repo", "nested": {"branch": "main"}},
    )

    guarded = guard_personal_tool_decision(decision)

    assert json.loads(guarded.command or "{}") == {
        "tool": "icuhub.generic_git.read_branch",
        "args": {"repository": "org/repo", "nested": {"branch": "main"}},
    }


def test_non_personal_tool_arguments_keep_their_existing_behavior() -> None:
    decision = _tool_decision("audit_mcp.read_lines", {"password": "module-owned-value"})

    assert guard_personal_tool_decision(decision) is decision


@pytest.mark.parametrize("module_name", [
    "aila.modules.vr.agents.vuln_researcher",
    "aila.modules.malware.agents.malware_researcher",
    "aila.modules.forensics.agents.panel_researcher",
    "aila.modules._template.agents.researcher",
])
def test_module_message_mapper_also_rejects_personal_secrets(module_name: str) -> None:
    module = import_module(module_name)
    decision = _tool_decision(
        "icuhub.generic_git.read_branch",
        {"credentials": {"access_token": "module-persistence-secret"}},
    )

    with pytest.raises(IcuHubSecretArgumentError):
        module._decision_to_message_payload(decision)


class _UnsafeDecisionEngine:
    def __init__(self, decision: ReasoningTurnDecision) -> None:
        self.decision = decision
        self.absorb = Mock()
        self.prompts: list[dict[str, Any]] = []

    async def resolve_model_family(self, _task_type: str) -> None:
        return None

    def set_pending_retrieved_sections(self, sections: Any) -> None:
        del sections

    async def decide_next_turn(self, **kwargs: Any) -> ReasoningTurnDecision:
        self.prompts.append(kwargs)
        return self.decision


class _UnsafeDecisionRunner(AgentTurnRunnerBase):
    _LOG_LABEL = "test"

    def __init__(self, decision: ReasoningTurnDecision) -> None:
        self.investigation_id = "inv-secret-boundary"
        self.branch_id = "branch-secret-boundary"
        self._engine = _UnsafeDecisionEngine(decision)
        self._applicable_patterns: list[Any] = []
        self._error_cls = RuntimeError
        self._message_model = Mock()

    async def _load(self) -> tuple[Any, Any, dict[str, Any]]:
        return (
            SimpleNamespace(id=self.investigation_id, strategy_family="scoring"),
            SimpleNamespace(
                id=self.branch_id,
                case_state_json=None,
                turn_count=0,
                persona_voice=None,
            ),
            {},
        )

    async def _consume_pending_operator_messages(self, _turn: int) -> list[Any]:
        return []

    async def _load_prior_outcomes(self) -> list[Any]:
        return []

    async def _load_sibling_context(self) -> list[dict[str, Any]]:
        return []

    async def _load_ledger_board(self) -> str:
        return ""

    async def _load_prompt(
        self, _family: Any, _persona: Any, *,
        investigation_id: Any = None, model_family: Any = None,
    ) -> Any:
        del investigation_id, model_family
        return SimpleNamespace(body="system prompt", version=None, canary_key=None)

    async def _fetch_tool_specs(
        self, *, target_kind: Any = None, primary_language: Any = None,
    ) -> dict[str, Any]:
        del target_kind, primary_language
        return {}

    def _build_user_prompt(self, **_kwargs: Any) -> str:
        return "user prompt"

    def _resolve_task_type(self, _persona: Any) -> str:
        return "scoring"


@pytest.mark.asyncio
@pytest.mark.usefixtures("test_db")
async def test_unsafe_structured_decision_never_reaches_cache_absorb_or_message(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    secret = "structured-cache-db-secret"
    decision = _tool_decision(
        "icuhub.generic_git.read_branch",
        {"nested": {"password": secret}},
    )
    runner = _UnsafeDecisionRunner(decision)
    store_response = AsyncMock()
    monkeypatch.setattr(turn_runner_module, "store_response", store_response)

    async def no_personal_specs() -> list[Any]:
        return []

    async def task_type(value: str, *_args: Any, **_kwargs: Any) -> str:
        return value

    monkeypatch.setattr(turn_runner_module, "list_current_icuhub_tool_specs", no_personal_specs)
    monkeypatch.setattr(turn_runner_module, "resolve_effective_task_type", task_type)

    with pytest.raises(IcuHubSecretArgumentError) as excinfo:
        await runner.run_turn()

    store_response.assert_not_awaited()
    runner._engine.absorb.assert_not_called()
    runner._message_model.assert_not_called()
    assert secret not in str(excinfo.value)
    assert secret not in caplog.text
    assert all(secret not in json.dumps(prompt) for prompt in runner._engine.prompts)
