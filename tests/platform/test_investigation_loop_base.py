"""Platform investigation loop state factory (RFC-02 Phase 4b).

Exercises ``state_investigation_loop`` through VR record models with stub
researcher / executor bindings so the platform turn loop (liveness poll,
run_turn, tool dispatch, terminal / cap handling) is verified in
isolation.
"""
from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest
from sqlmodel import select

from aila.modules.vr.db_models import (
    VRInvestigationBranchRecord,
    VRInvestigationMessageRecord,
    VRInvestigationRecord,
    VRTargetRecord,
    VRWorkspaceRecord,
)
from aila.platform.contracts.enums import InvestigationPauseReason, InvestigationStatus
from aila.platform.uow import UnitOfWork
from aila.platform.workflows.investigation_loop_base import (
    state_investigation_loop,
)
from aila.platform.workflows.investigation_setup_base import (
    InvestigationStateBindings,
    InvestigationStateHooks,
)


class _StubError(Exception):
    pass


def _result(
    turn: int,
    action: str,
    terminal: bool,
    outcome_id: str | None = None,
    command: str | None = None,
    confidence: str | None = None,
    *,
    reasoning: str = "",
    answer: str | None = None,
    payload: dict[str, Any] | None = None,
    review_outcome_id: str | None = None,
):
    return SimpleNamespace(
        turn=turn,
        decision=SimpleNamespace(
            action=action,
            command=command,
            confidence=confidence,
            reasoning=reasoning,
            answer=answer,
            payload=payload or {},
            review_outcome_id=review_outcome_id,
            review_vote=None,
            review_comment=None,
            script_content=None,
            recall_keys=None,
        ),
        terminal=terminal,
        outcome_id=outcome_id,
    )


class _StubResearcher:
    def __init__(self, results: list[Any]) -> None:
        self._it = iter(results)

    async def run_turn(self):
        return next(self._it)


class _StubExecutor:
    def __init__(self) -> None:
        self.calls: list[dict] = []

    async def execute(self, **kwargs: object):
        self.calls.append(kwargs)
        return SimpleNamespace(server_id="s", tool_name="t", success=True)


async def _reader(n: int) -> int:
    return n


def _handler(researcher: Any, executor: Any):
    bindings = InvestigationStateBindings(
        inv_model=VRInvestigationRecord,
        branch_model=VRInvestigationBranchRecord,
        researcher_factory=lambda *a: researcher,
        executor_factory=lambda: executor,
        max_turns_reader=lambda: _reader(5),
        researcher_error=_StubError,
        track="vr",
        branch_table="vr_investigation_branches",
    )
    return state_investigation_loop(bindings, InvestigationStateHooks())


async def _seed(
    status: InvestigationStatus, branch_status: str = "active", *, auto_pilot: bool = False,
) -> tuple[str, str]:
    suffix = uuid4().hex[:8]
    team_id = f"admin-{suffix}"
    async with UnitOfWork() as uow:
        ws = VRWorkspaceRecord(name=f"lb-{suffix}", slug=f"lb-{suffix}", description="",
                               theme="custom", team_id=team_id)
        uow.session.add(ws)
        await uow.session.flush()
        tgt = VRTargetRecord(
            workspace_id=ws.id, team_id=team_id, display_name="t",
            kind="android_apk",
            descriptor_json=json.dumps({"apk_path": "/tmp/x.apk"}),  # noqa: S108
            primary_language=None, secondary_languages_json="[]",
            tags_json="[]", mcp_handles_json="{}", status="active",
            capability_profile_json="{}",
        )
        uow.session.add(tgt)
        await uow.session.flush()
        inv = VRInvestigationRecord(
            target_id=tgt.id, team_id=team_id, kind="variant_hunt", title="t",
            initial_question="q", status=status.value, auto_pilot=auto_pilot,
            strategy_family="vulnerability_research.variant_hunt",
            cost_budget_usd=50.0,
        )
        uow.session.add(inv)
        await uow.session.flush()
        br = VRInvestigationBranchRecord(
            investigation_id=inv.id, status=branch_status, turn_count=0,
            fork_reason="primary", persona_voice="halvar",
        )
        uow.session.add(br)
        await uow.session.commit()
        return inv.id, br.id


