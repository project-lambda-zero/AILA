# LLM Integration

This guide describes the implemented platform LLM path: the OpenAI-compatible async client, task-based routing, tool execution, retry-safe reasoning calls, budgets and attribution, pipeline controls, evaluation, prompt lifecycle, drift, and audit seals. It does not describe a separate provider SDK or a self-hosted model server.

For package layout and contributor constraints, see [the LLM package README](../src/aila/platform/llm/README.md). For registry semantics and environment names, see [Config Registry](CONFIG_REGISTRY.md).

## 1. Client entry points

The runtime builds one `AilaLLMClient` with a `ConfigRegistry` and `SecretStore`, attaches `CostTracker` and the domain-event bus, and registers pipeline steps. Module code normally receives the same client as `runtime_model`; it should not create a second provider client.

```python
from aila.platform.llm import AilaLLMClient, LLMResponse

async def summarize(client: AilaLLMClient, text: str, run_id: str) -> str:
    response: LLMResponse = await client.chat(
        "synthesis",
        [{"role": "user", "content": text}],
        run_id=run_id,
    )
    if response.disabled:
        raise RuntimeError("LLM is disabled by the operator")
    return response.content
```

The primary API is asynchronous:

| Method | Result contract |
|---|---|
| `chat(task_type, messages, ...)` | Text, finish reason, usage, and optional tool-loop counters. |
| `chat_json(task_type, messages, schema, ...)` | A JSON string. Strict JSON Schema is attempted first; extraction and repair handle fences or surrounding prose. |
| `chat_structured(task_type, messages, model_class, ...)` | JSON validated against a Pydantic model. Invalid results enter a bounded correction loop. |
| `resolve_model(task_type)` | The model selected by the same routing rules used for a call. |
| `resolve_routing(task_type)` | The frozen `LLMRouting`, including model, context window, output cap, and tool limits. |
| `aclose()` | Close pooled provider connections during API or worker shutdown. |

`chat_sync`, `chat_json_sync`, and `chat_structured_sync` are CLI-only wrappers around `asyncio.run`. They raise if called while an event loop is running and expose only the basic tool, run, and team arguments. Use the async methods in FastAPI, workers, and agents.

`LLMResponse` is immutable. Important fields are:

- `content`, `model`, `usage`, and `finish_reason` for the provider result.
- `disabled=True` for the operator kill switch. The client returns this response instead of raising `LLMDisabledError`.
- `classification`, `confidence`, `seal_id`, and `pipeline_metadata` for pipeline outcomes.
- `tools_attempted`, `tools_succeeded`, `tools_failed`, `tools_pending`, and `tools_unknown` for native tool-loop outcomes.

Pipeline confidence and evidence metadata are observations, not proof that a statement is correct. Consumers must still apply their domain acceptance rules.

## 2. Model and request configuration

All operator configuration is in the `platform` namespace. The normal registry chain is environment, persisted value, then schema default. Registry caching and cross-process invalidation mean a change is not a guaranteed zero-delay update on every process.

### Route resolution

A pinned prompt bundle may explicitly override the model for a task. Otherwise the client resolves the following values:

| Setting | Task-specific key | Fallback |
|---|---|---|
| Model | `llm_model_{task_type}` | `llm_default_model`, then the code fallback |
| Alternate models | `llm_model_{task_type}_fallback` | Ordered comma-separated candidates used for drift bias |
| Output tokens | `llm_max_tokens_{task_type}` | `llm_default_max_tokens` |
| Context window | `llm_context_window_tokens_{task_type}` | `llm_default_context_window_tokens`, then 32768 |
| Temperature | `llm_temperature_{task_type}` | `llm_default_temperature`, then 0.0 |
| Native tool rounds | `llm_max_tool_steps_{task_type}` | 0, which disables the loop |
| Tool timeout | `llm_tool_timeout_s_{task_type}` | `llm_tool_timeout_s`, then 300 seconds |

`llm_base_url` selects one OpenAI-compatible endpoint and defaults to OpenRouter. The API key comes from `SecretStore` at provider scope key `openai_api_key`, then `OPENAI_API_KEY`. A missing key is a non-retryable configuration error. The key name does not restrict the base URL to OpenAI.

`LLMRouting.max_input_tokens` is the configured context window minus the output reservation. It is a prompt-fitting contract, not a provider guarantee that the configured window is accurate.

The shipped schema defaults include a 32768-token output cap, temperature 0.0, three provider attempts, a 180-second provider timeout, and three structured-output attempts. Models matching the configured rejection markers omit `temperature`. `AILA_LLM_MODELS_REJECTING_TEMPERATURE` can override those markers.

