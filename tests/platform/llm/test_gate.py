"""Unit tests for aila.platform.llm.gate.

Tests the confidence gating pipeline step: extract_confidence pure function,
_map_confidence_level helper, make_gate_step factory with threshold routing
(HIGH/MEDIUM/LOW/REJECT), consensus retry logic with majority vote,
ConfidenceRejectedError propagation, configurable thresholds, and audit
event emission.

Covers: CONF-01, CONF-02, CONF-03, CONF-04.
"""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import pytest

from aila.platform.events.event import PlatformEvent
from aila.platform.llm.client import LLMResponse, _enrich_response
from aila.platform.llm.config import LLMRouting
from aila.platform.llm.errors import ConfidenceRejectedError
from aila.platform.llm.gate import (
    _map_confidence_level,
    extract_confidence,
    make_gate_step,
)
from aila.platform.llm.pipeline import PipelineRunner

# ---------------------------------------------------------------------------
# Fakes (same patterns as test_validate.py / test_classify.py)
# ---------------------------------------------------------------------------


class FakeEmitter:
    """Captures emitted PlatformEvents for assertion."""

    def __init__(self) -> None:
        self.events: list[PlatformEvent] = []

    def emit(self, event: PlatformEvent) -> None:
        self.events.append(event)


class FakeConfigRegistry:
    """Minimal ConfigRegistry fake for threshold reads.

    ``get`` is async to match the real ConfigRegistry -- gate.py's
    ``_resolve_thresholds`` / ``_resolve_consensus_config`` await it.
    """

    def __init__(self, overrides: dict[str, Any] | None = None) -> None:
        self._data = overrides or {}

    async def get(self, namespace: str, key: str) -> Any:
        return self._data.get(key)


class FakeConfigProvider:
    """Wraps FakeConfigRegistry as _registry attribute (mimics LLMConfigProvider).

    ``is_step_enabled`` and ``resolve_fail_mode`` are async to match the
    real LLMConfigProvider -- PipelineRunner._run_step awaits both.
    """

    def __init__(self, overrides: dict[str, Any] | None = None) -> None:
        self._registry = FakeConfigRegistry(overrides)

    async def is_step_enabled(self, step: str, task_type: str) -> bool:
        return True

    async def resolve_fail_mode(self, step: str, task_type: str) -> str:
        return "open"


class FakeCallFn:
    """Async callable returning a sequence of LLMResponses for consensus tests."""

    def __init__(self, responses: list[LLMResponse]) -> None:
        self._responses = list(responses)
        self._calls: list[dict[str, Any]] = []
        self._index = 0

    async def __call__(
        self,
        *,
        routing: Any,
        messages: Any,
        response_format: Any = None,
        tools: Any = None,
        tool_executor: Any = None,
        run_id: Any = None,
        team_id: Any = None,
    ) -> LLMResponse:
        # gate._run_consensus calls inner_call(routing=, messages=,
        # response_format=None, tools=None, tool_executor=None, run_id=...,
        # team_id=...). No ``client`` kwarg -- baked into the inner_call
        # closure upstream.
        self._calls.append(
            {
                "routing": routing,
                "messages": messages,
                "run_id": run_id,
                "team_id": team_id,
            }
        )
        resp = self._responses[self._index % len(self._responses)]
        self._index += 1
        return resp


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------


@pytest.fixture()
def routing() -> LLMRouting:
    return LLMRouting(
        model_id="test-model",
        base_url="http://test",
        api_key="sk-test",
        max_tokens=100,
        temperature=0.0,
        max_tool_steps=0,
        task_type="scoring",
    )


@pytest.fixture()
def default_config() -> FakeConfigProvider:
    """Default thresholds: high=0.8, medium=0.5, reject=0.2."""
    return FakeConfigProvider()


# ---------------------------------------------------------------------------
# CONF-01: extract_confidence tests
# ---------------------------------------------------------------------------


class TestExtractConfidence:
    """Pure function: extract confidence score from response content."""

    def test_json_with_confidence_score(self) -> None:
        content = json.dumps({"confidence_score": 0.95, "answer": "yes"})
        assert extract_confidence(content, "stop") == 0.95

    def test_json_score_zero(self) -> None:
        content = json.dumps({"confidence_score": 0.0})
        assert extract_confidence(content, "stop") == 0.0

    def test_json_score_one(self) -> None:
        content = json.dumps({"confidence_score": 1.0})
        assert extract_confidence(content, "stop") == 1.0

    def test_json_score_out_of_range_falls_to_heuristic(self) -> None:
        content = json.dumps({"confidence_score": 1.5})
        # Out of [0, 1], falls to heuristic: content > 50 chars + stop -> 0.7
        score = extract_confidence(content, "stop")
        assert score != 1.5  # not the out-of-range value

    def test_json_score_not_a_number_falls_to_heuristic(self) -> None:
        content = json.dumps({"confidence_score": "not_a_number"})
        score = extract_confidence(content, "stop")
        # Falls to heuristic since "not_a_number" is not a number
        assert isinstance(score, float)


    def test_plain_text_long_stop_returns_0_7(self) -> None:
        content = "This is a normal response with enough text to exceed fifty characters threshold."
        assert extract_confidence(content, "stop") == 0.7

    def test_finish_reason_length_returns_0_4(self) -> None:
        content = "Some content that was truncated"
        assert extract_confidence(content, "length") == 0.4

    def test_empty_content_returns_0_1(self) -> None:
        assert extract_confidence("", "stop") == 0.1

    def test_short_content_stop_returns_0_1(self) -> None:
        assert extract_confidence("short", "stop") == 0.1


# ---------------------------------------------------------------------------
# CONF-01: _map_confidence_level tests
# ---------------------------------------------------------------------------


