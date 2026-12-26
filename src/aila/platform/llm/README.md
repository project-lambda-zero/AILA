# Platform LLM Package

## Purpose and scope

`aila.platform.llm` owns the platform's OpenAI-compatible asynchronous client and its local controls: task-based model routing, structured output, native tool loops, retry and cancellation boundaries, token/dollar accounting, request correlation, reasoning-response idempotency, data handling, pipeline steps, endpoint/model health, and audit seals.

The package does not contain an inference server, provider credentials, module tool allowlists, or prompt-lifecycle policy. Those belong to deployment configuration, feature modules, `platform.sessions`, `platform.prompts`, `platform.eval`, and `platform.lifecycle`.

The operational guide is [LLM Integration](../../../../docs/LLM_INTEGRATION.md). This README focuses on package contracts and change hazards.

## Current contents

| Module | Responsibility |
|---|---|
| `client.py` | `AilaLLMClient`, immutable `LLMResponse`, provider pooling, retries, JSON handling, streaming, native tool execution, and session hooks |
| `config.py` | `LLMConfigProvider`, frozen `LLMRouting`, secret/model/output/tool configuration, and pipeline settings |
| `errors.py` | Retryable and intentional LLM failure types |
| `cancellation.py` | Process-local cancellation tokens checked at supported retry and tool boundaries |
| `pipeline.py` | Ordered classify, validate, gate, verify, and seal steps, including nested-call recursion guards |
| `classify.py` | Pattern-based PUBLIC, INTERNAL, and RESTRICTED classification and redaction |
| `validate.py` | Module evidence-validator protocol and aggregate citation reports |
| `gate.py` | Confidence extraction, calibration, thresholds, corroboration, and bounded consensus |
| `verify.py` | Optional blind second-model verification and persisted comparison records |
| `seal.py`, `encrypt.py` | HMAC audit seals, optional content storage/encryption, drift/canary feed, and retention |
| `cost.py`, `cost_record.py` | Pricing validation, run budgets, durable cost/context-calibration records, and cost writes |
| `budget_alert.py`, `human_cost.py` | Team monthly budget checks and separate human-effort estimates |
| `run_memory.py` | Run-scoped process memory with durable token-counter seeding and terminal cleanup |
| `idempotency_cache.py` | Explicit request-key cache used by reasoning/idempotent wrappers, with expiry and cleanup |
| `correlation.py` | Ambient investigation, branch, turn, user, module, prompt, and canary attribution |
| `health_router.py`, `drift.py` | Endpoint health, optional Redis sharing, model drift observations, and fallback bias |
| `prompt_layout.py` | Immutable-prefix layout helpers, provider cache annotations, and cache-use metrics |
| `sanitize.py`, `untrusted.py` | Explicit input/output cleanup and nonce fences for third-party tool bytes |

Public imports and `__all__` are defined in `__init__.py`. Internal helpers and storage models are not a stable module-author API merely because they are importable.

## Prerequisites and construction

Production construction requires:

- a registered platform `ConfigRegistry` schema;
- a `SecretStore` containing `provider/openai_api_key`, or `OPENAI_API_KEY`;
- an OpenAI-compatible base URL and model id;
- prompt and completion token prices when configured-pricing enforcement is enabled;
- PostgreSQL for durable budgets, costs, idempotency, verification, drift, and seals;
- optional Redis for shared endpoint-health markers.

Use the runtime-built client. `build_platform_runtime` attaches `CostTracker`, `RunMemory`, the event bus, and every pipeline step. Constructing a bare client in feature code would omit that wiring and create another connection pool.

```python
response = await runtime_model.chat_structured(
    "scoring",
    messages,
    ResultModel,
    run_id=run_id,
    team_id=team_id,
)
if response.disabled:
    return disabled_result
result = ResultModel.model_validate_json(response.content)
```

Call `await client.aclose()` from owner shutdown. API lifespan and worker shutdown already do this for the runtime-owned client. Synchronous wrappers are CLI-only and reject use inside a running event loop.

## Key contracts

### Routing and provider calls

A task type selects model, context window, output reservation, temperature, tool rounds, and tool timeout. A pinned prompt bundle can override a task's model. Ordered fallback models are consulted for drift bias; endpoint health is tracked separately.

The provider pool is keyed by API-key hash, base URL, and timeout. Do not log `LLMRouting.api_key` or place it in checkpoints. Configuration reads use registry semantics and caching, not an instant process-wide configuration broadcast.

Structured calls use strict JSON Schema where possible. Open mapping schemas may fall back to `json_object` plus a schema prompt. `chat_structured` returns validated JSON text, not a Pydantic object, and spends a bounded number of correction attempts.

### Native tools and execution hooks

A positive resolved tool-step budget is required. Tool results are summarized to a byte budget and fenced as untrusted data. An attempted mutation whose outcome is unknown must block blind outer retry. Tool counters on responses and errors are part of that safety contract.

Session-owned `ChatExecutionHooks` persist redacted checkpoints and ordered tool events, authorize opaque attachment reads, and durably suspend on `ask_user`. They are not general post-processing callbacks. Keep provider-order checkpoints and pending tool-call ids intact when changing this path.

`on_content` streams final content only; intermediate tool-round prose is not a final answer. Cancellation currently stops at retry, correction, and tool boundaries. It does not abort an in-flight provider HTTP request.

### Idempotency is opt-in

