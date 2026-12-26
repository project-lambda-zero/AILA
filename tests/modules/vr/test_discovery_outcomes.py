from __future__ import annotations

import json
from typing import cast
from uuid import uuid4

import pytest
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from aila.modules.vr.agents.vuln_researcher import HonestVulnResearcher
from aila.modules.vr.db_models import (
    VRInvestigationBranchRecord,
    VRInvestigationOutcomeRecord,
    VRInvestigationOutcomeReviewRecord,
    VRInvestigationRecord,
    VRTargetRecord,
    VRWorkspaceRecord,
)
from aila.modules.vr.services.discovery_outcomes import (
    _json_object,
    _stored_evidence_refs,
    project_discovery_outcomes,
)
from aila.platform.contracts.reasoning import ReasoningCaseState, ReasoningTurnDecision
from aila.platform.services.ledger import InvestigationLedgerRecord, LedgerService
from aila.platform.uow import UnitOfWork


@pytest.mark.parametrize("raw", ["{", "[]"])
def test_projection_payload_rejects_malformed_json_and_wrong_container(
    raw: str,
) -> None:
    with pytest.raises(ValueError, match="ledger discovery 7"):
        _json_object(raw, source="ledger discovery 7")


@pytest.mark.parametrize("raw", ["[", "{}", '["ledger:1", 7]', '[""]'])
def test_stored_evidence_rejects_malformed_json_and_invalid_entries(
    raw: str,
) -> None:
    with pytest.raises(ValueError, match="outcome outcome-1"):
        _stored_evidence_refs(raw, source="outcome outcome-1")


async def _seed_investigation() -> tuple[str, str]:
    suffix = uuid4().hex[:8]
    async with UnitOfWork() as uow:
        workspace = VRWorkspaceRecord(
            team_id=f"team-{suffix}", name="W", slug=f"w-{suffix}",
        )
        uow.session.add(workspace)
        await uow.session.flush()
        target = VRTargetRecord(
            team_id=workspace.team_id,
            workspace_id=workspace.id,
            display_name="target",
            kind="native_binary",
        )
        uow.session.add(target)
        await uow.session.flush()
        investigation = VRInvestigationRecord(
            team_id=workspace.team_id, target_id=target.id, title="investigation",
        )
        uow.session.add(investigation)
        await uow.session.flush()
        branch = VRInvestigationBranchRecord(investigation_id=investigation.id)
        uow.session.add(branch)
        await uow.session.flush()
        result = (investigation.id, branch.id)
        await uow.session.commit()
    return result


async def _discovery(
    investigation_id: str,
    branch_id: str,
    payload: dict[str, object],
) -> int:
    return await LedgerService().append_general(
        investigation_id, branch_id, "discovery", payload,
    )


async def _outcomes(investigation_id: str) -> list[VRInvestigationOutcomeRecord]:
    async with UnitOfWork() as uow:
        session = cast(AsyncSession, uow.session)
        return list((await session.exec(
            select(VRInvestigationOutcomeRecord)
            .where(VRInvestigationOutcomeRecord.investigation_id == investigation_id)
            .order_by(VRInvestigationOutcomeRecord.id)
        )).all())


async def test_every_discovery_projects_once_without_active_hypothesis(test_db) -> None:
    del test_db
    investigation_id, branch_id = await _seed_investigation()
    first = await _discovery(investigation_id, branch_id, {
        "claim": "SQL injection in login", "source": "lateral_llm",
        "why_plausible": "The query concatenates request input.",
    })
    second = await _discovery(investigation_id, branch_id, {
        "title": "XSS in profile rendering", "source": "lateral_observation",
    })

    async with UnitOfWork() as uow:
        created = await project_discovery_outcomes(investigation_id, session=uow.session)
        assert await project_discovery_outcomes(investigation_id, session=uow.session) == []
        await uow.session.commit()

    assert created == [f"ledger-discovery-{first}", f"ledger-discovery-{second}"]
    outcomes = await _outcomes(investigation_id)
    assert [row.id for row in outcomes] == created
    for row in outcomes:
        payload = json.loads(row.payload_json)
        assert row.outcome_kind == "assessment_report"
        assert row.confidence == "unknown"
        assert row.state == "draft"
        assert row.dispatch_status == "pending"
        assert payload["review_state"] == "unverified"
        assert payload["ledger_discovery_id"] in {first, second}
    assert {json.loads(row.payload_json)["title"] for row in outcomes} == {
        "SQL injection in login", "XSS in profile rendering",
    }