class TestConfidenceLevel:
    """Mapping from numeric score to HIGH/MEDIUM/LOW/REJECT."""

    def test_high(self) -> None:
        assert _map_confidence_level(0.9, 0.8, 0.5, 0.2) == "HIGH"

    def test_high_boundary(self) -> None:
        assert _map_confidence_level(0.8, 0.8, 0.5, 0.2) == "HIGH"

    def test_medium(self) -> None:
        assert _map_confidence_level(0.6, 0.8, 0.5, 0.2) == "MEDIUM"

    def test_medium_boundary(self) -> None:
        assert _map_confidence_level(0.5, 0.8, 0.5, 0.2) == "MEDIUM"

    def test_low(self) -> None:
        assert _map_confidence_level(0.3, 0.8, 0.5, 0.2) == "LOW"

    def test_low_boundary(self) -> None:
        assert _map_confidence_level(0.2, 0.8, 0.5, 0.2) == "LOW"

    def test_reject(self) -> None:
        assert _map_confidence_level(0.1, 0.8, 0.5, 0.2) == "REJECT"

    def test_reject_zero(self) -> None:
        assert _map_confidence_level(0.0, 0.8, 0.5, 0.2) == "REJECT"


# ---------------------------------------------------------------------------
# CONF-02: Gate routing tests -- HIGH
# ---------------------------------------------------------------------------


class TestGateRoutingHigh:
    """HIGH confidence: auto-accept, response passes through unchanged.

    Contract E1: HIGH self-report alone MUST NOT auto-accept. Every
    HIGH-auto-accept assertion in this class seeds
    ``ctx["corroboration_confirmed"] = True`` so the gate sees an
    independent evidence-derived signal. Tests exercising the E1
    downgrade path (HIGH self-report without corroboration) live in
    :class:`TestGateCorroborationE1` below.
    """

    @pytest.mark.asyncio
    async def test_high_auto_accept(self, routing: LLMRouting, default_config: FakeConfigProvider) -> None:
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.95, "answer": "yes"}),
            model="test-model",
            finish_reason="stop",
        )
        ctx: dict[str, Any] = {
            "task_type": "scoring",
            "response": response,
            "corroboration_confirmed": True,
        }

        call_fn = FakeCallFn([])
        step = make_gate_step(default_config, call_fn, emitter=None)
        await step(ctx, [], routing)

        assert ctx["confidence"] == "HIGH"
        assert ctx["response"] is response  # not replaced

    @pytest.mark.asyncio
    async def test_high_no_flagged(self, routing: LLMRouting, default_config: FakeConfigProvider) -> None:
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.85}),
            model="test-model",
            finish_reason="stop",
        )
        ctx: dict[str, Any] = {
            "task_type": "scoring",
            "response": response,
            "corroboration_confirmed": True,
        }

        call_fn = FakeCallFn([])
        step = make_gate_step(default_config, call_fn, emitter=None)
        await step(ctx, [], routing)

        assert ctx.get("confidence_flagged") is None


# ---------------------------------------------------------------------------
# Contract E1: corroboration requirement for HIGH auto-accept
# ---------------------------------------------------------------------------


