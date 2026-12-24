# Execution and Control-Plane Persistence

This guide covers shared execution, audit, artifact, event, LLM, knowledge, prompt, evaluation, and MCP tables. Feature-domain records remain in the [module persistence guide](modules.md).

Parent: [Database guide](README.md) and [schema overview](../DB_SCHEMA.md).

## Tasks and automation

| Table | Responsibility and important state |
|---|---|
| `taskrecord` | Platform task lifecycle. Includes queue track, fully qualified function path, module, status, legacy and personal identity fields, team, JSON payload, dependencies, input hash, version, error, heartbeat, and execution timestamps. Results are exposed through module result tables rather than a task-result blob. |
| `automation_schedule_records` | Generic action schedule with cron and timezone, action arguments, owner and execution user, revision, enable/disable and soft-delete state, optional ICUHUB grant, cursor, and last-run summary. |
| `automation_run_records` | Durable state for an exact schedule occurrence and schedule revision. Tracks lease, outcome, task id, runner, coalescing, and linked assessment. |
| `scheduled_report_records` | Report-specific schedule definition. It is not the generic automation occurrence ledger. |

`TaskStatus` includes queued, waiting, running, done, failed, cancelled, and dead-letter states. `paused` remains in the enum for schema compatibility, but durable workflow pause semantics belong to the workflow cursor.

`owner_user_id` is the immutable human owner for personal work, `execution_user_id` can change on explicit resume, and `icuhub_grant_id` binds the exact personal grant. These fields remain NULL for historical, API-key, and system rows.

## Workflow execution

| Table | Responsibility |
|---|---|
| `workflowrunrecord` | Top-level run identity, request text, action and module, status, route, short memory, summary, frozen plan, report path, and completion timestamps. The historical database column for `action_id` is named `intent`. |
| `workflow_state_cursor` | One current cursor per run. Stores current state and input, retry count, definition id, optimistic version, archived state while paused, and optional investigation/branch join keys. |
| `workflow_state_transitions` | Append-only `(run_id, seq)` transition log with from/to states, event, input/output hashes, duration, error class/message, and timestamp. |

Cursor updates compare and increment `version`; a lost race raises a workflow conflict for worker retry. Transition insertion allocates sequence numbers atomically and treats insert failure as real failure. Entered rows without a matching exit are an intentional crash signal.

Exception messages are reduced to the exception class unless the exception explicitly opts into safe persisted text. Safe messages are bounded before storage. Full tracebacks belong to protected server logs, not the durable transition row.

## Artifacts and evidence

| Table | Responsibility |
|---|---|
| `reportartifactrecord` | File-path registrations for fleet or target CSV, summary JSON, and rows JSON reports. Records are replaced as a bundle on persistence; report files have a separate retention sweep. |
| `artifactrecord` | Generic module-produced artifact with run/module/scope/type, label, target descriptors, content type, inline body, metadata, and timestamps. |
| `evidence_artifact` | Descriptor for one encrypted evidence-stream chunk: module and owner, stream and offset, plaintext and encrypted lengths, SHA-256, storage path, key version, and chunk size. |
| `explain_cache_records` | Cached vulnerability explanation keyed by run. |
| `platform_patch_attempt` | Auto-patch synthesis and verification attempt, including model/cost attribution, patch and file list, verification result, harness metadata, and timestamps. |
| `sandbox_exec_history` | Shape-only administrator sandbox history: actor, argv, exit and timing flags. It intentionally excludes stdin, stdout, and stderr bodies. |

A database artifact descriptor does not guarantee that its external file still exists. Report loading tolerates files removed by retention. Evidence and attachment storage require their own backup and access-control plan.

## Events, ledgers, and journals

| Table | Responsibility |
|---|---|
| `platform_event_streams` | Stream identity and transactionally allocated last sequence. |
| `platform_event_outbox` | Retained event payload and publication marker. `(stream_id, sequence)` is unique; unpublished rows support the at-least-once relay. |
| `investigation_ledger` | Append-only shared investigation entries with author and owner branch, kind, payload, objective key, status, supersession, and idempotency key. |
| `platform_journal` | Hash-chained platform events with chain and sequence, actor, action, correlation references, payload hashes, secret marker, schema version, and timestamps. Database triggers prevent updates and deletes. |
| `platform_journal_deadletter` | Failed journal append envelope, failure classification, and replay state. |
| `auditeventrecord` | Operator and module action audit by run, stage, action, status, target, user, team, details, and timestamp. |

Outbox publication is at least once. Consumers must use event id or stream sequence for idempotent handling. Journal hash chaining detects rewriting; it does not replace access control or off-database backup.