### Per-call narrowing

`chat` and `chat_json` accept `max_output_tokens`; a positive value can only lower the route's output cap. They also accept `max_tool_steps` and `initial_tool_steps` for bounded native tool conversations. Resume callers must account for already-consumed rounds. A caller cannot raise the operator's route ceiling through these arguments.

### Health and drift-aware selection

Provider successes and failures update endpoint health. With `llm_health_router_redis_shared=True` and Redis configured, unhealthy endpoint markers can be shared across workers; otherwise health is process-local. Model fallback selection also consumes drift observations for `(model, task_type)`. An ordered fallback list is required for model drift bias. If every candidate is degraded, the primary remains the default rather than silently dropping work.

## 3. Structured output and errors

`chat_json` sends strict `json_schema` output when no tools are active. Declared object properties are made required and closed recursively, while free-form mapping objects remain open. If a provider rejects a schema containing an open object, the client retries in `json_object` mode with an explicit schema hint. The fallback does not provide provider-side schema enforcement.

`chat_structured` validates each response with `model_validate`. The default budget is three total attempts. Corrections include the Pydantic error and, when available, extracted partial JSON. Usage is accumulated across attempts, but the returned `content` remains JSON; the method does not return the Pydantic instance.

Relevant failures include:

| Error | Meaning |
|---|---|
| `LLMError` | Provider or response failure; inspect `retryable` and tool-outcome counters. |
| `LLMTruncationError` | JSON remained invalid after a `length` finish. Increase the output reservation or reduce the response shape. |
| `BudgetExceededError` | A finite run or team budget stopped the work. |
| `ClassificationBlockedError` | Restricted input was blocked before provider dispatch. |
| `ConfidenceRejectedError` | The gate discarded a response below its reject threshold. |
| `LLMCancelledError` | A cancellation token stopped processing at a supported boundary. |

Provider retries are intentionally short: three attempts with exponential backoff by default. Retryable HTTP statuses include 408, 425, and 429, plus recognized transient provider failures. Ordinary non-retryable 4xx responses fail immediately. A retry is blocked after streamed content or an attempted tool with unknown side effects, so recovery cannot blindly repeat a mutation.

Cancellation is boundary-based. The current provider HTTP request is not forcibly aborted; retry boundaries, structured-correction boundaries, and native tool steps observe the token.

## 4. Native tools and streaming

Pass OpenAI-format tool definitions together with an async `tool_executor(name, arguments)`. The loop is disabled unless the resolved tool-step budget is positive. Each executor call has a timeout. Results are bounded and summarized, then wrapped in nonce-based untrusted-data fences before the next provider request. The default per-result history budget is 32 KiB, configurable with `llm_tool_result_max_bytes` and task-specific overrides.

`on_content` enables provider streaming for final answer content. Intermediate prose before tool calls is not emitted as the final answer. Streaming does not replace persistence or make partial JSON valid.

Tool outcome counters matter for error handling. A timeout or exception after dispatch is `unknown`, not safely retryable. Explicit result payloads can be classified as ready, failed, or pending. Callers must reconcile pending or unknown mutations through the owning tool system.

## 5. Session execution hooks

The interactive session path can supply `ChatExecutionHooks` and `checkpoint_metadata`. These hooks are implemented by the session layer, not by `PipelineRunner`:

- `on_checkpoint` persists an exact but redacted provider-conversation snapshot before calls and after tool progress.
- `on_tool_event` records started, completed, and failed tool events in provider order.
- `ask_user` durably stores a question and suspends the turn. It must be the only tool call in that provider response.
- `read_attachment` authorizes an opaque attachment identifier and optional chunk or range. It never accepts a filesystem path.

Checkpoints contain redacted protocol content, not credentials. Tool arguments, results, and errors are redacted and bounded before hook persistence. Resume uses `ChatTurnResume`, the saved checkpoint, the outstanding tool-call id, and the answer; it is not a generic mechanism for replaying arbitrary completed tools.

## 6. Retry-safe idempotency

The generic `chat` methods do not automatically cache every request. The reasoning turn runner and `idempotent_llm_call` use the separate `llm_idempotency_cache` service.

A reasoning-turn key hashes:

```text
investigation id, branch id, turn number, SHA-256(system prompt + NUL + user prompt)
```

`make_request_key` hashes NUL-separated parts and canonical JSON for dictionary and list parts. Exotic values must be serialized by the caller. Do not omit a semantic input from the key: model route, prompt version, tools, or state that changes the decision must be represented directly or through the supplied prompt hash.