class TestGateCorroborationE1:
    """HIGH self-report requires an independent evidence-derived signal.

    Without corroboration, HIGH is downgraded to MEDIUM (flag path) so
    the response never slips through as auto-accepted on self-report
    alone. With corroboration -- either a validated evidence-validation
    report or an upstream ``corroboration_confirmed=True`` flag -- HIGH
    is honoured.
    """

    @pytest.mark.asyncio
    async def test_high_without_corroboration_is_downgraded(
        self, routing: LLMRouting, default_config: FakeConfigProvider
    ) -> None:
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.95, "answer": "yes"}),
            model="test-model",
            finish_reason="stop",
        )
        ctx: dict[str, Any] = {"task_type": "scoring", "response": response}

        # #272 inversion: the downgraded, uncorroborated HIGH is now the
        # consensus re-sample target. Even when every re-draw also
        # self-reports high confidence, the E1 invariant holds -- without
        # corroboration the ceiling stays MEDIUM (clamped), never HIGH.
        resample = LLMResponse(
            content=json.dumps({"confidence_score": 0.95, "answer": "yes"}),
            model="test-model",
            finish_reason="stop",
        )
        call_fn = FakeCallFn([resample, resample, resample])
        step = make_gate_step(default_config, call_fn, emitter=None)
        await step(ctx, [], routing)

        assert ctx["confidence"] == "MEDIUM"
        assert ctx.get("confidence_flagged") is True
        assert ctx.get("high_downgraded_no_corroboration") is True
        assert ctx.get("corroboration_present") is False
        # The overconfident tail paid the consensus cost (inverted target).
        assert ctx.get("consensus_attempted") is True
        assert ctx.get("consensus_reason") == "high_downgraded_no_corroboration"

    @pytest.mark.asyncio
    async def test_high_with_corroboration_flag_auto_accepts(
        self, routing: LLMRouting, default_config: FakeConfigProvider
    ) -> None:
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.95, "answer": "yes"}),
            model="test-model",
            finish_reason="stop",
        )
        ctx: dict[str, Any] = {
            "task_type": "scoring",
            "response": response,
            "corroboration_confirmed": True,
        }

        call_fn = FakeCallFn([])
        step = make_gate_step(default_config, call_fn, emitter=None)
        await step(ctx, [], routing)

        assert ctx["confidence"] == "HIGH"
        assert ctx.get("high_downgraded_no_corroboration") is not True
        assert ctx.get("corroboration_present") is True

    @pytest.mark.asyncio
    async def test_high_with_validated_evidence_report_auto_accepts(
        self, routing: LLMRouting, default_config: FakeConfigProvider
    ) -> None:
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.95, "answer": "yes"}),
            model="test-model",
            finish_reason="stop",
        )
        ctx: dict[str, Any] = {
            "task_type": "scoring",
            "response": response,
            # Shape mirrors EvidenceValidationReport dataclass -> dict.
            "evidence_validation": {
                "citations_found": 1,
                "citations_valid": 1,
                "citations_hallucinated": 0,
                "hallucinated_ids": [],
                "overall_pass": True,
                "results": [],
            },
        }

        call_fn = FakeCallFn([])
        step = make_gate_step(default_config, call_fn, emitter=None)
        await step(ctx, [], routing)

        assert ctx["confidence"] == "HIGH"
        assert ctx.get("corroboration_present") is True

    @pytest.mark.asyncio
    async def test_high_with_hallucinated_report_is_downgraded(
        self, routing: LLMRouting, default_config: FakeConfigProvider
    ) -> None:
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.95, "answer": "yes"}),
            model="test-model",
            finish_reason="stop",
        )
        ctx: dict[str, Any] = {
            "task_type": "scoring",
            "response": response,
            "evidence_validation": {
                "citations_found": 2,
                "citations_valid": 1,
                "citations_hallucinated": 1,
                "hallucinated_ids": ["CVE-2099-9999"],
                "overall_pass": False,
                "results": [],
            },
        }

        # A hallucinated citation is not corroboration, so the HIGH is
        # downgraded and re-sampled; the clamp keeps it MEDIUM even though
        # the re-draws repeat the high self-report.
        resample = LLMResponse(
            content=json.dumps({"confidence_score": 0.95, "answer": "yes"}),
            model="test-model",
            finish_reason="stop",
        )
        call_fn = FakeCallFn([resample, resample, resample])
        step = make_gate_step(default_config, call_fn, emitter=None)
        await step(ctx, [], routing)

        assert ctx["confidence"] == "MEDIUM"
        assert ctx.get("high_downgraded_no_corroboration") is True
        assert ctx.get("corroboration_present") is False
        assert ctx.get("consensus_attempted") is True

    @pytest.mark.asyncio
    async def test_medium_without_corroboration_unchanged(
        self, routing: LLMRouting, default_config: FakeConfigProvider
    ) -> None:
        """Non-HIGH levels are unaffected by the corroboration gate."""
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.6, "answer": "maybe"}),
            model="test-model",
            finish_reason="stop",
        )
        ctx: dict[str, Any] = {"task_type": "scoring", "response": response}

        call_fn = FakeCallFn([])
        step = make_gate_step(default_config, call_fn, emitter=None)
        await step(ctx, [], routing)

        assert ctx["confidence"] == "MEDIUM"
        assert ctx.get("high_downgraded_no_corroboration") is not True


# ---------------------------------------------------------------------------
# CONF-02: Gate routing tests -- MEDIUM
# ---------------------------------------------------------------------------


class TestGateRoutingMedium:
    """MEDIUM confidence: flagged, response passes through."""

    @pytest.mark.asyncio
    async def test_medium_flagged(self, routing: LLMRouting, default_config: FakeConfigProvider) -> None:
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.6}),
            model="test-model",
            finish_reason="stop",
        )
        ctx: dict[str, Any] = {"task_type": "scoring", "response": response}

        call_fn = FakeCallFn([])
        step = make_gate_step(default_config, call_fn, emitter=None)
        await step(ctx, [], routing)

        assert ctx["confidence"] == "MEDIUM"
        assert ctx["confidence_flagged"] is True
        assert ctx["response"] is response  # not replaced


# ---------------------------------------------------------------------------
# CONF-02: Gate routing tests -- LOW (triggers consensus)
# ---------------------------------------------------------------------------


class TestGateRoutingLow:
    """LOW confidence: triggers consensus retry round."""

    @pytest.mark.asyncio
    async def test_low_triggers_consensus(self, routing: LLMRouting) -> None:
        # Original response: LOW confidence (0.3)
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.3}),
            model="test-model",
            finish_reason="stop",
        )
        # Consensus retries all return LOW too -- majority vote fails
        retry_response = LLMResponse(
            content=json.dumps({"confidence_score": 0.3}),
            model="test-model",
            finish_reason="stop",
        )
        config = FakeConfigProvider({
            "llm_pipeline_gate_consensus_retries_scoring": 2,
        })
        call_fn = FakeCallFn([retry_response, retry_response])

        ctx: dict[str, Any] = {"task_type": "scoring", "response": response}
        step = make_gate_step(config, call_fn, emitter=None)
        await step(ctx, [], routing)

        # Consensus attempted but did not improve
        assert ctx.get("consensus_attempted") is True
        assert len(call_fn._calls) == 2  # 2 retries

    @pytest.mark.asyncio
    async def test_low_consensus_to_high_without_corroboration_is_capped(
        self, routing: LLMRouting
    ) -> None:
        # A bare LOW self-report (0.3) that resamples to HIGH across
        # consensus is still self-report -- with no evidence-derived
        # corroboration the E1 ceiling clamps it to MEDIUM so it cannot
        # auto-accept. The winner still replaces ctx["response"].
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.3}),
            model="test-model",
            finish_reason="stop",
        )
        winner = LLMResponse(
            content=json.dumps({"confidence_score": 0.95, "answer": "winner"}),
            model="test-model",
            finish_reason="stop",
        )
        other = LLMResponse(
            content=json.dumps({"confidence_score": 0.9}),
            model="test-model",
            finish_reason="stop",
        )
        config = FakeConfigProvider({
            "llm_pipeline_gate_reject_threshold_scoring": 0.1,
            "llm_pipeline_gate_medium_threshold_scoring": 0.6,
            "llm_pipeline_gate_high_threshold_scoring": 0.9,
            "llm_pipeline_gate_consensus_retries_scoring": 2,
        })
        call_fn = FakeCallFn([winner, other])

        ctx: dict[str, Any] = {"task_type": "scoring", "response": response}
        step = make_gate_step(config, call_fn, emitter=None)
        await step(ctx, [], routing)

        assert ctx["response"] is winner
        assert ctx["confidence"] == "MEDIUM"
        assert ctx.get("consensus_high_capped_no_corroboration") is True

    @pytest.mark.asyncio
    async def test_low_consensus_to_high_with_corroboration_auto_accepts(
        self, routing: LLMRouting
    ) -> None:
        # Same resample to HIGH, but an upstream evidence-derived
        # corroboration flag is present -- the E1 ceiling lifts and the
        # consensus HIGH is honoured (auto-accept).
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.3}),
            model="test-model",
            finish_reason="stop",
        )
        winner = LLMResponse(
            content=json.dumps({"confidence_score": 0.95, "answer": "winner"}),
            model="test-model",
            finish_reason="stop",
        )
        other = LLMResponse(
            content=json.dumps({"confidence_score": 0.9}),
            model="test-model",
            finish_reason="stop",
        )
        config = FakeConfigProvider({
            "llm_pipeline_gate_reject_threshold_scoring": 0.1,
            "llm_pipeline_gate_medium_threshold_scoring": 0.6,
            "llm_pipeline_gate_high_threshold_scoring": 0.9,
            "llm_pipeline_gate_consensus_retries_scoring": 2,
        })
        call_fn = FakeCallFn([winner, other])

        ctx: dict[str, Any] = {
            "task_type": "scoring",
            "response": response,
            "corroboration_confirmed": True,
        }
        step = make_gate_step(config, call_fn, emitter=None)
        await step(ctx, [], routing)

        assert ctx["response"] is winner
        assert ctx["confidence"] == "HIGH"
        assert ctx.get("consensus_high_capped_no_corroboration") is not True