async def test_only_explicit_confirmation_creates_direct_finding_draft(test_db) -> None:
    del test_db
    investigation_id, branch_id = await _seed_investigation()
    discovery_id = await _discovery(investigation_id, branch_id, {
        "claim": "Reachable overflow in decoder",
        "confirmed_by": "audit_mcp.read_function:src/decoder.c:88",
        "source": "taint_confirmed",
    })

    async with UnitOfWork() as uow:
        await project_discovery_outcomes(investigation_id, session=uow.session)
        await uow.session.commit()

    [row] = await _outcomes(investigation_id)
    payload = json.loads(row.payload_json)
    assert row.id == f"ledger-discovery-{discovery_id}"
    assert row.outcome_kind == "direct_finding"
    assert row.confidence == "strong"
    assert row.state == "draft"
    assert payload["review_state"] == "confirmed"
    assert json.loads(row.evidence_refs_json) == [
        "audit_mcp.read_function:src/decoder.c:88",
    ]


async def test_distinct_ledger_ids_with_same_content_merge_evidence(test_db) -> None:
    del test_db
    investigation_id, branch_id = await _seed_investigation()
    first = await _discovery(investigation_id, branch_id, {
        "claim": "No output encoding in profile rendering",
        "confirmed_by": "audit_mcp:read_function#profile-1",
        "source": "source_audit",
    })
    second = await _discovery(investigation_id, branch_id, {
        "claim": "No output encoding in profile rendering",
        "confirmed_by": "audit_mcp:read_function#profile-2",
        "source": "source_audit",
    })

    async with UnitOfWork() as uow:
        created = await project_discovery_outcomes(
            investigation_id, session=uow.session,
        )
        assert await project_discovery_outcomes(
            investigation_id, session=uow.session,
        ) == []
        await uow.session.commit()

    assert created == [f"ledger-discovery-{first}"]
    [row] = await _outcomes(investigation_id)
    assert row.content_signature is not None
    assert len(row.content_signature) == 64
    assert json.loads(row.evidence_refs_json) == [
        "audit_mcp:read_function#profile-1",
        "audit_mcp:read_function#profile-2",
    ]
    payload = json.loads(row.payload_json)
    assert payload["ledger_discovery_id"] == first
    assert payload["ledger_discovery_ids"] == [first, second]


async def test_repeated_negative_canonical_submits_settle_investigation(test_db) -> None:
    del test_db
    investigation_id, branch_id = await _seed_investigation()
    branch_ids = [branch_id]
    async with UnitOfWork() as uow:
        for _ in range(2):
            branch = VRInvestigationBranchRecord(investigation_id=investigation_id)
            uow.session.add(branch)
            await uow.session.flush()
            branch_ids.append(branch.id)
        await uow.session.commit()
    payload = {
        "answer": "No XSS was found in the profile renderer.",
        "evidence_refs": ["audit_mcp:read_function#profile-1"],
    }

    async with UnitOfWork() as uow:
        outcome_ids = [
            await HonestVulnResearcher._upsert_canonical_outcome(
                uow=uow,
                investigation_id=investigation_id,
                branch_id=submitting_branch_id,
                persona_voice="primary",
                new_outcome_kind="audit_memo",
                new_confidence="medium",
                new_payload=payload,
                at_turn=1,
                action="terminal_submit",
            )
            for submitting_branch_id in branch_ids
        ]
        await uow.session.commit()

    assert len(set(outcome_ids)) == 1
    [row] = await _outcomes(investigation_id)
    canonical = json.loads(row.payload_json)
    assert len(canonical["panel_contributions"]) == 3
    assert {
        contribution["branch_id"]
        for contribution in canonical["panel_contributions"]
    } == set(branch_ids)
    assert {
        contribution["content_signature"]
        for contribution in canonical["panel_contributions"]
    } == {row.content_signature}
    assert canonical["negative_settlement"] == {
        "state": "disproven",
        "reason": "repeated_negative_signature",
        "content_signature": row.content_signature,
        "repeat_count": 3,
    }
    assert canonical["verdict"] == "no_finding"
    assert [
        ref["ref"] for ref in json.loads(row.evidence_refs_json)
    ] == ["audit_mcp:read_function#profile-1"]
    async with UnitOfWork() as uow:
        investigation = await uow.session.get(VRInvestigationRecord, investigation_id)
        assert investigation is not None
        assert investigation.status == "completed"
        assert investigation.primary_outcome_id == row.id
        assert investigation.primary_outcome_polarity == "no_finding"
        assert investigation.stopped_at is not None


