# Honesty Audit

The honesty audit is a standard-library AST checker for structural dishonesty, dead abstraction, boundary violations, unsafe recovery, and ungated control-plane changes. It complements Ruff, compilation, tests, and code review; it does not prove runtime correctness.

Canonical implementation: `src/aila/tools/honesty_audit.py`. Project suppressions: `honesty_whitelist.py`.

## Run the gate

From the repository root:

```bash
python -m aila.tools.honesty_audit src/aila --whitelist honesty_whitelist.py
```

Other useful forms:

```bash
# Audit one file while developing
python -m aila.tools.honesty_audit src/aila/path/to/file.py --whitelist honesty_whitelist.py

# Repository Make target
make honesty

# Advisory unused-export report, not the per-file gate
python -m aila.tools.honesty_audit src/aila --orphans --whitelist honesty_whitelist.py
```

`make check` includes the honesty gate alongside lint, liveness, liveness-guard, compilation, and workspace type checking. CI invokes the audit explicitly with the project whitelist.

When `--whitelist` is omitted, the CLI searches standard project locations for a whitelist. Use the explicit path in automation so the reviewed suppression file is unambiguous.

## Findings and exit codes

Findings are logged as:

```text
path/to/file.py:LINE: [rule_name] specific message
```

| Exit code | Meaning |
|---|---|
| 0 | No unsuppressed findings. |
| 1 | One or more findings. |
| 2 | Usage error, missing target, or missing explicitly named whitelist. |

The auditor parses source without importing project modules or executing application code. A file with a Python `SyntaxError` is skipped by this checker, so `compileall` remains a required separate gate.

## How to resolve a finding

1. Reproduce it on the narrow file being changed.
2. Read the emitted message and the matching `_check_*` implementation. The implementation is authoritative when a short rule summary is ambiguous.
3. Fix the underlying contract: remove dead parameters, make behavior truthful, route through the owning service, or add the required audit/gate.
4. Do not suppress a finding merely because the pattern is old or widely copied.
5. Use a narrow whitelist entry only for a reviewed false positive or intentional framework contract, with a concrete reason in the whitelist.
6. Run the focused audit again and run the tests covering the changed behavior.

Most per-file checks are deliberately single-file blind. The separate `--orphans` pass is the cross-file exception.

## Rule catalog: functions and ordinary Python

The checker docstring numbers its catalog from 1 to 80. Rules 6, 9, and 15 are currently declarations without a dispatched visitor. The active gate also emits the supplementary `module_imports_session_scope` label described below. The current tree therefore has 78 emitted rule labels, not 80 independently firing numbered rules.