# ---------------------------------------------------------------------------
# CONF-02: Gate routing tests -- REJECT
# ---------------------------------------------------------------------------


class TestGateRoutingReject:
    """REJECT confidence: raises ConfidenceRejectedError."""

    @pytest.mark.asyncio
    async def test_reject_raises(self, routing: LLMRouting, default_config: FakeConfigProvider) -> None:
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.1}),
            model="test-model",
            finish_reason="stop",
        )
        ctx: dict[str, Any] = {"task_type": "scoring", "response": response}

        call_fn = FakeCallFn([])
        step = make_gate_step(default_config, call_fn, emitter=None)

        with pytest.raises(ConfidenceRejectedError, match="below threshold"):
            await step(ctx, [], routing)

    @pytest.mark.asyncio
    async def test_short_prose_after_successful_tools_is_not_rejected(
        self, routing: LLMRouting, default_config: FakeConfigProvider
    ) -> None:
        response = SimpleNamespace(
            content="Done",
            finish_reason="stop",
            tools_attempted=2,
            tools_succeeded=2,
            tools_failed=0,
        )
        ctx: dict[str, Any] = {"task_type": "scoring", "response": response}
        step = make_gate_step(default_config, FakeCallFn([]), emitter=None)

        await step(ctx, [], routing)

        assert ctx["response"] is response
        assert ctx["confidence"] == "MEDIUM"
        assert ctx["confidence_flagged"] is True
        assert ctx["tool_backed_short_prose"] is True

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        ("attempted", "succeeded", "failed"),
        [(1, 0, 1), (2, 1, 1)],
    )
    async def test_failed_tools_do_not_gain_short_prose_bypass(
        self,
        routing: LLMRouting,
        default_config: FakeConfigProvider,
        attempted: int,
        succeeded: int,
        failed: int,
    ) -> None:
        response = SimpleNamespace(
            content="Done",
            finish_reason="stop",
            tools_attempted=attempted,
            tools_succeeded=succeeded,
            tools_failed=failed,
        )
        ctx: dict[str, Any] = {"task_type": "scoring", "response": response}
        step = make_gate_step(default_config, FakeCallFn([]), emitter=None)

        with pytest.raises(ConfidenceRejectedError, match="below threshold"):
            await step(ctx, [], routing)

    @pytest.mark.asyncio
    @pytest.mark.parametrize(("pending", "unknown"), [(1, 0), (0, 1)])
    async def test_non_ready_tool_counters_block_short_prose_bypass(
        self,
        routing: LLMRouting,
        default_config: FakeConfigProvider,
        pending: int,
        unknown: int,
    ) -> None:
        """Explicit non-ready metadata wins even if success metadata is inconsistent."""
        response = SimpleNamespace(
            content="Done",
            finish_reason="stop",
            tools_attempted=1,
            tools_succeeded=1,
            tools_failed=0,
            tools_pending=pending,
            tools_unknown=unknown,
        )
        ctx: dict[str, Any] = {"task_type": "scoring", "response": response}
        step = make_gate_step(default_config, FakeCallFn([]), emitter=None)

        with pytest.raises(ConfidenceRejectedError, match="below threshold"):
            await step(ctx, [], routing)

    @pytest.mark.asyncio
    async def test_explicit_low_confidence_is_not_hidden_by_successful_tools(
        self, routing: LLMRouting, default_config: FakeConfigProvider
    ) -> None:
        response = SimpleNamespace(
            content=json.dumps({"confidence_score": 0.1}),
            finish_reason="stop",
            tools_attempted=1,
            tools_succeeded=1,
            tools_failed=0,
        )
        ctx: dict[str, Any] = {"task_type": "scoring", "response": response}
        step = make_gate_step(default_config, FakeCallFn([]), emitter=None)

        with pytest.raises(ConfidenceRejectedError, match="below threshold"):
            await step(ctx, [], routing)