`AilaLLMClient.chat*` does not implicitly populate `llm_idempotency_cache`. The reasoning turn runner and `platform.agents.idempotent_llm` build a key, validate hits, and store successful decisions. Cache failures fall back to live calls, so the cache is a retry-efficiency mechanism, not an exactly-once lock.

A key must cover every semantic input. The turn runner includes investigation, branch, turn, and a system/user prompt hash. A different caller with model, tool, or external-state inputs must include those directly or in its supplied hash material.

Cached rows normally expire after seven days. Do not cache disabled or failed responses. A hit avoids a provider call and therefore does not represent new provider spend.

### Budget and attribution invariants

Pricing validation and run-budget checks happen before dispatch. Run ceilings are finite and positive; `_no_run` calls skip only the per-run token ceiling, not pricing or durable recording. Durable cost rows seed run-memory counters after restart.

After each successful primary or nested call, the client writes cost and telemetry independently of provider retry. A cost-write fault must not cause another provider request. Monthly team-budget logic runs after the cost commit, so an exception after a call must never be interpreted as proof that no charge occurred.

Use `resolve_run_id` and `correlation_scope` rather than inventing attribution. Agent investigations use investigation id as `run_id`. User id can be absent on workers; module id uses an explicit no-module sentinel outside feature runtimes. Live investigation totals come from the cost aggregation service, not solely from a materialized column.

### Pipeline behavior

The default chain is:

```text
classify -> provider/tool call -> validate -> gate -> verify -> seal
```

The runtime registers all steps. Verify is disabled by default; the others are enabled. Unexpected exceptions in security-critical steps default to fail-closed. Classification blocks and confidence rejects always propagate.

Evidence validation records its report but does not reject solely because `overall_pass` is false. Gate confidence remains model/calibrator derived; uncorroborated HIGH is capped at MEDIUM. Verify sends the original messages to a separately configured model and records agreement, not truth.

Nested gate/verify calls use `_inner_call`, retain cost attribution, and run the nested pipeline without gate or verify. Preserve that recursion guard and cost path when adding nested model use.

Seals cover raw response output before final output sanitization. They provide keyed integrity evidence, not factual validation. Content storage is task-opt-in. The current encryption error path can store plaintext after an encryption failure, so enabling content storage always expands the sensitive-data footprint.

### Data controls and limits

Classification is a bounded regex control, not comprehensive DLP. `transparent` posture bypasses it; `paranoid` redacts restricted matches. `sanitize_input` runs at explicit call sites, while response enrichment applies output cleanup. Tool fences mark data boundaries but cannot make malicious evidence reliable.

`data_direction_default` and `llm_data_direction_{task_type}` currently resolve metadata only. They do not enforce network isolation. Egress restrictions belong to the configured gateway and deployment.

`prompt_layout.py` supports current provider prompt-cache annotations and usage metrics. This is not an AILA-managed cross-request KV cache. Stable-prefix reordering remains feature-gated.

## Evaluation and lifecycle boundaries

The implemented evaluation and lifecycle packages sit beside this package:

- `platform.eval` scores benchmark cases, performs frozen-input decision replay, evaluates retrieval, calibrates confidence, and supplies judge bias/calibration tools.
- `platform.lifecycle` owns evaluation/approval/promotion journals, rollback, shadow reports, and canary assignments/holds.
- `platform.prompts` owns immutable prompt versions and aliases.

An evaluation pass alone never promotes a prompt. Promotion also requires the lifecycle quorum. Shadow execution is off the live path; canary promotion still uses the normal evaluation and approval gates.

Drift recording in the seal step is observational and sample-driven. It can bias configured fallback selection and hold a canary, but it is not a continuous eval service.

## Future work versus implemented behavior

The following must remain explicit in reviews:

- **Implemented:** OpenAI-compatible HTTP calls, provider-native prompt-cache annotations, bounded native tools, boundary cancellation, explicit idempotency, durable cost records, pipeline seals, eval/replay, and lifecycle controls.
- **Not implemented here:** a self-hosted vLLM/SGLang/TensorRT serving engine, AILA-managed KV-block reuse, forced mid-request cancellation, or automatic exactly-once execution of arbitrary tools.
- **Future serving guard:** before adding self-hosted automatic prefix caching, add a regression benchmark comparing cache-disabled and cache-enabled judge/critic verdicts over at least three sibling candidates and stable seeds. Measure agreement, rank stability, and calibration. Any selective-recompute mode is a separate arm and must meet a documented parity threshold. That benchmark is not currently present and must not be described as an existing CI gate.
- **Configuration guard:** a future prefix-cache rollout should be disabled by default and identify which prompt classes bypass or selectively recompute cached prefixes. Provider cache annotations already present in `client.py` do not prove parity for a future serving cache.

## Focused verification

Run the package tests for client changes, then only the neighboring suites affected by the change:

```bash
python -m pytest tests/platform/llm -q
python -m pytest tests/platform/test_idempotent_llm.py -q
python -m pytest tests/platform/eval tests/platform/lifecycle -q
```

Use injected fake clients for ordinary replay and lifecycle tests. Live provider calls require explicit configuration and authorization; unit tests do not establish provider schema compatibility, actual prices, or production latency.

## Related documentation

- [LLM Integration](../../../../docs/LLM_INTEGRATION.md)
- [MCP Integration and Tool Arsenal](../../../../docs/MCP_ARSENAL.md)
- [Data Protection](../../../../docs/DATA_PROTECTION.md)
- [Config Registry](../../../../docs/CONFIG_REGISTRY.md)
- [Platform Internals](../../../../docs/PLATFORM_INTERNALS.md)
