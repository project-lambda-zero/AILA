"""Regression coverage for D293/D300 recovery and unified execution caps."""
from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlmodel import select

from aila.modules.vr.db_models import (
    VRInvestigationBranchRecord,
    VRInvestigationMessageRecord,
    VRInvestigationOutcomeRecord,
    VRInvestigationRecord,
    VRTargetRecord,
    VRWorkspaceRecord,
)
from aila.platform.services.audit import AuditActor
from aila.platform.services.investigation_caps import (
    evaluate_investigation_caps,
)
from aila.platform.services.investigation_lifecycle import (
    CancelInvestigationError,
    PreparedSubmit,
    ReenqueueInvestigationError,
    cancel_investigation,
    merge_branch_recovery_state,
    pause_investigation,
    reenqueue_investigation,
)
from aila.platform.services.recovery_service import (
    PlatformRecoveryService,
    RecoveryBinding,
    RecoveryStrategy,
    StallBinding,
    StalledRecoveryClaim,
)
from aila.platform.tasks.models import TaskRecord, TaskStatus
from aila.platform.uow import UnitOfWork
from aila.storage.db_models import WorkflowRunRecord, WorkflowStateCursor

pytestmark = pytest.mark.asyncio


async def _seed_inv(status: str = "running", **overrides: object) -> str:
    async with UnitOfWork() as uow:
        slug = uuid4().hex
        workspace = VRWorkspaceRecord(
            name=f"recovery-{slug}", slug=f"recovery-{slug}",
            description="", theme="custom", team_id="admin",
        )
        uow.session.add(workspace)
        await uow.session.flush()
        target = VRTargetRecord(
            workspace_id=workspace.id, team_id="admin",
            display_name="recovery", kind="source_repo",
            descriptor_json=json.dumps({"repo_url": "https://example.invalid/x"}),
            primary_language="python", secondary_languages_json="[]",
            tags_json="[]", mcp_handles_json="{}", status="active",
            capability_profile_json="{}",
        )
        uow.session.add(target)
        await uow.session.flush()
        inv = VRInvestigationRecord(
            target_id=target.id,
            team_id="admin",
            kind="discovery",
            title="recovery regression",
            initial_question="test",
            status=status,
            auto_pilot=True,
            strategy_family="vulnerability_research.discovery_research",
            cost_budget_usd=50.0,
        )
        for key, value in overrides.items():
            setattr(inv, key, value)
        uow.session.add(inv)
        await uow.session.commit()
        await uow.session.refresh(inv)
        return inv.id


async def _seed_branch(
    inv_id: str, *, status: str = "active", turn_count: int = 0,
) -> str:
    async with UnitOfWork() as uow:
        branch = VRInvestigationBranchRecord(
            investigation_id=inv_id,
            status=status,
            persona_voice="halvar",
            turn_count=turn_count,
        )
        uow.session.add(branch)
        await uow.session.commit()
        await uow.session.refresh(branch)
        return branch.id


async def _seed_message(
    inv_id: str, branch_id: str, *, superseded_at: datetime | None = None,
) -> str:
    async with UnitOfWork() as uow:
        message = VRInvestigationMessageRecord(
            investigation_id=inv_id,
            branch_id=branch_id,
            sender_kind="engine",
            payload_kind="reasoning",
            payload_json="{}",
            superseded_at=superseded_at,
        )
        uow.session.add(message)
        await uow.session.commit()
        await uow.session.refresh(message)
        return message.id


async def _seed_task(inv_id: str, status: str) -> str:
    async with UnitOfWork() as uow:
        task = TaskRecord(
            track="vr",
            fn_path="aila.modules.vr.workflow.task.run_vr_investigate",
            fn_module="vr",
            status=status,
            user_id="system",
            group_id="test",
            team_id="admin",
            kwargs_json=json.dumps({"investigation_id": inv_id}),
            input_hash=uuid4().hex,
        )
        uow.session.add(task)
        await uow.session.commit()
        await uow.session.refresh(task)
        return task.id


async def _seed_cursor(
    run_id: str, inv_id: str, branch_id: str, state: str = "investigation_loop",
) -> None:
    async with UnitOfWork() as uow:
        uow.session.add(WorkflowRunRecord(
            id=run_id, query_text="test", action_id="vr", module_id="vr",
        ))
        uow.session.add(WorkflowStateCursor(
            run_id=run_id,
            current_state=state,
            state_input={},
            definition_id="test.v1",
            investigation_id=inv_id,
            branch_id=branch_id,
        ))
        await uow.session.commit()