@pytest.mark.usefixtures("test_db")
async def test_terminal_submit_exits() -> None:
    inv_id, br_id = await _seed(InvestigationStatus.RUNNING)
    researcher = _StubResearcher([_result(1, "reason", terminal=True, outcome_id="o1")])
    handler = _handler(researcher, _StubExecutor())

    result = await handler(
        {"investigation_id": inv_id, "branch_id": br_id, "max_turns": 5},
        SimpleNamespace(llm_client=None),
    )

    assert result.next_state == "investigation_emit"
    assert result.output["exit_reason"] == "terminal_submit"
    assert result.output["outcome_id"] == "o1"


@pytest.mark.usefixtures("test_db")
async def test_max_turns_cap() -> None:
    inv_id, br_id = await _seed(InvestigationStatus.RUNNING)
    researcher = _StubResearcher([
        _result(i, "reason", terminal=False, reasoning=f"distinct analysis {i}")
        for i in range(1, 4)
    ])
    handler = _handler(researcher, _StubExecutor())

    result = await handler(
        {"investigation_id": inv_id, "branch_id": br_id, "max_turns": 3},
        SimpleNamespace(llm_client=None),
    )

    assert result.next_state == "investigation_emit"
    assert result.output["exit_reason"] == "max_turns"
    assert result.output["last_turn_idx"] == 3


@pytest.mark.usefixtures("test_db")
async def test_paused_investigation_exits_before_turn() -> None:
    inv_id, br_id = await _seed(InvestigationStatus.PAUSED)
    researcher = _StubResearcher([_result(1, "reason", terminal=True)])
    handler = _handler(researcher, _StubExecutor())

    result = await handler(
        {"investigation_id": inv_id, "branch_id": br_id, "max_turns": 5},
        SimpleNamespace(llm_client=None),
    )

    assert result.next_state == "investigation_emit"
    assert result.output["exit_reason"].startswith("inv_status_flipped")


@pytest.mark.usefixtures("test_db")
async def test_tool_run_dispatches_to_executor() -> None:
    inv_id, br_id = await _seed(InvestigationStatus.RUNNING)
    researcher = _StubResearcher([
        _result(1, "tool_run", terminal=False, command="ida.decompile main"),
        _result(2, "reason", terminal=True, outcome_id="o2"),
    ])
    executor = _StubExecutor()
    handler = _handler(researcher, executor)

    result = await handler(
        {"investigation_id": inv_id, "branch_id": br_id, "max_turns": 5},
        SimpleNamespace(llm_client=None),
    )

    assert result.output["exit_reason"] == "terminal_submit"
    assert len(executor.calls) == 1
    assert executor.calls[0]["command_raw"] == "ida.decompile main"


async def _investigation_state(inv_id: str) -> tuple[str, str | None]:
    async with UnitOfWork() as uow:
        inv = (await uow.session.exec(
            select(VRInvestigationRecord).where(VRInvestigationRecord.id == inv_id)
        )).first()
        return inv.status, inv.pause_reason


@pytest.mark.usefixtures("test_db")
async def test_unknown_confidence_pauses_when_auto_pilot_off() -> None:
    inv_id, br_id = await _seed(InvestigationStatus.RUNNING, auto_pilot=False)
    researcher = _StubResearcher([
        _result(1, "reason", terminal=False, confidence="unknown"),
        _result(2, "reason", terminal=True, outcome_id="o1"),
    ])
    executor = _StubExecutor()
    handler = _handler(researcher, executor)

    result = await handler(
        {"investigation_id": inv_id, "branch_id": br_id, "max_turns": 5},
        SimpleNamespace(llm_client=None),
    )

    assert result.next_state == "investigation_emit"
    assert result.output["exit_reason"].startswith("inv_status_flipped:")
    assert result.output["last_turn_idx"] == 1
    assert executor.calls == []
    status, pause_reason = await _investigation_state(inv_id)
    assert status == InvestigationStatus.PAUSED.value
    assert pause_reason == InvestigationPauseReason.LOW_CONFIDENCE.value


