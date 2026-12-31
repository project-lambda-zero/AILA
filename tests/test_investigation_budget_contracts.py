"""Finite budget validation for investigation creation contracts."""

import math

import pytest
from pydantic import ValidationError

from aila.modules.malware.contracts.investigation import MalwareInvestigationCreate
from aila.modules.vr.contracts.investigation import VRInvestigationCreate


@pytest.mark.parametrize("contract", [VRInvestigationCreate, MalwareInvestigationCreate])
def test_investigation_budget_accepts_zero_and_rejects_non_finite_values(contract) -> None:
    payload = {"title": "Budget validation", "initial_question": "Assess this target", "target_id": "target-1"}
    assert math.isfinite(contract(**payload, cost_budget_usd=0.0).cost_budget_usd)

    for value in [math.nan, math.inf, -math.inf]:
        with pytest.raises(ValidationError):
            contract(**payload, cost_budget_usd=value)