On a hit, the cached decision is validated before use and no provider call is made. On a miss, a successful decision is stored in the same post-call transaction as the reasoning message and branch update. Failed or disabled calls are not cached. Lookup and write failures are logged and fall back to live execution, so this cache improves retry efficiency but is not a distributed exactly-once lock.

Rows default to seven-day expiry. The worker reaper removes expired rows and supports investigation cleanup. Cached model decisions may contain sensitive results, so database access and retention policy remain part of the data boundary.

## 7. Budgets, prices, and attribution

### Token and dollar limits

Before provider dispatch, the client validates model pricing and checks the run token budget. `llm_budget_max_total_tokens_{task_type}` overrides `llm_budget_max_total_tokens_default`. Ceilings must be positive; zero is not an unlimited run budget. Durable cost rows seed the in-memory counters after worker restart, allowing sibling workers to enforce against recorded usage.

Calls without an explicit or ambient investigation run id use the `_no_run` ledger and skip the per-run token ceiling. They are still recorded and still subject to pricing policy.

Pricing keys use a normalized lowercase model slug:

```text
llm_cost_per_1k_prompt_{model_slug}
llm_cost_per_1k_completion_{model_slug}
```

Rates are USD per 1,000 tokens. By default, both finite non-negative values are required before dispatch. Explicit zero rates are valid. If `llm_require_configured_pricing` is deliberately disabled, unpriced calls retain zero stored cost and `pricing_status="unpriced"`; they are not evidence of free usage.

A team can also set `llm_monthly_budget_usd_{team_id}`. The monthly check emits an 80 percent warning and raises at the configured ceiling. This check runs after a cost record commits, so callers must not interpret an exception as permission to repeat the just-completed provider call.

### Ledger and investigation totals

Each successful primary or nested model call writes an `LLMCostRecord` with model, task, tokens, cost status, duration, and available attribution:

- explicit or ambient `run_id`, plus optional `team_id`;
- authenticated `user_id` when a user request exists;
- ambient module id, investigation id, branch id, and turn number;
- prompt content hash and resolved prompt version when available.

Worker-originated calls can legitimately have no user id. Platform calls use the no-module sentinel rather than borrowing a feature module's identity. Cost persistence failures are logged and do not convert a successful provider response into another provider attempt.

Agent turns use the investigation id as `run_id`. `compute_live_investigation_cost` is the live aggregation path; do not rely only on a previously materialized total column. The same write path accrues the investigation's LLM stream when a matching investigation exists.

Admin interaction records retain only short prompt and response previews. Avoid putting secrets into prompts even when full seal-content storage is disabled.

## 8. Processing pipeline

The runtime registers all five steps. Default order is:

```text
classify -> provider/tool call -> validate -> gate -> verify -> seal
```

| Step | Default | Implemented behavior |
|---|---|---|
| `classify` | Enabled | Classifies string message content as PUBLIC, INTERNAL, or RESTRICTED; blocks or redacts restricted input according to posture and task config. |
| `validate` | Enabled | Runs module-contributed `EvidenceValidator` implementations and records citation results. A failed `overall_pass` is metadata, not an automatic block by itself. |
| `gate` | Enabled | Extracts and calibrates confidence, flags or rejects responses, and can run bounded consensus calls. Uncorroborated HIGH is capped at MEDIUM. |
| `verify` | Disabled | When enabled and below threshold, calls a configured second model with the original messages, then records agreement or review status. |
| `seal` | Enabled | Persists a tamper-evident HMAC chain record and feeds drift/canary observations. |

Use `llm_pipeline_{step}_{task_type}` for enablement and `llm_pipeline_{step}_fail_mode_{task_type}` for `open` or `closed`. Security-critical steps default to fail-closed for unexpected step exceptions. Intentional classification and confidence rejections always propagate.

Task-specific `llm_pipeline_pre_call_steps_{task_type}` and `llm_pipeline_post_call_steps_{task_type}` can select and reorder known steps. Unknown names are dropped with a warning; an empty or invalid effective list falls back to the default. This is configuration, not a plugin mechanism for arbitrary new step names.

Gate consensus and verification use nested client calls so their tokens and costs are recorded. Nested pipelines skip `gate` and `verify` to prevent recursion but still run classify, validate, and seal when enabled.

## 9. Data controls

Controls compose, but none turns untrusted text into trusted instructions:

1. **Classification** recognizes a bounded built-in pattern set, including private IP ranges, public IPs, hostnames, private-key headers, and credential assignments. It is not a complete DLP engine.
2. **Posture** is `standard` by default. `transparent` skips classification and marks prompts PUBLIC. `paranoid` redacts restricted matches instead of blocking. Standard mode uses `llm_pipeline_classify_restricted_behavior_{task_type}=fail|redact`, defaulting to `fail`.
3. **Input sanitization** is applied at explicit call sites to strip known injection markers and Unicode obfuscation. It is not a standalone pipeline slot in the default chain.
4. **Untrusted fences** isolate native tool results with per-call nonces and escape embedded fence markers. MCP observables also receive recursive sanitization before entering case state.
5. **Output sanitization** removes recognized XSS patterns and control characters before the caller receives the response. The audit seal covers the raw response before this display-oriented cleanup.
6. **Bounded history** summarizes oversized tool results instead of appending unbounded payloads.

`llm_data_direction_{task_type}` and `data_direction_default` currently resolve routing metadata only. There is no automatic network policy enforcement behind those values; deployments must enforce local-only or egress restrictions at the gateway and infrastructure boundary.

Seal content storage is off unless `llm_seal_store_content_{task_type}=true`. When enabled, the implementation attempts AES-256-GCM encryption using a key derived from the seal secret, but its current error path can fall back to plaintext. Treat opted-in seal content as sensitive regardless of encryption status. See [Data Protection](DATA_PROTECTION.md) and [Security Model](SECURITY_MODEL.md).

## 10. Seals, drift, evaluation, and lifecycle

### Seals and drift

The seal step computes HMAC-SHA256 over canonical metadata plus input and output hashes. It records model, task, timestamp, classification, confidence, evidence-validation status, posture, and a short key identifier. The secret is auto-generated once when absent and stored through `SecretStore`. A seal demonstrates integrity relative to that key; it does not establish factual correctness.

Seal rows default to 90-day retention. Confidence drift samples are also retained for 90 days and aggregated per target and task. Stable, degrading, and volatile states feed model selection and optional canary hold signals. These processes run on recorded samples, not continuous background model evaluation.

### Evaluation

`platform.eval` contains separate implemented harnesses:

- `EvalRunner.run` scores already-resolved benchmark cases using ECE, per-kind precision and recall, faithfulness, and a strict-beat comparison with the production baseline. A first evaluation can pass without a baseline. It never changes the production alias.
- `ReplayHarness` freezes recorded clock, retrieval, and tool outputs. It replays a candidate twice for determinism and the original prompt once for faithfulness. The default platform bridge can make real provider calls; tests can inject a deterministic client.
- The judge harness provides ECE, Brier score, Wilson intervals, and position/verbosity bias stress tests. Its CLI is `python -m aila.platform.eval.judge_harness --seed <path>`; the bundled seed is a bootstrap fixture, not a comprehensive quality certification.
- Retrieval evaluation has its own benchmark and runner. It does not run implicitly with prompt evaluation.

### Prompt lifecycle

`AgentLifecycleController` owns journaled transitions. `evaluate` records a verdict, `approve` records distinct actors, and `promote` requires both a passing evaluation and the configured approval quorum before changing the production alias. Rollback selects a prior or explicit target version.

Shadow assignments run off the live path and replay recorded turns into aggregate reports. A canary requires an active shadow, receives only its assigned cohort, and records drift/cost samples. Canary promotion still requires evaluation, quorum, and the minimum sample count; hold thresholds do not themselves promote a version.

## 11. Operational checklist

1. Configure the provider secret, base URL, model routes, and accurate context/output limits.
2. Configure prompt and completion prices for every routed and fallback model before enabling cost enforcement.
3. Set finite run and optional team budgets. Pass `run_id` and `team_id`, or establish the proper correlation scope.
4. Keep classification fail-closed for external providers unless a reviewed redaction policy applies.
5. Configure a second model and enable `verify` only where its additional cost and latency are intended.
6. Leave seal-content storage off unless its retention and sensitive-data handling are explicitly required.
7. Close the client at process shutdown and run retention reapers in workers.
8. Treat cached decisions, pending tools, unknown mutation outcomes, drift alerts, and review flags as states requiring handling, not successful completion.

## 12. Focused verification

Use focused tests rather than a live provider for ordinary changes:

```bash
python -m pytest tests/platform/llm -q
python -m pytest tests/platform/test_idempotent_llm.py tests/platform/eval tests/platform/lifecycle -q
```

Provider compatibility, actual charges, and streamed behavior still require a separately authorized live check. Do not use production investigations as test fixtures.

Related documents: [MCP Integration and Tool Arsenal](MCP_ARSENAL.md), [Platform Internals](PLATFORM_INTERNALS.md), and [Module Standard](MODULE_STANDARD.md).