async def test_branch_recovery_merge_never_moves_brakes_backwards() -> None:
    branch = VRInvestigationBranchRecord(
        investigation_id="inv", persona_voice="halvar",
        auto_continue_count=29,
        stagnation_count=3,
        stagnation_prev_signature="persisted",
        dispatch_visited_json='["research"]',
        index_wait_count=8,
        reserve_verify_attempt=1,
    )
    recovered = merge_branch_recovery_state(branch, {
        "investigation_id": "inv",
        "_auto_continue_count": 2,
        "_dispatch_visited": ["synthesis"],
    })
    assert recovered["_auto_continue_count"] == 29
    assert recovered["_stagnation_count"] == 3
    assert recovered["_stagnation_prev_signature"] == "persisted"
    assert recovered["_dispatch_visited"] == ["research", "synthesis"]
    assert recovered["_index_wait_count"] == 8
    assert recovered["_reserve_verify_attempt"] == 1


async def test_caps_share_live_population_and_absolute_lifetime(test_db) -> None:
    del test_db
    stamp = datetime.now(UTC)
    inv_id = await _seed_inv(first_started_at=stamp - timedelta(hours=4))
    active = await _seed_branch(inv_id, turn_count=1)
    paused = await _seed_branch(inv_id, status="paused", turn_count=1)
    completed = await _seed_branch(inv_id, status="completed", turn_count=99)
    abandoned = await _seed_branch(inv_id, status="abandoned", turn_count=99)
    await _seed_message(inv_id, active)
    await _seed_message(inv_id, paused, superseded_at=stamp)
    for branch_id in (completed, abandoned):
        await _seed_message(inv_id, branch_id)

    async with UnitOfWork() as uow:
        inv = await uow.session.get(VRInvestigationRecord, inv_id)
        decision = await evaluate_investigation_caps(
            uow.session,
            investigation=inv,
            branch_model=VRInvestigationBranchRecord,
            message_model=VRInvestigationMessageRecord,
            turn_cap=3,
            message_cap=2,
            wallclock_hours=0,
            now=stamp,
        )
        assert decision.reason is None
        assert decision.total_turns == 2
        assert decision.total_messages == 1

        await uow.session.flush()
        live_message = VRInvestigationMessageRecord(
            investigation_id=inv_id,
            branch_id=active,
            sender_kind="engine",
            payload_kind="reasoning",
            payload_json="{}",
        )
        uow.session.add(live_message)
        await uow.session.flush()
        decision = await evaluate_investigation_caps(
            uow.session,
            investigation=inv,
            branch_model=VRInvestigationBranchRecord,
            message_model=VRInvestigationMessageRecord,
            turn_cap=3,
            message_cap=2,
            wallclock_hours=0,
            now=stamp,
        )
        assert decision.reason == "investigation_message_cap:2/2"

        busy = await evaluate_investigation_caps(
            uow.session,
            investigation=inv,
            branch_model=VRInvestigationBranchRecord,
            message_model=VRInvestigationMessageRecord,
            turn_cap=30,
            message_cap=20,
            wallclock_hours=2,
            now=stamp,
        )
        assert busy.reason == "investigation_wall_clock:4.0h/2.0h"


async def test_caps_include_investigation_dollar_budget(test_db) -> None:
    del test_db
    inv_id = await _seed_inv(
        cost_actual_usd=50.0,
        first_started_at=datetime.now(UTC),
    )
    await _seed_branch(inv_id)
    async with UnitOfWork() as uow:
        inv = await uow.session.get(VRInvestigationRecord, inv_id)
        decision = await evaluate_investigation_caps(
            uow.session,
            investigation=inv,
            branch_model=VRInvestigationBranchRecord,
            message_model=VRInvestigationMessageRecord,
            turn_cap=100,
            message_cap=100,
            wallclock_hours=100,
        )
    assert decision.reason == "investigation_cost_budget"