@pytest.mark.usefixtures("test_db")
async def test_unknown_confidence_keeps_running_when_auto_pilot_on() -> None:
    inv_id, br_id = await _seed(InvestigationStatus.RUNNING, auto_pilot=True)
    researcher = _StubResearcher([
        _result(1, "reason", terminal=False, confidence="unknown"),
        _result(2, "reason", terminal=True, outcome_id="o1"),
    ])
    handler = _handler(researcher, _StubExecutor())

    result = await handler(
        {"investigation_id": inv_id, "branch_id": br_id, "max_turns": 5},
        SimpleNamespace(llm_client=None),
    )

    assert result.output["exit_reason"] == "terminal_submit"
    assert result.output["last_turn_idx"] == 2
    status, pause_reason = await _investigation_state(inv_id)
    assert status == InvestigationStatus.RUNNING.value
    assert pause_reason is None


@pytest.mark.usefixtures("test_db")
@pytest.mark.parametrize("confidence", [None, "medium"])
async def test_known_or_missing_confidence_does_not_pause(confidence: str | None) -> None:
    inv_id, br_id = await _seed(InvestigationStatus.RUNNING, auto_pilot=False)
    researcher = _StubResearcher([
        _result(1, "reason", terminal=False, confidence=confidence),
        _result(2, "reason", terminal=True, outcome_id="o1"),
    ])
    handler = _handler(researcher, _StubExecutor())

    result = await handler(
        {"investigation_id": inv_id, "branch_id": br_id, "max_turns": 5},
        SimpleNamespace(llm_client=None),
    )

    assert result.output["exit_reason"] == "terminal_submit"
    assert result.output["last_turn_idx"] == 2
    status, _ = await _investigation_state(inv_id)
    assert status == InvestigationStatus.RUNNING.value


@pytest.mark.usefixtures("test_db")
async def test_tool_run_unknown_confidence_dispatches_then_pauses() -> None:
    inv_id, br_id = await _seed(InvestigationStatus.RUNNING, auto_pilot=False)
    researcher = _StubResearcher([
        _result(1, "tool_run", terminal=False, command="ida.decompile main",
                confidence="unknown"),
    ])
    executor = _StubExecutor()
    handler = _handler(researcher, executor)

    result = await handler(
        {"investigation_id": inv_id, "branch_id": br_id, "max_turns": 5},
        SimpleNamespace(llm_client=None),
    )

    assert result.output["exit_reason"].startswith("inv_status_flipped:")
    assert len(executor.calls) == 1
    status, pause_reason = await _investigation_state(inv_id)
    assert status == InvestigationStatus.PAUSED.value
    assert pause_reason == InvestigationPauseReason.LOW_CONFIDENCE.value


@pytest.mark.usefixtures("test_db")
async def test_low_confidence_pause_on_last_turn_keeps_paused_exit() -> None:
    inv_id, br_id = await _seed(InvestigationStatus.RUNNING, auto_pilot=False)
    researcher = _StubResearcher([
        _result(1, "reason", terminal=False, confidence="unknown"),
    ])
    handler = _handler(researcher, _StubExecutor())

    result = await handler(
        {"investigation_id": inv_id, "branch_id": br_id, "max_turns": 1},
        SimpleNamespace(llm_client=None),
    )

    assert result.output["exit_reason"].startswith("inv_status_flipped:")
    status, _ = await _investigation_state(inv_id)
    assert status == InvestigationStatus.PAUSED.value


class _StubDispatcher:
    """Fake ActionDispatcher that returns scripted outcomes in call order."""

    def __init__(self, outcomes: list[Any]) -> None:
        self._outcomes = list(outcomes)
        self.calls: list[dict] = []

    async def __call__(self, **kwargs: object):
        self.calls.append(kwargs)
        return self._outcomes.pop(0)


def _hard_blocked() -> SimpleNamespace:
    return SimpleNamespace(
        server_id="s", tool_name="t", success=False,
        error="HARD-BLOCKED: identical call already failed",
    )


