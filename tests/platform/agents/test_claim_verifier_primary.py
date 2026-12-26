"""D297(d1): claim verification follows primary_outcome_id, not table age."""
from __future__ import annotations

import json

import pytest

from aila.modules.vr.agents.claim_verifier import ClaimVerifierAgent
from aila.modules.vr.db_models import (
    VRInvestigationBranchRecord,
    VRInvestigationOutcomeRecord,
    VRInvestigationRecord,
    VRTargetRecord,
    VRWorkspaceRecord,
)
from aila.platform.uow import UnitOfWork


@pytest.mark.asyncio
async def test_load_context_selects_primary_outcome_by_id(test_db) -> None:
    del test_db
    async with UnitOfWork() as uow:
        workspace = VRWorkspaceRecord(name="verifier", slug="verifier-primary")
        uow.session.add(workspace)
        await uow.session.flush()
        target = VRTargetRecord(
            workspace_id=workspace.id,
            display_name="target",
            kind="native_binary",
            mcp_handles_json=json.dumps({"audit_mcp_index_id": "index-1"}),
        )
        uow.session.add(target)
        await uow.session.flush()
        inv = VRInvestigationRecord(
            target_id=target.id,
            title="primary selection",
            kind="discovery",
            status="completed",
            strategy_family="vulnerability_research.discovery_research",
        )
        uow.session.add(inv)
        await uow.session.flush()
        branch = VRInvestigationBranchRecord(investigation_id=inv.id)
        uow.session.add(branch)
        await uow.session.flush()
        for outcome_id, answer in (
            ("ledger-discovery-oldest", "projection"),
            ("older-canonical", "older"),
            ("selected-primary", "selected"),
        ):
            uow.session.add(VRInvestigationOutcomeRecord(
                id=outcome_id,
                investigation_id=inv.id,
                branch_id=branch.id,
                outcome_kind="assessment_report",
                confidence="strong",
                payload_json=json.dumps({"answer": answer}),
            ))
        await uow.session.flush()
        inv.primary_outcome_id = "selected-primary"
        uow.session.add(inv)
        await uow.session.commit()
        investigation_id = inv.id

    loaded = await ClaimVerifierAgent(investigation_id)._load_context()
    assert loaded["status"] == "ok"
    assert loaded["canonical"].id == "selected-primary"
    assert loaded["canonical_payload"]["answer"] == "selected"
    assert loaded["index_id"] == "index-1"