async def test_cancel_is_atomic_and_preserves_evidence(test_db) -> None:
    del test_db
    inv_id = await _seed_inv()
    active = await _seed_branch(inv_id)
    completed = await _seed_branch(inv_id, status="completed")
    queued = await _seed_task(inv_id, TaskStatus.QUEUED.value)
    running = await _seed_task(inv_id, TaskStatus.RUNNING.value)
    waiting = await _seed_task(inv_id, TaskStatus.WAITING.value)
    done = await _seed_task(inv_id, TaskStatus.DONE.value)
    await _seed_cursor(running, inv_id, active)
    message_id = await _seed_message(inv_id, active)
    async with UnitOfWork() as uow:
        outcome = VRInvestigationOutcomeRecord(
            investigation_id=inv_id,
            branch_id=active,
            outcome_kind="assessment_report",
            payload_json='{"verdict":"evidence retained"}',
            confidence="strong",
            state="draft",
        )
        uow.session.add(outcome)
        await uow.session.commit()
        await uow.session.refresh(outcome)
        outcome_id = outcome.id

    with patch(
        "aila.platform.services.investigation_lifecycle."
        "purge_arq_jobs_for_investigation",
        new=AsyncMock(return_value={}),
    ), patch(
        "aila.platform.services.investigation_lifecycle.cancel_for_investigation",
    ):
        summary = await cancel_investigation(
            inv_id,
            inv_model=VRInvestigationRecord,
            branch_model=VRInvestigationBranchRecord,
            branch_table="vr_investigation_branches",
            track="vr",
            actor=AuditActor(stage="vr", user_id="operator", team_id="admin"),
        )
        repeated = await cancel_investigation(
            inv_id,
            inv_model=VRInvestigationRecord,
            branch_model=VRInvestigationBranchRecord,
            branch_table="vr_investigation_branches",
            track="vr",
            actor=AuditActor(stage="vr", user_id="operator", team_id="admin"),
        )

    assert summary["action"] == "cancelled"
    assert summary["cancelled_tasks"] == 3
    assert summary["abandoned_branches"] == 1
    assert summary["abandoned_cursors"] == 1
    assert repeated["action"] == "already_cancelled"
    async with UnitOfWork() as uow:
        inv = await uow.session.get(VRInvestigationRecord, inv_id)
        active_row = await uow.session.get(VRInvestigationBranchRecord, active)
        completed_row = await uow.session.get(VRInvestigationBranchRecord, completed)
        message = await uow.session.get(VRInvestigationMessageRecord, message_id)
        outcome = await uow.session.get(VRInvestigationOutcomeRecord, outcome_id)
        cursor = await uow.session.get(WorkflowStateCursor, running)
        statuses = {
            task_id: (await uow.session.get(TaskRecord, task_id)).status
            for task_id in (queued, running, waiting, done)
        }
    assert inv.status == "cancelled"
    assert active_row.status == "abandoned"
    assert active_row.closed_reason == "operator_cancelled"
    assert completed_row.status == "completed"
    assert cursor.current_state == "__cancelled__"
    assert statuses == {
        queued: "cancelled", running: "cancelled", waiting: "cancelled", done: "done",
    }
    assert message.superseded_at is None
    assert outcome.state == "draft"
    assert outcome.superseded_at is None
    assert outcome.payload_json == '{"verdict":"evidence retained"}'


async def test_cancel_refuses_to_override_other_terminal_state(test_db) -> None:
    del test_db
    inv_id = await _seed_inv(status="completed")
    with pytest.raises(CancelInvestigationError):
        await cancel_investigation(
            inv_id,
            inv_model=VRInvestigationRecord,
            branch_model=VRInvestigationBranchRecord,
            branch_table="vr_investigation_branches",
            track="vr",
            actor=AuditActor(stage="vr", user_id="operator", team_id="admin"),
        )


async def test_branchless_running_queued_ghost_is_reconciled(test_db) -> None:
    del test_db
    ghost_id = await _seed_inv()
    legitimate_created = await _seed_inv(status="created")
    ghost_task = await _seed_task(ghost_id, TaskStatus.QUEUED.value)
    created_task = await _seed_task(legitimate_created, TaskStatus.QUEUED.value)
    async with UnitOfWork() as uow:
        await uow.session.exec(text(
            "UPDATE vr_investigations SET updated_at = NOW() - INTERVAL '30 minutes' "
            "WHERE id = ANY(:ids)"
        ).bindparams(ids=[ghost_id, legitimate_created]))
        await uow.session.commit()

    calls: list[tuple[str, str, str | None, str | None]] = []

    async def submit(
        kind: str, inv_id: str, branch_id: str | None, team_id: str | None,
    ) -> None:
        calls.append((kind, inv_id, branch_id, team_id))

    binding = RecoveryBinding(
        investigations_table="vr_investigations",
        stall=StallBinding(
            submit_fn=submit,
            sweepable_kinds=("discovery",),
            env_prefix="TEST_RECOVERY",
            branches_table="vr_investigation_branches",
            idle_minutes=15,
            rate_per_tick=5,
        ),
    )
    result = await PlatformRecoveryService.sweep(
        binding=binding, only_strategy=RecoveryStrategy.STALL_REENQUEUE,
    )

    assert result.stall.enqueued == 1
    assert calls == [("discovery", ghost_id, None, "admin")]
    async with UnitOfWork() as uow:
        ghost = await uow.session.get(VRInvestigationRecord, ghost_id)
        created = await uow.session.get(VRInvestigationRecord, legitimate_created)
        old_ghost_task = await uow.session.get(TaskRecord, ghost_task)
        untouched_created_task = await uow.session.get(TaskRecord, created_task)
    assert ghost.status == "created"
    assert old_ghost_task.status == "cancelled"
    assert created.status == "created"
    assert untouched_created_task.status == "queued"


