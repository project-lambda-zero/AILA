"""Deterministically project VR ledger discoveries into reviewable outcomes."""

from __future__ import annotations

import json
from typing import Any, cast

from sqlalchemy import or_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, select
from sqlmodel.ext.asyncio.session import AsyncSession as SQLModelAsyncSession

from aila.modules.vr.contracts import OutcomeKind
from aila.modules.vr.db_models import (
    VRInvestigationOutcomeRecord,
    VRInvestigationRecord,
)
from aila.platform.contracts.outcome_base import outcome_content_signature
from aila.platform.services.ledger import InvestigationLedgerRecord

__all__ = ["project_discovery_outcomes"]

_PROJECTION_ID_PREFIX = "ledger-discovery-"


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) and value.strip() else ""


def _discovery_title(payload: dict[str, Any], discovery_id: int) -> str:
    for key in ("title", "claim", "vulnerability", "proposal", "pattern", "criterion", "surface"):
        title = _text(payload.get(key))
        if title:
            return title
    return f"Discovery #{discovery_id}"


def _evidence_refs(payload: dict[str, Any], confirmed_by: str) -> list[str]:
    refs: list[str] = []
    raw_refs = payload.get("evidence_refs")
    if isinstance(raw_refs, list):
        refs.extend(ref.strip() for ref in raw_refs if isinstance(ref, str) and ref.strip())
    if confirmed_by and confirmed_by not in refs:
        refs.append(confirmed_by)
    return refs


def _json_object(raw: str | None, *, source: str) -> dict[str, Any]:
    try:
        value = json.loads(raw if raw is not None else "{}")
    except (json.JSONDecodeError, TypeError) as exc:
        raise ValueError(f"{source} has malformed JSON payload") from exc
    if not isinstance(value, dict):
        raise ValueError(f"{source} JSON payload must be an object")
    return cast(dict[str, Any], value)


def _projection_signature(payload: dict[str, Any]) -> str:
    semantic = {
        key: value
        for key, value in payload.items()
        if key not in {"ledger_discovery_id", "ledger_discovery_ids"}
    }
    return outcome_content_signature(semantic)


def _stored_evidence_refs(raw: str | None, *, source: str) -> list[str]:
    try:
        value = json.loads(raw if raw is not None else "[]")
    except (json.JSONDecodeError, TypeError) as exc:
        raise ValueError(f"{source} has malformed evidence JSON") from exc
    if not isinstance(value, list):
        raise ValueError(f"{source} evidence JSON must be an array")
    if any(not isinstance(ref, str) or not ref.strip() for ref in value):
        raise ValueError(f"{source} evidence JSON must contain non-empty strings")
    return cast(list[str], value)