# ---------------------------------------------------------------------------
# CONF-02: ConfidenceRejectedError propagation through pipeline
# ---------------------------------------------------------------------------


class TestRejectPropagation:
    """ConfidenceRejectedError bypasses pipeline fail-open mode."""

    @pytest.mark.asyncio
    async def test_reject_propagates_in_fail_open(self, routing: LLMRouting) -> None:

        # Config with fail-open for gate step
        config = FakeConfigProvider()
        runner = PipelineRunner(config_provider=config)

        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.05}),
            model="test-model",
            finish_reason="stop",
        )
        call_fn = FakeCallFn([])

        gate_step = make_gate_step(config, call_fn, emitter=None)
        runner.register("gate", gate_step)

        async def fake_api_call(**kwargs: Any) -> LLMResponse:
            return response

        with pytest.raises(ConfidenceRejectedError):
            await runner.run(
                task_type="scoring",
                messages=[],
                routing=routing,
                call_fn=fake_api_call,
                call_kwargs={},
            )


# ---------------------------------------------------------------------------
# CONF-03: Threshold configuration
# ---------------------------------------------------------------------------


class TestThresholdConfig:
    """Custom thresholds from ConfigRegistry override defaults."""

    @pytest.mark.asyncio
    async def test_custom_thresholds(self, routing: LLMRouting) -> None:
        # Custom thresholds: high=0.9, medium=0.7, reject=0.4
        config = FakeConfigProvider({
            "llm_pipeline_gate_high_threshold_scoring": 0.9,
            "llm_pipeline_gate_medium_threshold_scoring": 0.7,
            "llm_pipeline_gate_reject_threshold_scoring": 0.4,
        })

        # Score 0.85: with defaults would be HIGH, with custom should be MEDIUM
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.85}),
            model="test-model",
            finish_reason="stop",
        )
        ctx: dict[str, Any] = {"task_type": "scoring", "response": response}

        call_fn = FakeCallFn([])
        step = make_gate_step(config, call_fn, emitter=None)
        await step(ctx, [], routing)

        assert ctx["confidence"] == "MEDIUM"

    @pytest.mark.asyncio
    async def test_default_thresholds_when_missing(self, routing: LLMRouting, default_config: FakeConfigProvider) -> None:
        # Score 0.85: with defaults (0.8/0.5/0.2) should be HIGH.
        # Contract E1: HIGH auto-accept requires corroboration.
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.85}),
            model="test-model",
            finish_reason="stop",
        )
        ctx: dict[str, Any] = {
            "task_type": "scoring",
            "response": response,
            "corroboration_confirmed": True,
        }

        call_fn = FakeCallFn([])
        step = make_gate_step(default_config, call_fn, emitter=None)
        await step(ctx, [], routing)

        assert ctx["confidence"] == "HIGH"


# ---------------------------------------------------------------------------
# CONF-04: Consensus -- same_model_high_temp
# ---------------------------------------------------------------------------


class TestConsensusSameModel:
    """same_model_high_temp strategy: re-call with temperature=1.0."""

    @pytest.mark.asyncio
    async def test_same_model_uses_high_temp(self, routing: LLMRouting) -> None:
        # Original: LOW (0.3)
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.3}),
            model="test-model",
            finish_reason="stop",
        )
        # Retry responses: all LOW
        retry = LLMResponse(
            content=json.dumps({"confidence_score": 0.3}),
            model="test-model",
            finish_reason="stop",
        )
        config = FakeConfigProvider({
            "llm_pipeline_gate_consensus_retries_scoring": 1,
        })
        call_fn = FakeCallFn([retry])

        ctx: dict[str, Any] = {"task_type": "scoring", "response": response}
        step = make_gate_step(config, call_fn, emitter=None)
        await step(ctx, [], routing)

        # Verify the call used temperature=1.0
        assert len(call_fn._calls) == 1
        call_routing = call_fn._calls[0]["routing"]
        assert call_routing.temperature == 1.0
        assert call_routing.model_id == "test-model"  # same model


# ---------------------------------------------------------------------------
# CONF-04: Consensus -- cross_model
# ---------------------------------------------------------------------------


class TestConsensusCrossModel:
    """cross_model strategy: call different model_id from config."""

    @pytest.mark.asyncio
    async def test_cross_model_uses_different_model(self, routing: LLMRouting) -> None:
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.3}),
            model="test-model",
            finish_reason="stop",
        )
        retry = LLMResponse(
            content=json.dumps({"confidence_score": 0.3}),
            model="other-model",
            finish_reason="stop",
        )
        config = FakeConfigProvider({
            "llm_pipeline_gate_consensus_strategy_scoring": "cross_model",
            "llm_pipeline_gate_consensus_model_scoring": "other-model",
            "llm_pipeline_gate_consensus_retries_scoring": 1,
        })
        call_fn = FakeCallFn([retry])

        ctx: dict[str, Any] = {"task_type": "scoring", "response": response}
        step = make_gate_step(config, call_fn, emitter=None)
        await step(ctx, [], routing)

        assert len(call_fn._calls) == 1
        call_routing = call_fn._calls[0]["routing"]
        assert call_routing.model_id == "other-model"


# ---------------------------------------------------------------------------
# CONF-04: Majority vote
# ---------------------------------------------------------------------------