| No. | Rule | Current check and expected remedy |
|---|---|---|
| 1 | `unused_parameter` | Parameter is unused in a concrete function. Remove it or implement its use. Stub, abstract, overload, Protocol, underscore, and recognized framework cases have exemptions. |
| 2 | `misleading_name` | A planner/manager/helper/coordinator/processor/handler-style name only forwards one call. Inline it or use a truthful name. |
| 3 | `docstring_mismatch` | Docstring claims caching or persistence but the body has no corresponding implementation. Implement the claim or correct the docstring. |
| 5 | `dead_isinstance` | `isinstance` repeats a simple builtin annotation on a parameter. Remove the dead branch or correct the type contract. |
| 6 | `redundant_conversion` | Reserved declaration only; no current visitor emits this rule. |
| 7 | `private_in_all` | An underscore-prefixed literal appears in `__all__`. Remove it from the public export list. |
| 8 | `bare_exception_wrap` | `except Exception` destroys the original type by raising `RuntimeError`. Catch specific exceptions or preserve exception chaining/type. |
| 9 | `always_true_default` | Reserved declaration only; no current cross-file visitor emits this rule. |
| 10 | `god_object_dispatch` | The implementation emits at seven or more action-string comparison branches. Split unrelated operations into focused handlers. The implementation threshold overrides the older four-branch summary in the module docstring. |
| 11 | `todo_in_code` | TODO, FIXME, HACK, or XXX comment in scanned source. Complete the work or track it elsewhere and remove the marker. |
| 12 | `silent_exception` | Broad exception handler only passes or assigns a default without logging or re-raising. Surface or explicitly handle the failure. |
| 13 | `production_assert` | Production `assert` disappears under `python -O`. Use explicit validation and exceptions. |
| 14 | `do_nothing_wrapper` | Public function body is only `return other_call(...)`. Inline it unless an actual exemption or meaningful contract applies. |
| 15 | `dead_config_field` | Reserved declaration only; no current visitor emits this rule. |
| 16 | `sync_in_async` | Synchronous `session_scope()` is called directly in an async function. Prefer the platform async path or isolate legitimate synchronous work at its boundary. |
| 24 | `tautological_docstring` | Docstring merely restates the function or class name. Add useful behavior information or remove it. |
| 25 | `commented_out_code` | Comment has the shape of dead Python code outside recognized documentation examples. Delete it. |
| 26 | `except_return_default` | Exception handler returns an empty/default value and hides failure. Propagate, log with an intentional policy, or return a truthful typed result. |
| 27 | `nested_if_collapsible` | Nested single-branch `if` statements can be combined without changing behavior. |
| 28 | `pointless_pass` | Concrete function body is only `pass`. Implement it, remove it, or use a real abstract/stub declaration. |
| 29 | `f_string_no_interpolation` | F-string has no expressions. Use a plain string. |
| 30 | `single_use_variable` | Assignment is immediately returned with no other use. Return the expression directly. |
| 31 | `placeholder_return` | Function only has a docstring and empty dict/list return. Implement or remove the placeholder. |
| 32 | `log_format_concat` | Logging uses eager f-string or concatenation. Use logger argument formatting or structured logging fields. |
| 33 | `broad_exception_catch` | `except Exception` lacks a nearby justification. Narrow the catch or document why the boundary must catch broadly. |

## API, module, and ownership boundaries

| No. | Rule | Current check and expected remedy |
|---|---|---|
| 4 | `import_boundary` | One feature module imports another module's package. Move shared contracts to the platform or use registry/service interfaces. |
| 17 | `api_imports_module_internals` | Guarded API, platform, or storage code imports `aila.modules.*`. Use module protocols, capability lookup, or dependency injection. Authorized discovery/bootstrap exceptions belong in narrowly scoped code and suppressions. |
| 18 | `asyncio_in_module` | Feature module creates its own asyncio/thread-pool offload. Use platform execution services and workers. |
| 19 | `response_model_dict` | FastAPI route uses raw `dict` as its response model. Declare a typed response contract. |
| 20 | `bare_dict_return_endpoint` | Router handler returns a raw dict literal or `dict()` call. Return its typed envelope/model. |
| 21 | `noqa_inline` | Production source contains inline `noqa`. Use the reviewed suppression mechanism where applicable. Alembic side-effect imports and checker-owned files have explicit exemptions. |
| 22 | `http_client_in_module` | Feature module imports a direct HTTP client library. Use the platform HTTP/service boundary. |
| 23 | `direct_db_in_module` | Feature module constructs direct drivers/engines. Use owned repositories and platform persistence services. |
| 44 | `private_platform_import` | Module imports a private platform helper that has a public package export. Import the public contract. |
| 45 | `module_prefix_in_platform_tool_name` | Platform MCP bridge hard-codes a module-prefixed tool name. Derive it from constructor module identity. |
| 46 | `platform_owns_event_vocabulary` | Generic platform event class names module-domain vocabulary. Move the event contract to its domain owner. |
| 47 | `raw_sql_platform_tables` | Module issues raw SQL against `taskrecord` or `workflow_state_cursor`. Use TaskQueue or lifecycle services. |
| 48 | `platform_names_module` | Guarded platform/API/storage code hard-codes a feature module id, module config namespace, or runtime module path. Resolve by capability or inject the module id. |
| 49 | `agent_env_read` | Module agent reads environment directly instead of ConfigRegistry. Use the module's registered configuration path. |
| 70 | `mcp_catalog_placement` | Platform `McpRegistryServiceBase` subclass binds a literal server catalog. Bind the module-owned catalog on the module subclass. |
| 71 | `service_env_read` | Module service reads environment directly. Use ConfigRegistry so database overrides and schema defaults participate. |
| 72 | `platform_hardcodes_strategy_family` | Platform source names a module-owned reasoning strategy literal. Resolve declarations through the module registry. |
| 80 | `module_subprocess_offload` | Module `run_blocking_io` delegates to a local call graph reaching subprocess creation. Move subprocess work to a platform task worker. |
| extra | `module_imports_session_scope` | Module imports `session_scope` or `async_session_scope` from storage. Use the owning platform service/repository boundary. |