async def test_stalled_recovery_gives_up_permanently(test_db) -> None:
    del test_db
    inv_id = await _seed_inv(status="stalled")
    branch_id = await _seed_branch(inv_id)
    run_id = str(uuid4())
    await _seed_cursor(run_id, inv_id, branch_id)

    for expected_count in (1, 2):
        claim = await PlatformRecoveryService.try_stalled_status_flip(
            investigations_table="vr_investigations",
            branches_table="vr_investigation_branches",
            inv_id=inv_id,
            max_attempts=2,
        )
        assert claim is StalledRecoveryClaim.CLAIMED
        async with UnitOfWork() as uow:
            inv = await uow.session.get(VRInvestigationRecord, inv_id)
            assert inv.recovery_attempt_count == expected_count
            inv.status = "stalled"
            uow.session.add(inv)
            await uow.session.commit()

    claim = await PlatformRecoveryService.try_stalled_status_flip(
        investigations_table="vr_investigations",
        branches_table="vr_investigation_branches",
        inv_id=inv_id,
        max_attempts=2,
    )
    assert claim is StalledRecoveryClaim.GIVEN_UP
    later = await PlatformRecoveryService.try_stalled_status_flip(
        investigations_table="vr_investigations",
        branches_table="vr_investigation_branches",
        inv_id=inv_id,
        max_attempts=2,
    )
    assert later is StalledRecoveryClaim.RACE
    async with UnitOfWork() as uow:
        inv = await uow.session.get(VRInvestigationRecord, inv_id)
        branch = await uow.session.get(VRInvestigationBranchRecord, branch_id)
        cursor = await uow.session.get(WorkflowStateCursor, run_id)
    assert inv.status == "failed"
    assert inv.recovery_attempt_count == 3
    assert branch.status == "abandoned"
    assert branch.closed_reason == "stalled_recovery_attempt_cap"
    assert cursor.current_state == "__failed__"


async def test_concurrent_stalled_claims_have_one_owner(test_db) -> None:
    del test_db
    inv_id = await _seed_inv(status="stalled")
    claims = await asyncio.gather(*[
        PlatformRecoveryService.try_stalled_status_flip(
            investigations_table="vr_investigations",
            branches_table="vr_investigation_branches",
            inv_id=inv_id,
        )
        for _ in range(6)
    ])
    assert claims.count(StalledRecoveryClaim.CLAIMED) == 1
    assert claims.count(StalledRecoveryClaim.RACE) == 5
    async with UnitOfWork() as uow:
        inv = await uow.session.get(VRInvestigationRecord, inv_id)
    assert inv.recovery_attempt_count == 1
    assert inv.status == "running"


async def test_pause_between_prepare_and_reenqueue_wins(test_db) -> None:
    del test_db
    inv_id = await _seed_inv()
    branch_id = await _seed_branch(inv_id)
    run_id = str(uuid4())
    await _seed_cursor(run_id, inv_id, branch_id)
    sends: list[str] = []

    async def prepare(inv_id: str, branch_id: str | None) -> PreparedSubmit:
        del branch_id
        await pause_investigation(
            inv_id,
            inv_model=VRInvestigationRecord,
            branch_model=VRInvestigationBranchRecord,
            branch_table="vr_investigation_branches",
            track="vr",
            pause_reason="operator",
            actor=AuditActor(stage="vr", user_id="operator", team_id="admin"),
        )

        async def send() -> None:
            sends.append(inv_id)

        return send

    with patch(
        "aila.platform.services.investigation_lifecycle."
        "purge_arq_jobs_for_investigation",
        new=AsyncMock(return_value={}),
    ), patch(
        "aila.platform.services.investigation_lifecycle.cancel_for_investigation",
    ):
        with pytest.raises(ReenqueueInvestigationError):
            await reenqueue_investigation(
                inv_id,
                inv_model=VRInvestigationRecord,
                fn_path_pattern="%run_vr_investigate%",
                prepare_submit=prepare,
                allowed_prior_statuses=("running",),
            )

    assert sends == []
    async with UnitOfWork() as uow:
        inv = await uow.session.get(VRInvestigationRecord, inv_id)
        cursor = await uow.session.get(WorkflowStateCursor, run_id)
    assert inv.status == "paused"
    assert cursor.current_state == "__paused__"
    assert cursor.archived_state == "investigation_loop"