def _dispatcher_handler(researcher: Any, dispatcher: Any):
    bindings = InvestigationStateBindings(
        inv_model=VRInvestigationRecord,
        branch_model=VRInvestigationBranchRecord,
        researcher_factory=lambda *a: researcher,
        action_dispatcher=dispatcher,
        max_turns_reader=lambda: _reader(5),
        researcher_error=_StubError,
        track="vr",
        branch_table="vr_investigation_branches",
    )
    return state_investigation_loop(bindings, InvestigationStateHooks())


@pytest.mark.usefixtures("test_db")
async def test_dispatcher_none_turn_resets_hard_block_streak() -> None:
    inv_id, br_id = await _seed(InvestigationStatus.RUNNING)
    tool_runs = [
        json.dumps({"tool": "x", "args": {"attempt": attempt}})
        for attempt in range(4)
    ]
    researcher = _StubResearcher([
        _result(1, "tool_run", terminal=False, command=tool_runs[0]),
        _result(2, "tool_run", terminal=False, command=tool_runs[1]),
        _result(3, "reason", terminal=False, reasoning="new evidence review"),
        _result(4, "tool_run", terminal=False, command=tool_runs[2]),
        _result(5, "tool_run", terminal=False, command=tool_runs[3]),
        _result(6, "reason", terminal=True, outcome_id="o6"),
    ])
    dispatcher = _StubDispatcher([_hard_blocked(), _hard_blocked(), None,
                                  _hard_blocked(), _hard_blocked()])
    handler = _dispatcher_handler(researcher, dispatcher)

    result = await handler(
        {"investigation_id": inv_id, "branch_id": br_id, "max_turns": 10},
        SimpleNamespace(llm_client=None),
    )

    assert result.output["exit_reason"] == "terminal_submit"
    assert result.output["last_turn_idx"] == 6
    assert [call["at_turn"] for call in dispatcher.calls] == [1, 2, 3, 4, 5]


@pytest.mark.usefixtures("test_db")
async def test_consecutive_hard_blocks_from_dispatcher_exit_loop() -> None:
    inv_id, br_id = await _seed(InvestigationStatus.RUNNING)
    researcher = _StubResearcher([
        _result(i, "tool_run", terminal=False, command='{"tool": "x", "args": {}}')
        for i in range(1, 6)
    ])
    dispatcher = _StubDispatcher([_hard_blocked() for _ in range(5)])
    handler = _dispatcher_handler(researcher, dispatcher)

    result = await handler(
        {"investigation_id": inv_id, "branch_id": br_id, "max_turns": 10},
        SimpleNamespace(llm_client=None),
    )

    assert result.output["exit_reason"] == "tool_loop_blocked"
    assert result.output["last_turn_idx"] == 3
    assert len(dispatcher.calls) == 3


@pytest.mark.usefixtures("test_db")
async def test_repeated_nonterminal_decision_exits_idle_loop() -> None:
    inv_id, br_id = await _seed(InvestigationStatus.RUNNING, auto_pilot=True)
    researcher = _StubResearcher([
        _result(
            turn,
            "reason",
            terminal=False,
            reasoning="the same unresolved plan",
            payload={"_draft_pending_gate_reject_count": turn},
        )
        for turn in range(1, 4)
    ])

    result = await _handler(researcher, _StubExecutor())(
        {"investigation_id": inv_id, "branch_id": br_id, "max_turns": 10},
        SimpleNamespace(llm_client=None),
    )

    assert result.output["exit_reason"] == "idle_loop"
    assert result.output["last_turn_idx"] == 3


@pytest.mark.usefixtures("test_db")
async def test_alternating_gate_noops_exit_idle_loop() -> None:
    inv_id, br_id = await _seed(InvestigationStatus.RUNNING, auto_pilot=True)
    researcher = _StubResearcher([
        _result(
            turn,
            "reason",
            terminal=False,
            reasoning=f"rephrased gate rationale {turn}",
            answer=(
                "draft pending gate"
                if turn % 2
                else "already voted gate"
            ),
            payload={
                "_loop_gate_no_op": True,
                (
                    "_draft_pending_gate_reject_count"
                    if turn % 2
                    else "_already_voted_gate_reject_count"
                ): turn,
            },
        )
        for turn in range(1, 6)
    ])

    result = await _handler(researcher, _StubExecutor())(
        {"investigation_id": inv_id, "branch_id": br_id, "max_turns": 10},
        SimpleNamespace(llm_client=None),
    )

    assert result.output["exit_reason"] == "idle_loop"
    assert result.output["last_turn_idx"] == 5


