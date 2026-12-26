"""Ownership races for TaskQueue.same-job checkpoint resumption."""
from __future__ import annotations

import asyncio
import json
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
from sqlmodel import select

from aila.modules.vr.db_models import (
    VRInvestigationBranchRecord,
    VRInvestigationRecord,
    VRTargetRecord,
    VRWorkspaceRecord,
)
from aila.platform.services.audit import AuditActor
from aila.platform.services.investigation_lifecycle import cancel_investigation
from aila.platform.tasks.models import TaskRecord, TaskStatus
from aila.platform.tasks.queue import requeue_same_job_id
from aila.platform.uow import UnitOfWork
from aila.storage.db_models import WorkflowRunRecord, WorkflowStateCursor

pytestmark = pytest.mark.asyncio


def _redis(*, lock_present: bool = False) -> MagicMock:
    client = MagicMock()
    client.exists = AsyncMock(return_value=int(lock_present))
    client.delete = AsyncMock(return_value=1)
    client.aclose = AsyncMock()
    return client


async def _seed_run(*, status: str = "running") -> tuple[str, str]:
    inv_id = str(uuid4())
    task_id = str(uuid4())
    async with UnitOfWork() as uow:
        slug = uuid4().hex
        workspace = VRWorkspaceRecord(
            name=slug, slug=slug, description="", theme="custom", team_id="admin",
        )
        uow.session.add(workspace)
        await uow.session.flush()
        target = VRTargetRecord(
            workspace_id=workspace.id, team_id="admin", display_name=slug,
            kind="source_repo", descriptor_json="{}",
            primary_language="python", secondary_languages_json="[]",
            tags_json="[]", mcp_handles_json="{}", status="active",
            capability_profile_json="{}",
        )
        uow.session.add(target)
        await uow.session.flush()
        inv = VRInvestigationRecord(
            id=inv_id,
            target_id=target.id,
            team_id="admin",
            kind="discovery",
            title="resume race",
            initial_question="test",
            status="running",
            auto_pilot=True,
            strategy_family="vulnerability_research.discovery_research",
            cost_budget_usd=50.0,
        )
        branch = VRInvestigationBranchRecord(
            investigation_id=inv_id, status="active", persona_voice="halvar",
        )
        task = TaskRecord(
            id=task_id,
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
        run = WorkflowRunRecord(
            id=task_id, query_text="test", action_id="vr", module_id="vr",
        )
        cursor = WorkflowStateCursor(
            run_id=task_id,
            current_state="investigation_loop",
            state_input={},
            definition_id="test.v1",
            investigation_id=inv_id,
            branch_id=branch.id,
        )
        uow.session.add(inv)
        await uow.session.flush()
        for row in (branch, task, run, cursor):
            uow.session.add(row)
        await uow.session.commit()
    return inv_id, task_id


async def test_concurrent_same_job_resumes_have_one_owner(test_db) -> None:
    del test_db
    _, task_id = await _seed_run()
    entered = asyncio.Event()
    release = asyncio.Event()
    enqueue_calls = 0

    async def enqueue(**_kwargs: object) -> bool:
        nonlocal enqueue_calls
        enqueue_calls += 1
        entered.set()
        await release.wait()
        return True

    redis = _redis()
    with patch("aila.platform.tasks.queue._env_redis_url", return_value="redis://test"), patch(
        "aila.platform.tasks.queue.aioredis.Redis.from_url", return_value=redis,
    ), patch("aila.platform.tasks.queue._enqueue_arq_job", new=enqueue):
        first = asyncio.create_task(requeue_same_job_id(task_id, track="vr"))
        await entered.wait()
        second = asyncio.create_task(requeue_same_job_id(task_id, track="vr"))
        release.set()
        outcomes = await asyncio.gather(first, second)

    assert sorted(outcomes) == [False, True]
    assert enqueue_calls == 1
    async with UnitOfWork() as uow:
        task = await uow.session.get(TaskRecord, task_id)
        cursor = await uow.session.get(WorkflowStateCursor, task_id)
    assert task.status == "queued"
    assert cursor.current_state == "investigation_loop"


async def test_cancel_waits_for_inflight_resume_then_cancels_it(test_db) -> None:
    del test_db
    inv_id, task_id = await _seed_run()
    entered = asyncio.Event()
    release = asyncio.Event()

    async def enqueue(**_kwargs: object) -> bool:
        entered.set()
        await release.wait()
        return True

    with patch("aila.platform.tasks.queue._env_redis_url", return_value="redis://test"), patch(
        "aila.platform.tasks.queue.aioredis.Redis.from_url", return_value=_redis(),
    ), patch("aila.platform.tasks.queue._enqueue_arq_job", new=enqueue), patch(
        "aila.platform.services.investigation_lifecycle."
        "purge_arq_jobs_for_investigation",
        new=AsyncMock(return_value={}),
    ), patch(
        "aila.platform.services.investigation_lifecycle.cancel_for_investigation",
    ):
        resumed = asyncio.create_task(requeue_same_job_id(task_id, track="vr"))
        await entered.wait()
        cancelled = asyncio.create_task(cancel_investigation(
            inv_id,
            inv_model=VRInvestigationRecord,
            branch_model=VRInvestigationBranchRecord,
            branch_table="vr_investigation_branches",
            track="vr",
            actor=AuditActor(stage="vr", user_id="operator", team_id="admin"),
        ))
        release.set()
        resume_result, cancel_summary = await asyncio.gather(resumed, cancelled)

    assert resume_result is True
    assert cancel_summary["inv_status"] == "cancelled"
    async with UnitOfWork() as uow:
        inv = await uow.session.get(VRInvestigationRecord, inv_id)
        task = await uow.session.get(TaskRecord, task_id)
        cursor = await uow.session.get(WorkflowStateCursor, task_id)
        branch = (await uow.session.exec(
            select(VRInvestigationBranchRecord).where(
                VRInvestigationBranchRecord.investigation_id == inv_id,
            ),
        )).first()
    assert inv.status == "cancelled"
    assert task.status == "cancelled"
    assert cursor.current_state == "__cancelled__"
    assert branch.status == "abandoned"


async def test_cancelled_checkpoint_cannot_resume(test_db) -> None:
    del test_db
    inv_id, task_id = await _seed_run()
    with patch(
        "aila.platform.services.investigation_lifecycle."
        "purge_arq_jobs_for_investigation",
        new=AsyncMock(return_value={}),
    ), patch(
        "aila.platform.services.investigation_lifecycle.cancel_for_investigation",
    ):
        await cancel_investigation(
            inv_id,
            inv_model=VRInvestigationRecord,
            branch_model=VRInvestigationBranchRecord,
            branch_table="vr_investigation_branches",
            track="vr",
            actor=AuditActor(stage="vr", user_id="operator", team_id="admin"),
        )

    enqueue = AsyncMock(return_value=True)
    with patch("aila.platform.tasks.queue._env_redis_url", return_value="redis://test"), patch(
        "aila.platform.tasks.queue.aioredis.Redis.from_url", return_value=_redis(),
    ), patch("aila.platform.tasks.queue._enqueue_arq_job", new=enqueue):
        resumed = await requeue_same_job_id(task_id, track="vr")
    assert resumed is False
    enqueue.assert_not_awaited()


async def test_present_lock_is_never_deleted_by_same_job_resume(test_db) -> None:
    del test_db
    _, task_id = await _seed_run()
    redis = _redis(lock_present=True)
    enqueue = AsyncMock(return_value=True)
    with patch("aila.platform.tasks.queue._env_redis_url", return_value="redis://test"), patch(
        "aila.platform.tasks.queue.aioredis.Redis.from_url", return_value=redis,
    ), patch("aila.platform.tasks.queue._enqueue_arq_job", new=enqueue):
        resumed = await requeue_same_job_id(task_id, track="vr")
    assert resumed is False
    redis.delete.assert_not_awaited()
    enqueue.assert_not_awaited()
    async with UnitOfWork() as uow:
        task = await uow.session.get(TaskRecord, task_id)
    assert task.status == TaskStatus.RUNNING.value