class TestMajorityVote:
    """Majority vote calculation: >50% of (original + retries) >= medium."""

    @pytest.mark.asyncio
    async def test_majority_passing_replaces_response(self, routing: LLMRouting) -> None:
        # Original: LOW (0.3). 3 retries: 0.6, 0.7, 0.35
        # Total votes: 4. Passing (>= 0.5): 0.6, 0.7 = 2. Not passing: 0.3, 0.35 = 2.
        # 2 > 4/2 = 2 -> NOT majority (need strictly > 50%)
        # So try: 0.6, 0.7, 0.55 -> passing = 3/4 > 2 -> majority passes
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.3}),
            model="test-model",
            finish_reason="stop",
        )
        r1 = LLMResponse(
            content=json.dumps({"confidence_score": 0.6}),
            model="test-model",
            finish_reason="stop",
        )
        r2 = LLMResponse(
            content=json.dumps({"confidence_score": 0.7}),
            model="test-model",
            finish_reason="stop",
        )
        r3 = LLMResponse(
            content=json.dumps({"confidence_score": 0.55}),
            model="test-model",
            finish_reason="stop",
        )
        config = FakeConfigProvider({
            "llm_pipeline_gate_consensus_retries_scoring": 3,
        })
        call_fn = FakeCallFn([r1, r2, r3])

        ctx: dict[str, Any] = {"task_type": "scoring", "response": response}
        step = make_gate_step(config, call_fn, emitter=None)
        await step(ctx, [], routing)

        # Majority passed, highest confidence (0.7) should win
        assert ctx["response"] is not response  # replaced
        assert ctx.get("consensus_attempted") is True

    @pytest.mark.asyncio
    async def test_majority_failing_keeps_original(self, routing: LLMRouting) -> None:
        # Original: LOW (0.3). 3 retries all LOW (0.3)
        # Total: 4. Passing: 0. -> no majority
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.3}),
            model="test-model",
            finish_reason="stop",
        )
        retry = LLMResponse(
            content=json.dumps({"confidence_score": 0.3}),
            model="test-model",
            finish_reason="stop",
        )
        config = FakeConfigProvider({
            "llm_pipeline_gate_consensus_retries_scoring": 3,
        })
        call_fn = FakeCallFn([retry, retry, retry])

        ctx: dict[str, Any] = {"task_type": "scoring", "response": response}
        step = make_gate_step(config, call_fn, emitter=None)
        await step(ctx, [], routing)

        # No improvement -- original stays
        assert ctx["response"] is response
        assert ctx.get("consensus_attempted") is True


# ---------------------------------------------------------------------------
# CONF-04: Consensus winner replaces ctx["response"]
# ---------------------------------------------------------------------------


class TestConsensusResponseReplacement:
    """When consensus improves confidence, winner replaces ctx['response']."""

    @pytest.mark.asyncio
    async def test_winner_replaces_response(self, routing: LLMRouting) -> None:
        # Original: LOW (0.3). 2 retries: 0.9 (HIGH), 0.85 (HIGH)
        # Total: 3. Passing: 2. > 3/2 = 1.5 -> majority
        # Highest: 0.9 -> that response wins
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.3}),
            model="test-model",
            finish_reason="stop",
        )
        winner = LLMResponse(
            content=json.dumps({"confidence_score": 0.9, "answer": "winner"}),
            model="test-model",
            finish_reason="stop",
        )
        other = LLMResponse(
            content=json.dumps({"confidence_score": 0.85}),
            model="test-model",
            finish_reason="stop",
        )
        config = FakeConfigProvider({
            "llm_pipeline_gate_consensus_retries_scoring": 2,
        })
        call_fn = FakeCallFn([winner, other])

        ctx: dict[str, Any] = {"task_type": "scoring", "response": response}
        step = make_gate_step(config, call_fn, emitter=None)
        await step(ctx, [], routing)

        assert ctx["response"] is winner
        assert ctx.get("consensus_winner_score") == 0.9

    @pytest.mark.asyncio
    async def test_consensus_retry_count_from_config(self, routing: LLMRouting) -> None:
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.3}),
            model="test-model",
            finish_reason="stop",
        )
        retry = LLMResponse(
            content=json.dumps({"confidence_score": 0.3}),
            model="test-model",
            finish_reason="stop",
        )
        config = FakeConfigProvider({
            "llm_pipeline_gate_consensus_retries_scoring": 5,
        })
        call_fn = FakeCallFn([retry] * 5)

        ctx: dict[str, Any] = {"task_type": "scoring", "response": response}
        step = make_gate_step(config, call_fn, emitter=None)
        await step(ctx, [], routing)

        assert len(call_fn._calls) == 5


# ---------------------------------------------------------------------------
# Audit event emission (D-17, D-18)
# ---------------------------------------------------------------------------


class TestAuditEvent:
    """llm_confidence_gating event emitted with correct fields."""

    @pytest.mark.asyncio
    async def test_event_emitted_on_high(self, routing: LLMRouting, default_config: FakeConfigProvider) -> None:
        emitter = FakeEmitter()
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.95}),
            model="test-model",
            finish_reason="stop",
        )
        # Contract E1: HIGH auto-accept requires corroboration.
        ctx: dict[str, Any] = {
            "task_type": "scoring",
            "response": response,
            "corroboration_confirmed": True,
        }

        call_fn = FakeCallFn([])
        step = make_gate_step(default_config, call_fn, emitter=emitter)
        await step(ctx, [], routing)

        assert len(emitter.events) == 1
        event = emitter.events[0]
        assert event.stage == "llm_confidence_gating"
        assert event.details["confidence_score"] == 0.95
        assert event.details["confidence_level"] == "HIGH"
        assert event.details["flagged"] is False
        assert event.details["consensus_attempted"] is False

    @pytest.mark.asyncio
    async def test_event_emitted_on_reject(self, routing: LLMRouting, default_config: FakeConfigProvider) -> None:
        emitter = FakeEmitter()
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.05}),
            model="test-model",
            finish_reason="stop",
        )
        ctx: dict[str, Any] = {"task_type": "scoring", "response": response}

        call_fn = FakeCallFn([])
        step = make_gate_step(default_config, call_fn, emitter=emitter)

        with pytest.raises(ConfidenceRejectedError):
            await step(ctx, [], routing)

        # Audit event emitted before raising
        assert len(emitter.events) == 1
        event = emitter.events[0]
        assert event.details["confidence_level"] == "REJECT"

    @pytest.mark.asyncio
    async def test_event_fields_complete(self, routing: LLMRouting) -> None:
        emitter = FakeEmitter()
        response = LLMResponse(
            content=json.dumps({"confidence_score": 0.6}),
            model="test-model",
            finish_reason="stop",
        )
        config = FakeConfigProvider()
        ctx: dict[str, Any] = {"task_type": "scoring", "response": response}

        call_fn = FakeCallFn([])
        step = make_gate_step(config, call_fn, emitter=emitter)
        await step(ctx, [], routing)

        event = emitter.events[0]
        details = event.details
        required_fields = [
            "task_type", "model_id", "confidence_score", "confidence_level",
            "flagged", "consensus_attempted", "consensus_retries",
            "consensus_strategy", "consensus_winner_score",
        ]
        for f in required_fields:
            assert f in details, f"Missing field: {f}"