async def project_discovery_outcomes(
    investigation_id: str,
    *,
    session: AsyncSession,
) -> list[str]:
    """Project distinct discovery content once, independently of agent submits.

    The investigation lock serializes concurrent branch projections. Exact
    ledger IDs remain idempotent, while the content signature prevents a new
    ledger sequence number from creating a duplicate review statement. A
    duplicate merges its ledger provenance and evidence into the first row.
    """
    sql_session = cast(SQLModelAsyncSession, session)
    investigation = (await sql_session.exec(
        select(VRInvestigationRecord)
        .where(VRInvestigationRecord.id == investigation_id)
        .with_for_update()
    )).first()
    if investigation is None:
        raise ValueError(f"Investigation {investigation_id} not found")

    discoveries = list((await sql_session.exec(
        select(InvestigationLedgerRecord)
        .where(InvestigationLedgerRecord.investigation_id == investigation_id)
        .where(InvestigationLedgerRecord.kind == "discovery")
        .order_by(col(InvestigationLedgerRecord.id))
    )).all())
    projection_ids = [
        f"{_PROJECTION_ID_PREFIX}{discovery.id}"
        for discovery in discoveries
        if discovery.id is not None
    ]
    existing_rows = list((await sql_session.exec(
        select(VRInvestigationOutcomeRecord)
        .where(VRInvestigationOutcomeRecord.id.like(f"{_PROJECTION_ID_PREFIX}%"))
        .where(or_(
            VRInvestigationOutcomeRecord.investigation_id == investigation_id,
            VRInvestigationOutcomeRecord.id.in_(projection_ids),
        ))
    )).all())
    by_id = {row.id: row for row in existing_rows}
    by_content: dict[tuple[str, str, str], VRInvestigationOutcomeRecord] = {}
    changed = False
    for row in existing_rows:
        if (
            row.investigation_id != investigation_id
            or row.superseded_at is not None
        ):
            continue
        signature = row.content_signature or _projection_signature(
            _json_object(row.payload_json, source=f"outcome {row.id}"),
        )
        content_key = (row.branch_id, row.outcome_kind, signature)
        if content_key in by_content:
            # Legacy duplicates may both have NULL signatures. Leave later
            # rows unsigned during lazy backfill; new emissions merge into
            # the first active statement instead of creating another row.
            continue
        if row.content_signature is None:
            row.content_signature = signature
            session.add(row)
            changed = True
        by_content[content_key] = row

    created: list[str] = []
    for discovery in discoveries:
        if discovery.id is None:
            raise RuntimeError("Persisted ledger discovery has no id")
        discovery_id = discovery.id
        outcome_id = f"{_PROJECTION_ID_PREFIX}{discovery_id}"
        existing = by_id.get(outcome_id)
        if existing is not None:
            if existing.investigation_id != investigation_id:
                raise RuntimeError(
                    f"Projected outcome {outcome_id} belongs to another investigation",
                )
            continue

        payload = _json_object(
            discovery.payload_json,
            source=f"ledger discovery {discovery.id}",
        )
        confirmed_by = _text(payload.get("confirmed_by"))
        title = _discovery_title(payload, discovery_id)
        why_plausible = _text(payload.get("why_plausible"))
        answer = title
        if why_plausible and why_plausible != title:
            answer = f"{title}\n\n{why_plausible}"
        outcome_payload = {
            "title": title,
            "answer": answer,
            "ledger_discovery_id": discovery_id,
            "review_state": "confirmed" if confirmed_by else "unverified",
        }
        for key in ("hypothesis_id", "source", "phase_mission"):
            value = _text(payload.get(key))
            if value:
                outcome_payload[key] = value

        outcome_kind = (
            OutcomeKind.DIRECT_FINDING.value if confirmed_by
            else OutcomeKind.ASSESSMENT_REPORT.value
        )
        signature = _projection_signature(outcome_payload)
        content_key = (discovery.author_branch_id, outcome_kind, signature)
        evidence_refs = _evidence_refs(payload, confirmed_by)
        duplicate = by_content.get(content_key)
        if duplicate is not None:
            old_refs = _stored_evidence_refs(
                duplicate.evidence_refs_json,
                source=f"outcome {duplicate.id}",
            )
            merged_refs = list(old_refs)
            seen_refs = {
                json.dumps(ref, sort_keys=True) if isinstance(ref, dict) else str(ref)
                for ref in old_refs
            }
            for ref in evidence_refs:
                ref_key = str(ref)
                if ref_key not in seen_refs:
                    seen_refs.add(ref_key)
                    merged_refs.append(ref)
            if merged_refs != old_refs:
                duplicate.evidence_refs_json = json.dumps(merged_refs)
                changed = True

            old_payload = _json_object(
                duplicate.payload_json,
                source=f"outcome {duplicate.id}",
            )
            raw_discovery_ids = old_payload.get("ledger_discovery_ids")
            discovery_ids = (
                list(raw_discovery_ids)
                if isinstance(raw_discovery_ids, list)
                else []
            )
            original_id = old_payload.get("ledger_discovery_id")
            if isinstance(original_id, int) and original_id not in discovery_ids:
                discovery_ids.insert(0, original_id)
            if discovery_id not in discovery_ids:
                discovery_ids.append(discovery_id)
            discovery_ids = sorted({
                value for value in discovery_ids if isinstance(value, int)
            })
            if old_payload.get("ledger_discovery_ids") != discovery_ids:
                old_payload["ledger_discovery_ids"] = discovery_ids
                duplicate.payload_json = json.dumps(old_payload)
                changed = True
            duplicate.content_signature = signature
            session.add(duplicate)
            continue

        row = VRInvestigationOutcomeRecord(
            id=outcome_id,
            investigation_id=investigation_id,
            branch_id=discovery.author_branch_id,
            outcome_kind=outcome_kind,
            content_signature=signature,
            confidence="strong" if confirmed_by else "unknown",
            payload_json=json.dumps(outcome_payload),
            evidence_refs_json=json.dumps(evidence_refs),
            state="draft",
            dispatch_status="pending",
        )
        session.add(row)
        by_id[outcome_id] = row
        by_content[content_key] = row
        created.append(outcome_id)
    if created or changed:
        await session.flush()
    return created