## Unified reasoning and persistence contracts

| No. | Rule | Current check and expected remedy |
|---|---|---|
| 34 | `hoisted_enum_redeclared` | VR or malware redeclares a platform-owned shared enum. Import the canonical contract. |
| 35 | `unnamed_derived_constraint` | Unified table hard-codes a unique-constraint name instead of deriving it with `TabledUq`. Use the collision-safe derivation. |
| 36 | `shadowed_platform_base` | Unified table recreates columns supplied by a platform base. Subclass the base rather than drifting from it. |
| 37 | `module_config_schema_base` | Module config subclasses bare `BaseModel`. Use `ModuleConfigBase` and its strict schema behavior. |
| 38 | `service_copy_of_platform` | VR or malware service is a full copy of a platform service. Replace it with a thin binding to shared behavior. |
| 39 | `cost_read_stored_actual` | Lifecycle API reads stored investigation cost as the response total. Aggregate live cost through the platform service. |
| 40 | `lifecycle_handler_bypass_service` | Pause/resume/re-enqueue route writes investigation status directly. Call the platform lifecycle service. |
| 41 | `workflow_state_copy_of_platform` | Module investigation state duplicates a platform state base. Bind the factory instead. |
| 42 | `agent_primitive_reimplementation` | Module agents define a platform-owned steering or intent primitive. Import the shared primitive. |
| 43 | `agent_llm_chat_bypass` | Module agent calls raw LLM chat methods directly. Use the platform idempotent call path. |
| 50 | `static_node_mutation` | A constructed `WorkflowDefinition.states` mapping is mutated. Build the complete static graph at definition time. |
| 51 | `ledger_write_bypass` | Investigation ledger is written outside `LedgerService`. Preserve service-owned idempotency and append-only behavior. |
| 69 | `lifecycle_binding_copy_of_platform` | Module pause/resume binding copies platform lifecycle implementation. Keep only model/enum bindings and delegate. |

## Recovery, self-improvement, and audit gates

| No. | Rule | Current check and expected remedy |
|---|---|---|
| 52 | `fail_open_recovery_path` | Safety, verification, rate-limit, recovery, or finalizer exception path returns a permissive default. Fail closed and surface a signal. |
| 53 | `close_without_infra_classification` | Negative investigation close omits `InfraDeathClassifier`. Distinguish infrastructure death from a clean negative result. |
| 54 | `heal_without_journal` | Recovery mutates run state without a recovery journal/event. Make every heal auditable. |
| 55 | `ungated_self_improvement_write` | Pattern-store write bypasses `ExperienceWriter` and reviewed quorum outcome. Route through the gated writer. |
| 56 | `self_labeled_reward` | Agent runtime assigns its own reward or promotion score. Only reviewer-produced promotion signals are valid. |
| 57 | `unversioned_config_promotion` | Threshold-shaped live config is written without calibration proposal machinery. Use a versioned, reversible proposal. |
| 73 | `structural_self_modification` | Self-improvement code constructs or mutates workflow graphs, nodes, edges, or persona rosters. Keep it to parameter proposals; structural changes require the code lifecycle. |

## Prompt and agent-lifecycle integrity

| No. | Rule | Current check and expected remedy |
|---|---|---|
| 58 | `inline_prompt_literal` | Large multiline module prompt constant bypasses PromptRegistry. Move it to a versioned prompt resource. |
| 59 | `untagged_llm_call` | Raw chat call lacks prompt hash/version correlation or the idempotent wrapper. Add canonical prompt provenance. |
| 60 | `unaudited_alias_flip` | Prompt alias is changed without a matching alias-change row. Use `PromptVersionStore.set_alias`. |
| 61 | `promotion_without_gate` | Production promotion lacks evaluation and quorum gate markers. Delegate to `AgentLifecycleController.promote`. |
| 62 | `untransitioned_stage_change` | Lifecycle stage assignment lacks a transition journal. Record the transition through the lifecycle controller. |
| 63 | `canary_below_min_sample` | Canary promotion lacks a minimum observed-sample gate. Refuse promotion on empty or insufficient evidence. |
| 74 | `unpinned_investigation_prompt` | Agent turn resolves a live prompt alias instead of the investigation pin. Use `resolve_pinned_prompt`. |
| 75 | `adlc_structural_change` | Lifecycle control plane creates graph, roster, or tool structure. ADLC promotes versioned bundles only; code review owns structural changes. |