# ---------------------------------------------------------------------------
# Edge case: no response in ctx
# ---------------------------------------------------------------------------


class TestGateGuard:
    """Gate step returns immediately when no response in ctx."""

    @pytest.mark.asyncio
    async def test_no_response_noop(self, routing: LLMRouting, default_config: FakeConfigProvider) -> None:
        ctx: dict[str, Any] = {"task_type": "scoring"}
        call_fn = FakeCallFn([])
        step = make_gate_step(default_config, call_fn, emitter=None)
        await step(ctx, [], routing)

        assert "confidence" not in ctx


# ---------------------------------------------------------------------------
# Pipeline integration tests (Plan 02)
# ---------------------------------------------------------------------------


class FakeDisableableConfigProvider:
    """Config provider where gate step can be toggled on/off per task_type."""

    def __init__(
        self,
        overrides: dict[str, Any] | None = None,
        disabled_steps: dict[str, bool] | None = None,
    ) -> None:
        self._registry = FakeConfigRegistry(overrides)
        self._disabled_steps = disabled_steps or {}

    async def is_step_enabled(self, step: str, task_type: str) -> bool:
        key = f"{step}_{task_type}"
        if key in self._disabled_steps:
            return not self._disabled_steps[key]
        return True

    async def resolve_fail_mode(self, step: str, task_type: str) -> str:
        return "open"


