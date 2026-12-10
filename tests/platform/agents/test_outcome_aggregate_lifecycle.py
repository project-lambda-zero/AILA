"""D297(e): visible draft/held aggregation without premature settlement."""
from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import pytest

from aila.platform.agents import outcome_dispatcher as dispatcher_module


class _Ledger:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    async def append_general(self, *args: Any, **kwargs: Any) -> int:
        self.calls.append({"args": args, "kwargs": kwargs})
        return len(self.calls)


def _row(outcome_id: str, state: str) -> Any:
    return SimpleNamespace(
        id=outcome_id,
        branch_id=f"branch-{outcome_id}",
        outcome_kind="direct_finding",
        confidence="strong",
        state=state,
        payload_json=json.dumps({"answer": outcome_id, "target_id": "target"}),
    )


@pytest.mark.asyncio
async def test_draft_and_held_are_visible_but_not_promoted_or_settled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rows = [_row("draft-1", "draft"), _row("held-1", "held"), _row("approved-1", "approved")]

    async def _load(*args: Any, **kwargs: Any) -> list[Any]:
        return rows

    async def _reap(*args: Any, **kwargs: Any) -> Any:
        return SimpleNamespace(resolved=[])

    monkeypatch.setattr(dispatcher_module, "_load_aggregatable_outcomes", _load)
    monkeypatch.setattr(
        "aila.platform.services.contract_net.reap_stale_requests", _reap,
    )
    ledger: Any = _Ledger()
    result = await dispatcher_module.finalize_investigation_aggregate(
        "inv-aggregate-lifecycle",
        outcome_model=object,
        ledger=ledger,
        polarity_fn=lambda _kind: "positive",
    )

    assert result.scanned_outcomes == 3
    assert result.draft_outcome_ids == ["draft-1"]
    assert result.held_outcome_ids == ["held-1"]
    assert result.promoted is not None
    assert result.promoted.outcome_id == "approved-1"
    assert result.settled_claim_ids == [1]
    assert len(ledger.calls) == 1
    assert ledger.calls[0]["args"][3]["outcome_id"] == "approved-1"