## Knowledge and retrieval integrity

| No. | Rule | Current check and expected remedy |
|---|---|---|
| 64 | `second_embedding_path` | Embedding provider is constructed outside the canonical embedding/knowledge services. Keep one compatible provider path. |
| 65 | `vector_without_provenance` | Knowledge row supplies an embedding without `model_id`. Record model provenance for re-embedding. |
| 66 | `retrieval_without_gate` | Agent runtime calls raw `retrieve`. Use `retrieve_routed` so relevance and content gates apply. |
| 67 | `unsanitized_retrieved_content` | `retrieve_routed` implementation no longer applies its sanitize/classify gate. Restore the gate before prompt use. |
| 68 | `content_slice_truncation` | Constant slice truncates stored/returned content-family values. Bound display rendering, not canonical content; justify genuine exceptions narrowly. |

## MCP transport and ingest integrity

| No. | Rule | Current check and expected remedy |
|---|---|---|
| 76 | `bespoke_mcp_bridge` | MCP `Tool` subclass creates its own `httpx.AsyncClient`. Use the generic bridge/client transport and middleware. |
| 77 | `static_server_catalog` | Agent dispatcher assigns a static server-to-bridge map. Use catalog-driven `_bridge_for`; use explicit overrides for tests. |
| 78 | `hardcoded_server_dispatch` | Agent dispatcher reads that static map by server id. Route through catalog-aware approval-gated dispatch. |
| 79 | `unsanitized_server_ingest` | Prompt-facing MCP tool description is truncated without sanitization. Sanitize untrusted server text in the compact projection. |

## Whitelist workflow

`HONESTY_WHITELIST` is a list of three-string tuples:

```python
HONESTY_WHITELIST = [
    ("path/to/file.py", "function_or_message_fragment", "specific_detail"),
]
```

A finding is suppressed only when:

1. its normalized path ends with the first string;
2. the second string occurs in the finding message;
3. the third string also occurs in the finding message.

The second and third fields are message substrings, not reliable AST identity checks. Use a path specific enough to avoid suppressing peer files and copy stable message fragments from the actual finding. Add a comment explaining the framework constraint or false positive and why the exception remains valid.

Prefer fixing source over adding entries. Periodically remove suppressions whose message no longer occurs; stale entries hide their own obsolescence and make future broad matches more likely.

## Advisory orphan exports

`--orphans` builds a cross-file import graph and reports names exported in `__all__` with no importer elsewhere in the scanned tree. It understands direct imports, star imports, module imports, and one hop of package re-export.

This mode:

- requires a directory target;
- skips the ordinary per-file rule gate;
- is advisory and returns 0 after a successful scan;
- returns 2 for an invalid target;
- uses `HONESTY_ORPHAN_ALLOWLIST`, not `HONESTY_WHITELIST`.

```python
HONESTY_ORPHAN_ALLOWLIST = [
    ("path/to/public_api.py", "ExportedName"),
]
```

An orphan report is a review signal, not proof that a public plugin, entry point, or external consumer is unused. Check dynamic and external consumers before deleting an export.

## Checker limits and reviewer responsibilities

The AST gate cannot establish that a function is used, a service call succeeds, a permission check is complete, or a runtime fallback is safe. It can also miss behavior hidden behind dynamic imports, generated code, or aliases it does not model.

Reviewers still need to check:

- consumer-visible behavior and focused tests;
- authorization, team isolation, and secret handling;
- workflow retry and recovery semantics;
- truthful API and UI state;
- complete prompt, cost, and audit attribution;
- whether a suppression remains narrower than the behavior it exempts.