class TestGatePipelineIntegration:
    """Integration tests: gate step running inside PipelineRunner.

    These tests exercise the gate step through the actual PipelineRunner,
    proving end-to-end behavior including the response re-read fix (D-15)
    and _enrich_response propagation.
    """

    @pytest.mark.asyncio
    async def test_high_confidence_passes_through_pipeline(self, routing: LLMRouting) -> None:
        """HIGH response passes through pipeline with confidence=HIGH in enriched LLMResponse."""

        config = FakeConfigProvider()
        runner = PipelineRunner(config_provider=config)

        primary_response = LLMResponse(
            content=json.dumps({"result": "ok", "confidence_score": 0.95}),
            model="test-model",
            finish_reason="stop",
        )

        # Gate step's consensus call_fn (unused for HIGH)
        consensus_call_fn = FakeCallFn([])
        gate_step = make_gate_step(config, consensus_call_fn, emitter=None)

        # Contract E1: HIGH auto-accept requires a corroboration signal
        # from an upstream step. Register a fake ``validate`` step that
        # seeds ``ctx["evidence_validation"]`` with a passing report; the
        # ordering in POST_CALL_STEPS guarantees it runs before gate.
        async def fake_validate_step(
            ctx: dict[str, Any],
            messages: list[dict[str, Any]],
            routing: LLMRouting,
        ) -> None:
            ctx["evidence_validation"] = {
                "citations_found": 1,
                "citations_valid": 1,
                "citations_hallucinated": 0,
                "hallucinated_ids": [],
                "overall_pass": True,
                "results": [],
            }

        runner.register("validate", fake_validate_step)
        runner.register("gate", gate_step)

        # Primary call_fn for pipeline.run()
        async def primary_call_fn(**kwargs: Any) -> LLMResponse:
            return primary_response

        response, ctx = await runner.run(
            task_type="scoring",
            messages=[{"role": "user", "content": "score this"}],
            routing=routing,
            call_fn=primary_call_fn,
            call_kwargs={},
        )

        # Pipeline returns the response
        assert response.content == primary_response.content
        assert ctx["confidence"] == "HIGH"

        # Enrich to verify confidence flows to LLMResponse
        enriched = _enrich_response(response, ctx)
        assert enriched.confidence == "HIGH"

    @pytest.mark.asyncio
    async def test_reject_propagates_through_pipeline(self, routing: LLMRouting) -> None:
        """REJECT response raises ConfidenceRejectedError through pipeline (NOT swallowed by fail-open)."""

        config = FakeConfigProvider()
        runner = PipelineRunner(config_provider=config)

        # Empty content -> heuristic score 0.1 -> REJECT with default thresholds (reject=0.2)
        primary_response = LLMResponse(
            content="",
            model="test-model",
            finish_reason="stop",
        )

        consensus_call_fn = FakeCallFn([])
        gate_step = make_gate_step(config, consensus_call_fn, emitter=None)
        runner.register("gate", gate_step)

        async def primary_call_fn(**kwargs: Any) -> LLMResponse:
            return primary_response

        with pytest.raises(ConfidenceRejectedError, match="below threshold"):
            await runner.run(
                task_type="scoring",
                messages=[],
                routing=routing,
                call_fn=primary_call_fn,
                call_kwargs={},
            )

    @pytest.mark.asyncio
    async def test_gate_response_replacement_flows_through(self, routing: LLMRouting) -> None:
        """Consensus replaces ctx['response'] and pipeline returns the new response (D-15 fix)."""

        # Thresholds: reject=0.1, medium=0.6, high=0.9
        config = FakeConfigProvider({
            "llm_pipeline_gate_reject_threshold_scoring": 0.1,
            "llm_pipeline_gate_medium_threshold_scoring": 0.6,
            "llm_pipeline_gate_high_threshold_scoring": 0.9,
            "llm_pipeline_gate_consensus_retries_scoring": 2,
        })
        runner = PipelineRunner(config_provider=config)

        # Primary response: score 0.3 -> LOW (between reject=0.1 and medium=0.6)
        primary_response = LLMResponse(
            content=json.dumps({"text": "low quality", "confidence_score": 0.3}),
            model="test-model",
            finish_reason="stop",
        )

        # Consensus calls return HIGH quality responses
        consensus_winner = LLMResponse(
            content=json.dumps({"text": "high quality", "confidence_score": 0.8}),
            model="test-model",
            finish_reason="stop",
        )
        consensus_call_fn = FakeCallFn([consensus_winner, consensus_winner])

        gate_step = make_gate_step(config, consensus_call_fn, emitter=None)
        runner.register("gate", gate_step)

        async def primary_call_fn(**kwargs: Any) -> LLMResponse:
            return primary_response

        response, ctx = await runner.run(
            task_type="scoring",
            messages=[{"role": "user", "content": "score this"}],
            routing=routing,
            call_fn=primary_call_fn,
            call_kwargs={},
        )

        # Pipeline should return the consensus winner, NOT the original
        assert response is not primary_response
        assert response is consensus_winner
        assert "high quality" in response.content

    @pytest.mark.asyncio
    async def test_consensus_inherits_run_and_team_id_from_pipeline(
        self, routing: LLMRouting
    ) -> None:
        """run_id + team_id thread run() -> ctx -> gate -> consensus inner call (#38)."""
        config = FakeConfigProvider({
            "llm_pipeline_gate_reject_threshold_scoring": 0.1,
            "llm_pipeline_gate_medium_threshold_scoring": 0.6,
            "llm_pipeline_gate_high_threshold_scoring": 0.9,
            "llm_pipeline_gate_consensus_retries_scoring": 1,
        })
        runner = PipelineRunner(config_provider=config)

        primary_response = LLMResponse(
            content=json.dumps({"text": "low", "confidence_score": 0.3}),
            model="test-model",
            finish_reason="stop",
        )
        retry = LLMResponse(
            content=json.dumps({"text": "still low", "confidence_score": 0.3}),
            model="test-model",
            finish_reason="stop",
        )
        consensus_call_fn = FakeCallFn([retry])
        runner.register("gate", make_gate_step(config, consensus_call_fn, emitter=None))

        async def primary_call_fn(**kwargs: Any) -> LLMResponse:
            return primary_response

        await runner.run(
            task_type="scoring",
            messages=[{"role": "user", "content": "score this"}],
            routing=routing,
            call_fn=primary_call_fn,
            call_kwargs={},
            run_id="run-42",
            team_id="team-xyz",
        )

        assert len(consensus_call_fn._calls) == 1
        assert consensus_call_fn._calls[0]["run_id"] == "run-42"
        assert consensus_call_fn._calls[0]["team_id"] == "team-xyz"

    @pytest.mark.asyncio
    async def test_medium_flagged_enriches_response(self, routing: LLMRouting) -> None:
        """MEDIUM response is flagged correctly and enriched into LLMResponse."""

        config = FakeConfigProvider()
        runner = PipelineRunner(config_provider=config)

        # Score 0.65 -> MEDIUM with default thresholds (medium=0.5, high=0.8)
        primary_response = LLMResponse(
            content=json.dumps({"result": "ok", "confidence_score": 0.65}),
            model="test-model",
            finish_reason="stop",
        )

        consensus_call_fn = FakeCallFn([])
        gate_step = make_gate_step(config, consensus_call_fn, emitter=None)
        runner.register("gate", gate_step)

        async def primary_call_fn(**kwargs: Any) -> LLMResponse:
            return primary_response

        response, ctx = await runner.run(
            task_type="scoring",
            messages=[],
            routing=routing,
            call_fn=primary_call_fn,
            call_kwargs={},
        )

        assert ctx["confidence"] == "MEDIUM"
        assert ctx["confidence_flagged"] is True

        # Enrich and verify
        enriched = _enrich_response(response, ctx)
        assert enriched.confidence == "MEDIUM"
        assert enriched.pipeline_metadata is not None
        assert enriched.pipeline_metadata["confidence_gating"]["flagged"] is True

    @pytest.mark.asyncio
    async def test_gate_disabled_via_config_skips(self, routing: LLMRouting) -> None:
        """Gate step disabled via config: step skipped, no confidence in ctx."""

        config = FakeDisableableConfigProvider(
            disabled_steps={"gate_scoring": True},
        )
        runner = PipelineRunner(config_provider=config)

        # Low confidence content that would be REJECT if gate ran
        primary_response = LLMResponse(
            content="",
            model="test-model",
            finish_reason="stop",
        )

        consensus_call_fn = FakeCallFn([])
        gate_step = make_gate_step(config, consensus_call_fn, emitter=None)
        runner.register("gate", gate_step)

        async def primary_call_fn(**kwargs: Any) -> LLMResponse:
            return primary_response

        response, ctx = await runner.run(
            task_type="scoring",
            messages=[],
            routing=routing,
            call_fn=primary_call_fn,
            call_kwargs={},
        )

        # Gate was skipped -- no confidence key
        assert "confidence" not in ctx
        # Response passes through unchanged
        assert response.content == ""
