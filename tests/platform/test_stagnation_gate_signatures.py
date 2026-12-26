"""D298: gate churn cannot masquerade as observation progress."""
from __future__ import annotations

import json

from aila.platform.workflows.investigation_emit_base import (
    _NON_CONTINUE_EXIT_REASONS,
    _case_state_signature,
)


def test_gate_owned_observables_do_not_change_stagnation_signature() -> None:
    baseline = {
        "observables": {
            "audit_mcp:read:1": {"answer": "evidence"},
            "_gate.topic": 0,
            "_draft_pending_reject_count": 0,
            "_already_voted_reject_count": 0,
            "_already_voted_outcome_id": "old",
            "_unresolved_hyp_submit_rejected_count": 0,
            "_promote_confirmed_submit_rejected_count": 0,
            "_sibling_open_hyp_reject_count": 0,
            "_pending_draft_blocked_submit": False,
            "_tool_hard_block_streak": 0,
            "_decision_signature_history": [],
        },
        "hypotheses": [],
    }
    changed = json.loads(json.dumps(baseline))
    changed["observables"].update({
        "_gate.topic": 99,
        "_draft_pending_reject_count": 3,
        "_already_voted_reject_count": 8,
        "_already_voted_outcome_id": "new",
        "_unresolved_hyp_submit_rejected_count": 4,
        "_promote_confirmed_submit_rejected_count": 5,
        "_sibling_open_hyp_reject_count": 6,
        "_pending_draft_blocked_submit": True,
        "_tool_hard_block_streak": 3,
        "_decision_signature_history": ["a", "b", "c"],
    })
    assert _case_state_signature(json.dumps(baseline)) == _case_state_signature(
        json.dumps(changed),
    )
    changed["observables"]["audit_mcp:read:1"] = {"answer": "new evidence"}
    assert _case_state_signature(json.dumps(baseline)) != _case_state_signature(
        json.dumps(changed),
    )


def test_idle_loop_is_not_auto_continued() -> None:
    assert "idle_loop" in _NON_CONTINUE_EXIT_REASONS
