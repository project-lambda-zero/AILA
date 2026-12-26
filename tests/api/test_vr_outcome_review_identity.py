"""Operator identity propagation through VR outcome review approval."""
from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from aila.api.auth import AuthContext
from aila.modules.vr import api_router as vr_api
from aila.modules.vr.contracts.outcome import VROutcomeReviewCreate
from aila.modules.vr.services import outcome_review as review_service


def _endpoint():
    for route in vr_api.create_vr_router().routes:
        if (
            getattr(route, "path", None)
            == "/investigations/{investigation_id}/outcomes/{outcome_id}/reviews"
            and "POST" in getattr(route, "methods", set())
        ):
            return getattr(route, "endpoint")
    raise AssertionError("VR outcome review route is not registered")


class _ExecResult:
    def first(self) -> object:
        return SimpleNamespace(id="outcome-1")


class _Session:
    async def exec(self, _statement: object) -> _ExecResult:
        return _ExecResult()


class _Uow:
    session = _Session()

    async def __aenter__(self) -> _Uow:
        return self

    async def __aexit__(self, *_exc: object) -> None:
        return None


@pytest.fixture
def harness(monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    dispatch_calls: list[dict[str, Any]] = []

    class _Dispatcher:
        def __init__(self, *, knowledge: object) -> None:
            assert knowledge is not None

        async def dispatch(self, outcome_id: str, **kwargs: Any) -> None:
            dispatch_calls.append({"outcome_id": outcome_id, **kwargs})

    review_row = SimpleNamespace(
        id="review-1",
        outcome_id="outcome-1",
        reviewer_branch_id="branch-1",
        reviewer_persona="operator",
        vote="approve",
        comment="approved",
        suggested_edits_json="{}",
        created_at=None,
    )
    upsert = AsyncMock(return_value=review_row)
    evaluate = AsyncMock(return_value=SimpleNamespace(
        new_state=review_service.OUTCOME_STATE_APPROVED,
    ))
    resolve = AsyncMock(return_value=SimpleNamespace(grant_id="grant-exact"))
    monkeypatch.setattr(vr_api, "_load_investigation", AsyncMock(return_value=object()))
    monkeypatch.setattr(vr_api, "UnitOfWork", _Uow)
    monkeypatch.setattr(review_service, "upsert_review", upsert)
    monkeypatch.setattr(review_service, "evaluate_quorum", evaluate)
    monkeypatch.setattr(
        "aila.platform.services.icuhub.resolve_icuhub_principal",
        resolve,
    )
    monkeypatch.setattr(
        "aila.platform.services.factory.ServiceFactory",
        lambda: SimpleNamespace(knowledge=object()),
    )
    monkeypatch.setattr(
        "aila.modules.vr.agents.outcome_dispatcher.OutcomeDispatcher",
        _Dispatcher,
    )
    return SimpleNamespace(
        dispatch_calls=dispatch_calls,
        upsert=upsert,
        evaluate=evaluate,
        resolve=resolve,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("grant_id", ["grant-exact", None])
async def test_review_approval_validates_and_dispatches_exact_operator_identity(
    harness: SimpleNamespace,
    grant_id: str | None,
) -> None:
    auth = AuthContext(
        user_id="operator-1",
        role="operator",
        auth_type="user",
        team_id="team-a",
    )
    body = VROutcomeReviewCreate(
        reviewer_branch_id="branch-1",
        vote="approve",
        comment="approved",
        icuhub_grant_id=grant_id,
    )
    response = await _endpoint()(
        request=object(),
        investigation_id="investigation-1",
        outcome_id="outcome-1",
        body=body,
        auth=auth,
    )
    assert response.data.id == "review-1"
    assert harness.dispatch_calls == [{
        "outcome_id": "outcome-1",
        "user_id": "operator-1",
        "icuhub_grant_id": grant_id,
    }]
    if grant_id is None:
        harness.resolve.assert_not_awaited()
    else:
        harness.resolve.assert_awaited_once_with(
            "operator-1",
            team_id="team-a",
            grant_id="grant-exact",
        )


@pytest.mark.asyncio
async def test_api_key_review_cannot_fabricate_personal_grant(
    harness: SimpleNamespace,
) -> None:
    auth = AuthContext(
        user_id="api-key-1",
        role="operator",
        auth_type="api_key",
        team_id="team-a",
    )
    body = VROutcomeReviewCreate(
        reviewer_branch_id="branch-1",
        vote="approve",
        icuhub_grant_id="grant-exact",
    )
    with pytest.raises(HTTPException) as caught:
        await _endpoint()(
            request=object(),
            investigation_id="investigation-1",
            outcome_id="outcome-1",
            body=body,
            auth=auth,
        )
    assert caught.value.status_code == 403
    harness.resolve.assert_not_awaited()
    harness.upsert.assert_not_awaited()
    harness.evaluate.assert_not_awaited()
    assert harness.dispatch_calls == []