async def test_projection_does_not_stop_at_the_ledger_reader_default_limit(test_db) -> None:
    del test_db
    investigation_id, branch_id = await _seed_investigation()
    async with UnitOfWork() as uow:
        uow.session.add_all([
            InvestigationLedgerRecord(
                investigation_id=investigation_id,
                author_branch_id=branch_id,
                kind="discovery",
                payload_json=json.dumps({"claim": f"Candidate {index}"}),
            )
            for index in range(201)
        ])
        await uow.session.commit()
    async with UnitOfWork() as uow:
        created = await project_discovery_outcomes(investigation_id, session=uow.session)
        await uow.session.commit()
    assert len(created) == 201
    assert len(await _outcomes(investigation_id)) == 201


async def test_already_voted_gate_forces_through_after_bounded_rejections(test_db) -> None:
    del test_db
    investigation_id, branch_id = await _seed_investigation()
    async with UnitOfWork() as uow:
        outcome = VRInvestigationOutcomeRecord(
            investigation_id=investigation_id,
            branch_id=branch_id,
            outcome_kind="assessment_report",
            confidence="medium",
            payload_json=json.dumps({"answer": "Sibling statement"}),
        )
        uow.session.add(outcome)
        await uow.session.flush()
        outcome_id = outcome.id
        uow.session.add(VRInvestigationOutcomeReviewRecord(
            outcome_id=outcome_id,
            reviewer_branch_id=branch_id,
            reviewer_persona="primary",
            vote="approve",
            comment="verified previously",
        ))
        await uow.session.commit()

    researcher = HonestVulnResearcher(
        reasoning_engine=None,  # type: ignore[arg-type]
        investigation_id=investigation_id,
        branch_id=branch_id,
    )
    researcher._already_voted_reject_cap = 2
    case_state = ReasoningCaseState()
    decision = ReasoningTurnDecision(
        action="submit_outcome_review",
        reasoning="repeat the previously recorded review",
        review_outcome_id=outcome_id,
        review_vote="approve",
        review_comment="verified previously",
    )

    first = await researcher._maybe_reject_revote_when_already_voted(
        decision=decision, case_state=case_state, turn_number=1,
    )
    second = await researcher._maybe_reject_revote_when_already_voted(
        decision=decision, case_state=case_state, turn_number=2,
    )
    forced = await researcher._maybe_reject_revote_when_already_voted(
        decision=decision, case_state=case_state, turn_number=3,
    )

    assert [first.action, second.action] == ["tool_run", "tool_run"]
    assert not first.command
    assert not second.command
    assert first.payload["_already_voted_gate_reject_count"] == 1
    assert second.payload["_already_voted_gate_reject_count"] == 2
    assert forced is decision
    assert "_already_voted_reject_count" not in case_state.observables
    assert "_directive.already_voted_stop_reviewing" not in case_state.observables


async def test_terminal_submit_does_not_merge_into_a_projected_outcome(test_db) -> None:
    del test_db
    investigation_id, branch_id = await _seed_investigation()
    async with UnitOfWork() as uow:
        canonical = VRInvestigationOutcomeRecord(
            investigation_id=investigation_id,
            branch_id=branch_id,
            outcome_kind="assessment_report",
            confidence="medium",
            payload_json=json.dumps({"canonical": True, "answer": "Original"}),
        )
        uow.session.add(canonical)
        await uow.session.flush()
        canonical_id = canonical.id
        await uow.session.commit()
    discovery_id = await _discovery(investigation_id, branch_id, {"claim": "Ledger candidate"})

    async with UnitOfWork() as uow:
        await project_discovery_outcomes(investigation_id, session=uow.session)
        merged_id = await HonestVulnResearcher._upsert_canonical_outcome(
            uow=uow,
            investigation_id=investigation_id,
            branch_id=branch_id,
            persona_voice="primary",
            new_outcome_kind="audit_memo",
            new_confidence="medium",
            new_payload={"answer": "Canonical close"},
            at_turn=2,
            action="terminal_submit",
        )
        await uow.session.commit()

    assert merged_id == canonical_id
    assert merged_id != f"ledger-discovery-{discovery_id}"