@pytest.mark.usefixtures("test_db")
async def test_gate_noops_do_not_reset_hard_block_streak() -> None:
    inv_id, br_id = await _seed(InvestigationStatus.RUNNING, auto_pilot=True)
    command = '{"tool": "x", "args": {}}'
    researcher = _StubResearcher([
        _result(1, "tool_run", terminal=False, command=command),
        _result(
            2, "reason", terminal=False, answer="gate no-op",
            payload={"_loop_gate_no_op": True},
        ),
        _result(3, "tool_run", terminal=False, command=command),
        _result(
            4, "reason", terminal=False, answer="another gate",
            payload={"_loop_gate_no_op": True},
        ),
        _result(5, "tool_run", terminal=False, command=command),
    ])
    dispatcher = _StubDispatcher([
        _hard_blocked(), None, _hard_blocked(), None, _hard_blocked(),
    ])

    result = await _dispatcher_handler(researcher, dispatcher)(
        {"investigation_id": inv_id, "branch_id": br_id, "max_turns": 10},
        SimpleNamespace(llm_client=None),
    )

    assert result.output["exit_reason"] == "tool_loop_blocked"
    assert result.output["last_turn_idx"] == 5
    assert len(dispatcher.calls) == 5


@pytest.mark.usefixtures("test_db")
async def test_investigation_turn_cap_stops_loop_before_llm_turn() -> None:
    inv_id, br_id = await _seed(InvestigationStatus.RUNNING, auto_pilot=True)
    async with UnitOfWork() as uow:
        branch = await uow.session.get(VRInvestigationBranchRecord, br_id)
        assert branch is not None
        branch.turn_count = 3
        uow.session.add(branch)
        await uow.session.commit()

    async def get_int(key: str) -> int:
        return {
            "investigation_turn_cap": 3,
            "investigation_message_cap": 1000,
        }[key]

    async def get_float(key: str) -> float:
        assert key == "investigation_wall_clock_hours"
        return 144.0

    bindings = InvestigationStateBindings(
        inv_model=VRInvestigationRecord,
        branch_model=VRInvestigationBranchRecord,
        message_model=VRInvestigationMessageRecord,
        researcher_factory=lambda *args: _StubResearcher([]),
        executor_factory=_StubExecutor,
        max_turns_reader=lambda: _reader(5),
        get_int=get_int,
        get_float=get_float,
        researcher_error=_StubError,
        track="vr",
        branch_table="vr_investigation_branches",
    )

    result = await state_investigation_loop(bindings, InvestigationStateHooks())(
        {"investigation_id": inv_id, "branch_id": br_id, "max_turns": 5},
        SimpleNamespace(llm_client=None),
    )

    assert result.output["exit_reason"] == "investigation_turn_cap:3/3"
    assert result.output["last_turn_idx"] == 0


@pytest.mark.parametrize(
    ("bind_executor", "bind_dispatcher"),
    [(True, True), (False, False)],
)
def test_loop_requires_exactly_one_action_binding(
    bind_executor: bool, bind_dispatcher: bool,
) -> None:
    bindings = InvestigationStateBindings(
        inv_model=VRInvestigationRecord,
        branch_model=VRInvestigationBranchRecord,
        researcher_factory=lambda *a: None,
        executor_factory=_StubExecutor if bind_executor else None,
        action_dispatcher=_StubDispatcher([]) if bind_dispatcher else None,
        max_turns_reader=lambda: _reader(5),
        researcher_error=_StubError,
        track="vr",
        branch_table="vr_investigation_branches",
    )

    with pytest.raises(ValueError):
        state_investigation_loop(bindings, InvestigationStateHooks())


def test_vr_loop_bindings_enable_shared_investigation_caps() -> None:
    from aila.modules.vr.workflow.states.investigation_loop import _LOOP_BINDINGS

    assert _LOOP_BINDINGS.message_model is VRInvestigationMessageRecord
    assert _LOOP_BINDINGS.get_int is not None
    assert _LOOP_BINDINGS.get_float is not None
