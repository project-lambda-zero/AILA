"""D301: launch, progress, and stop writes materialize fuzz infrastructure cost."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from sqlmodel import select

from aila.modules.vr.contracts.fuzz import (
    CampaignStatus,
    FuzzEngineId,
    FuzzStrategyId,
    VRFuzzCampaignCreate,
    VRFuzzCampaignPatch,
)
from aila.modules.vr.db_models import (
    VRFuzzCampaignRecord,
    VRInvestigationRecord,
    VRTargetRecord,
    VRWorkspaceRecord,
)
from aila.modules.vr.services import fuzz_service
from aila.modules.vr.services.fuzz_service import FuzzCampaignService
from aila.platform.uow import UnitOfWork
from aila.storage.db_models import ManagedSystemRecord

NOW = datetime(2026, 1, 2, 12, 0, tzinfo=UTC)


async def _seed_investigation() -> tuple[str, str, str]:
    slug = uuid4().hex[:10]
    workspace_id = f"ws-fuzz-cost-{slug}"
    target_id = f"tgt-fuzz-cost-{slug}"
    investigation_id = f"inv-fuzz-cost-{slug}"
    async with UnitOfWork() as uow:
        uow.session.add(VRWorkspaceRecord(
            id=workspace_id, slug=workspace_id, name="fuzz cost",
        ))
        await uow.session.flush()
        uow.session.add(VRTargetRecord(
            id=target_id,
            workspace_id=workspace_id,
            display_name="fuzz cost target",
            kind="native_binary",
            primary_language="c",
        ))
        await uow.session.flush()
        uow.session.add(VRInvestigationRecord(
            id=investigation_id,
            target_id=target_id,
            title="fuzz cost investigation",
            cost_budget_usd=100.0,
        ))
        await uow.session.commit()
    return workspace_id, target_id, investigation_id


async def _create_campaign(
    workspace_id: str,
    target_id: str,
    investigation_id: str,
    *,
    system_id: int | None = None,
) -> str:
    summary = await FuzzCampaignService().create_campaign(
        VRFuzzCampaignCreate(
            target_id=target_id,
            workspace_id=workspace_id,
            name=f"fuzz-cost-{uuid4().hex[:8]}",
            engine_id=FuzzEngineId.LIBFUZZER,
            strategy_id=FuzzStrategyId.COVERAGE_GUIDED,
            engine_config={"target_binary": "/opt/harness"},
            analysis_system_id=system_id,
            source_investigation_id=investigation_id,
        ),
        team_id=None,
    )
    return summary.id


async def _set_campaign_state(
    campaign_id: str,
    *,
    started_at: datetime | None,
    stopped_at: datetime | None = None,
    status: CampaignStatus = CampaignStatus.RUNNING,
) -> None:
    async with UnitOfWork() as uow:
        row = (await uow.session.exec(
            select(VRFuzzCampaignRecord).where(VRFuzzCampaignRecord.id == campaign_id),
        )).one()
        row.started_at = started_at
        row.stopped_at = stopped_at
        row.status = status.value
        await uow.session.commit()


async def _read_cost(investigation_id: str) -> tuple[float, float]:
    async with UnitOfWork() as uow:
        row = (await uow.session.exec(
            select(VRInvestigationRecord).where(
                VRInvestigationRecord.id == investigation_id,
            ),
        )).one()
        return row.fuzz_infra_cost_usd, row.cost_actual_usd


@pytest.fixture(autouse=True)
def _fixed_clock_and_rate(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(fuzz_service, "utc_now", lambda: NOW)
    monkeypatch.setattr(
        fuzz_service,
        "_resolve_fuzz_infra_cost_per_hour",
        AsyncMock(return_value=2.0),
    )


@pytest.mark.asyncio
async def test_launch_materializes_linked_campaign_time(
    test_db,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace_id, target_id, investigation_id = await _seed_investigation()
    async with UnitOfWork() as uow:
        system = ManagedSystemRecord(
            name=f"fuzz-cost-launch-{uuid4().hex[:8]}",
            host="10.0.0.8",
            username="analyst",
            port=22,
        )
        uow.session.add(system)
        await uow.session.commit()
        await uow.session.refresh(system)
        system_id = system.id
    campaign_id = await _create_campaign(
        workspace_id, target_id, investigation_id, system_id=system_id,
    )
    await _set_campaign_state(
        campaign_id,
        started_at=NOW - timedelta(hours=1),
        status=CampaignStatus.CREATED,
    )
    ssh = MagicMock()
    ssh.run_command = AsyncMock(return_value="4321")
    monkeypatch.setattr(fuzz_service, "SSHService", MagicMock(return_value=ssh))
    result = await FuzzCampaignService().launch_campaign(campaign_id)
    assert result["status"] == "launched"
    assert await _read_cost(investigation_id) == (2.0, 2.0)


@pytest.mark.asyncio
async def test_patch_recomputes_all_linked_campaigns_idempotently(test_db) -> None:
    workspace_id, target_id, investigation_id = await _seed_investigation()
    running_id = await _create_campaign(workspace_id, target_id, investigation_id)
    stopped_id = await _create_campaign(workspace_id, target_id, investigation_id)
    await _set_campaign_state(running_id, started_at=NOW - timedelta(hours=2))
    await _set_campaign_state(
        stopped_id,
        started_at=NOW - timedelta(hours=5),
        stopped_at=NOW - timedelta(hours=4),
        status=CampaignStatus.COMPLETED,
    )
    service = FuzzCampaignService()
    await service.patch_campaign(running_id, VRFuzzCampaignPatch(total_execs=10))
    # Two running hours plus one stopped hour at $2/hour.
    assert await _read_cost(investigation_id) == (6.0, 6.0)
    await service.patch_campaign(running_id, VRFuzzCampaignPatch(total_execs=11))
    assert await _read_cost(investigation_id) == (6.0, 6.0)


@pytest.mark.asyncio
async def test_stop_materializes_final_elapsed_time(test_db) -> None:
    workspace_id, target_id, investigation_id = await _seed_investigation()
    campaign_id = await _create_campaign(workspace_id, target_id, investigation_id)
    await _set_campaign_state(campaign_id, started_at=NOW - timedelta(hours=3))
    summary = await FuzzCampaignService().stop_campaign(campaign_id)
    assert summary.status == CampaignStatus.ABORTED
    assert await _read_cost(investigation_id) == (6.0, 6.0)