## LLM persistence

| Table | Responsibility |
|---|---|
| `llm_cost_records` | Per-call model, task, user/module/team and investigation attribution, token usage, pricing status, cost, bounded redacted previews, duration, status, and prompt provenance. |
| `llm_context_calibration_records` | Non-secret character/token measurements used to calibrate context-size estimates. |
| `llm_idempotency_cache` | Cached response keyed by deterministic request key, with investigation/branch/turn attribution, usage, cost, creation, and expiry. |
| `auditsealrecord` | HMAC seal, input/output hashes, model/task and prompt provenance, classification, confidence, validation result, posture, key id, and optional prompt/response content. |
| `verification_records` | Cross-model verdicts, confidence, evidence, agreement, and final disposition. |
| `confidence_drift_records` | Sliding confidence statistics and drift/alert state by target and task type. |

Full seal content is opt-in per task type. New opted-in content is encrypted when key material is available; encryption failure currently falls back to plaintext content columns. Cost previews are a separate, bounded persistence path. See [data protection](../DATA_PROTECTION.md#audit-and-retained-content) before enabling retention or building exports.

Agent-turn idempotency keys use investigation, branch, turn, and prompt hash. A retry can replay the cached decision without another provider call. Rows with no real run attribution use a sentinel and do not acquire investigation ownership by inference.

## Knowledge and reasoning

| Table | Responsibility |
|---|---|
| `knowledgeentryrecord` | Namespaced content, 1024-dimensional embedding, generated text-search vector, metadata, dedup key, embedding model id, content hash, and source type. |
| `knowledge_entry_edges` | Directed weighted relations between knowledge entries. |
| `reasoning_graph_snapshots` | Module and subject reasoning graph at a step, with strategy family and optional run reference. |
| `investigation_ledger` | Shared cross-branch reasoning coordination in addition to its event role above. |
| `router_negative_example` | Auto-steering failure signal by task shape, model, and tool. |
| `router_hard_negative` | Aggregated routing failure bucket with count and first/last observed timestamps. |

Embedding provenance is required for compatible re-embedding and retrieval. Agent retrieval goes through the routed relevance and sanitization gate rather than treating every stored row as prompt-safe.

## Prompts, lifecycle, and evaluation

| Family | Tables and responsibility |
|---|---|
| Prompt versions | `prompt_versions` stores immutable prompt or agent-config bundles; `prompt_aliases` stores mutable named pointers; `prompt_alias_changes` records every pointer change. |
| Lifecycle | `lifecycle_transitions` journals stage changes, `lifecycle_canary_assignments` stores shadow/canary cohorts, and `lifecycle_shadow_reports` stores replay-diff summaries. |
| Prompt evaluation | `eval_benchmarks` defines frozen benchmark cases and `eval_runs` records candidate verdicts. `eval_transcripts` stores frozen turn snapshots for replay. |
| Retrieval evaluation | `retrieval_eval_benchmarks` and `retrieval_eval_runs` record relevance benchmarks and candidate results. |
| Calibration | `eval_calibration_proposals` stores versioned threshold proposals, `eval_calibrator_versions` stores fitted calibrators, and `eval_calibration_samples` stores post-hoc confidence/correctness samples. |
| Specialists | `specialist_agent` stores optional module/team-scoped persona declarations and routing metadata. |

An alias row is not an immutable investigation prompt pin. Investigation records carry their own prompt-pin state so a live alias change does not rewrite an already-running investigation.

## MCP persistence

| Table | Responsibility |
|---|---|
| `mcp_server_instances` | Operator-editable server registration with transport, endpoint, capability tags, module/team scope, enabled and approval state, approved and current schema hashes, and server-card metadata. |
| `mcp_approval_change_log` | Append-only approval-state change with actor, schema hash, and reason. |
| `mcp_call_log` | Platform-wide MCP call audit and module-scope attribution. |

Approval is bound to a schema hash. A changed server schema is not implicitly the same approved tool surface.

## Other operational records

- `scheduled_report_records` defines report schedules; generic execution uses the task and automation tables.
- `finding_workflow_records` records cross-module finding state transitions.
- `platform_patch_attempt` and `sandbox_exec_history` record potentially sensitive operational actions and require restricted operator access.
- `seedversionrecord` records module data-seeding versions, not Alembic schema versions.

Retention is table-specific. Workflow transitions, seals, idempotency entries, drift rows, and report files have dedicated purge paths or configuration. Do not apply one assumed retention period to every audit, evidence, session, or domain table.
