# AILA Low-Level Design

[Documentation index](README.md) | [High-level design](HLD.md) | [Data flows](DATA_FLOW.md) | [Topology](TOPOLOGY.md) | [Communication matrix](COMMATRIX.md)

## Purpose and reading guide

This document maps implemented contracts to source entry points. It favors the interfaces a maintainer must preserve when changing API dispatch, sessions, tasks, workflows, agents, MCP, storage, or automation. Domain-specific behavior remains in [MODULE_STANDARD.md](MODULE_STANDARD.md), [WORKFLOW_GUIDE.md](WORKFLOW_GUIDE.md), [CHAT_OPERATIONS.md](CHAT_OPERATIONS.md), and [TASK_QUEUE_OPS.md](TASK_QUEUE_OPS.md).

## Component and entry-point index

| Component | Contract and source entry points |
|---|---|
| ASGI composition | `create_app()` and `lifespan()` in [api/app.py](../src/aila/api/app.py); one process-local `AILAPlatform`, router mounting, middleware, automation supervisor, event relays, and shutdown. |
| Process CLI | `aila serve`, `aila worker -q <track>`, `backup-db`, and `restore-db` in [cli.py](../src/aila/cli.py). The root Dockerfile uses the same CLI for API and workers. |
| Runtime | `AILAPlatform` and `get_worker_platform()` in [runtime/orchestrator.py](../src/aila/platform/runtime/orchestrator.py); `build_platform_runtime()` in [runtime/builder.py](../src/aila/platform/runtime/builder.py). |
| LLM | `AilaLLMClient` and `LLMResponse` in [llm/client.py](../src/aila/platform/llm/client.py); classify/call/validate/gate/verify/seal pipeline in [llm/pipeline.py](../src/aila/platform/llm/pipeline.py); request cache in [llm/idempotency_cache.py](../src/aila/platform/llm/idempotency_cache.py). |
| Modules | `ModuleProtocol`, `ModuleRuntime`, `ModuleRequest`, `ModuleExecutionContext`, and `ModuleRouteSpec` in [modules/protocol.py](../src/aila/platform/modules/protocol.py); discovery in [modules/builtin.py](../src/aila/platform/modules/builtin.py). |
| Sessions and chat | HTTP routes in [api/routers/sessions.py](../src/aila/api/routers/sessions.py); fenced turn transitions in [sessions/service.py](../src/aila/platform/sessions/service.py); ARQ execution in [tasks/chat.py](../src/aila/platform/tasks/chat.py). |
| Operations | Serializable descriptors, proposals, results, and caller context in [operations/models.py](../src/aila/platform/operations/models.py); discovery and invocation in [operations/service.py](../src/aila/platform/operations/service.py). |
| Tasks | `TaskQueue.submit()` in [tasks/queue.py](../src/aila/platform/tasks/queue.py); `@platform_task` in [tasks/template.py](../src/aila/platform/tasks/template.py); worker bootstrap and sweeps in [tasks/worker.py](../src/aila/platform/tasks/worker.py). |
| Durable workflows | Contracts in [workflows/types.py](../src/aila/platform/workflows/types.py); cursor engine in [workflows/engine.py](../src/aila/platform/workflows/engine.py); terminal-cursor cleanup in [tasks/cursor_reaper.py](../src/aila/platform/tasks/cursor_reaper.py). |
| Reasoning agents | Shared turn lifecycle in [agents/turn_runner.py](../src/aila/platform/agents/turn_runner.py); decision/case contracts in [contracts/reasoning.py](../src/aila/platform/contracts/reasoning.py); state absorption in [services/reasoning.py](../src/aila/platform/services/reasoning.py). |
| Tool execution | Command and result primitives in [agents/tool_execution.py](../src/aila/platform/agents/tool_execution.py); shared persistence and dispatch in [agents/tool_executor.py](../src/aila/platform/agents/tool_executor.py); infrastructure rerouting in [runtime/tool_router.py](../src/aila/platform/runtime/tool_router.py). |
| MCP | Canonical transports in [mcp/server_specs.py](../src/aila/platform/mcp/server_specs.py); bridge construction in [mcp/factory.py](../src/aila/platform/mcp/factory.py); personal ICUHUB gateway in [mcp/icuhub_gateway.py](../src/aila/platform/mcp/icuhub_gateway.py). |
| Storage | Engines and session scope in [storage/database.py](../src/aila/storage/database.py); typed configuration in [storage/registry.py](../src/aila/storage/registry.py); secrets in [storage/secrets.py](../src/aila/storage/secrets.py); reports in [storage/report_store.py](../src/aila/storage/report_store.py). |
| Automation | Schedules and occurrence records in [automation/models.py](../src/aila/platform/automation/models.py); claims in [automation/runner.py](../src/aila/platform/automation/runner.py); worker admission in [automation/dispatch.py](../src/aila/platform/automation/dispatch.py); supervised ticking in [automation/supervisor.py](../src/aila/platform/automation/supervisor.py). |

## API and runtime contracts

### Request pipeline

1. The console or API client presents a user/API-key bearer token. Cookie-authenticated session mutations also use the CSRF cookie/header pair. User access tokens last one hour and refresh tokens seven days; browser refresh uses the HttpOnly cookie, with the implemented legacy JSON-body refresh path also accepted. Refresh tokens are never accepted as a query parameter.
2. Authentication resolves the live principal, current role, home team, effective resource team, and platform-admin status. Access-token JTI revocation uses Redis and fails closed when its check is unavailable; database active/revoked state is also checked.
3. Middleware establishes team context and correlation. The effective outermost-to-innermost order is Prometheus, streamed body-size guard, unhandled-exception catcher, CORS, idempotency, team context, CSRF, security headers, correlation id, then route.
4. An optional `Idempotency-Key` on POST binds the authenticated identity, normalized route, method, and canonical body hash. Matching successful responses replay for up to 24 hours; a different body or an in-flight duplicate returns a conflict. Token-bearing, no-store, error, and declared-exempt responses are not cached.
5. A platform or module router validates its typed request. Module route factories are mounted under the `ModuleRouteSpec.prefix`; module routers do not embed that prefix themselves.
6. Responses use the route's declared response model. Background APIs return durable ids or truthful pending states rather than treating queue acceptance as domain completion. Direct `HTTPException`/unhandled-catcher errors use `{detail, code, errors}`; `AILAError`, request-validation, and registered generic error handlers use `{code, message, hint, trace_id}` as implemented in [api/errors/handlers.py](../src/aila/api/errors/handlers.py).

### Runtime assembly

`build_platform_runtime()` registers platform tools, discovers modules, invokes each module's `register_tools()`, collects schema and reasoning declarations, initializes registered tables, seeds idempotent module data, resolves configuration, and builds each `ModuleRuntime` once. Each process owns its runtime, LLM pools, MCP children, and SQLAlchemy pools. `AILAPlatform.handle()` deliberately uses separate routing, dispatch, and finalization database sessions; `execute_action()` bypasses LLM routing only for a trusted discovered action while retaining caller identity. `AilaLLMClient` owns model resolution, retries, tools, streaming checkpoints, structured output, usage/cost integration, and cancellation. The pipeline supports per-task stage overrides; verification is not universally enabled by default.

`ModuleRuntime.handle(ModuleRequest)` receives the active synchronous SQLModel session, run id, action id, `RunState`, execution services, and JSON payload/options. A module must use the supplied request session in this path. Background work goes through the module-bound `TaskQueue`; request execution context carries only service references and an optional exact personal ICUHUB gateway, not a reusable bearer token.

`ConfigRegistry` resolves module/platform configuration as environment, then cached/database value, then schema default. Secret values belong in `SecretStore`; configuration stores references where a secret is required. Database runtime uses asyncpg, while Alembic and synchronous utilities use psycopg.

## Module extension contract

A feature package must expose zero-argument `create_module()` in `module.py`, pass layout/protocol validation, and have a `module_id` equal to its package name. Discovery scans sorted non-underscored top-level packages. A module validation/import failure is logged and disables that module rather than being treated as a successful registration.

Principal extension hooks are:

- `capability_profiles()` and `required_tools()` for action discovery and scoped runtime tools.
- `build_runtime()` and the runtime's `handle()` for dispatch.
- `route_specs()` for deferred router factories, auth, config namespace, and idempotency exemptions.
- `worker_tracks`, `workflow_definitions()`, and `@platform_task` declarations for asynchronous execution.
- `register_tools()`, `seed_data()`, `health_checks()`, `health_summary()`, `search_entities()`, dashboard/system/report providers, and `task_control_policy()` for platform surfaces.
- `reasoning_strategies()`, `reasoning_domain_profiles()`, and optional persona routers for reasoning modules.
- `automation_actions()` for schedulable module-owned actions and validators.

The current production packages are `vulnerability`, `vr`, `malware`, `forensics`, and `pentest`; `hello_world` is the synchronous reference. `_template` is excluded by its leading underscore. All console pages are registered in the single shell, not loaded from module frontend packages.

## Durable task subsystem

### Submission and identity

`TaskQueue(config_registry, module_id)` binds submission to one module. `submit()` enforces the function's module boundary, requires JSON-serializable kwargs, checks dependency cycles, resolves identity, and creates `TaskRecord` plus the ARQ job.

Identity fields are `user_id`, immutable `owner_user_id`, current `execution_user_id`, `team_id`, and optional exact `icuhub_grant_id`. Nested submissions inherit the complete parent identity unless explicitly overridden. API-key and system work cannot carry a personal grant. Human execution is reauthorized on worker admission and continuations do not silently switch to a newer grant.

The soft deduplication hash covers qualified function path, exact JSON kwargs, and full identity. Active matching tasks return the existing handle. `bypass_dedup=True` creates a distinct continuation hash for self-continuation cases. A caller-supplied deterministic `task_id` instead provides exact-id reuse: identical function, input hash, track, and identity returns the same handle; conflicting reuse is rejected. `preserve_on_ambiguous=True` requires deterministic identity and preserves the queued row when Redis acceptance is unknown so it can be reconciled.

`@platform_task` registers ARQ under `fn.__module__ + "." + fn.__qualname__`. Enqueue and worker discovery must use that qualified path. Task kwargs and workflow initial input are JSON data; serialize Pydantic models with `model_dump(mode="json")` before submission.

### Task lifecycle

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> waiting: unfinished dependencies
    waiting --> queued: dependencies done
    queued --> running: worker admitted
    running --> done: handler succeeded
    running --> failed: non-retriable or exhausted
    running --> queued: ARQ retry
    queued --> cancelled
    waiting --> cancelled
    running --> cancelled
    failed --> dead_letter: dead-letter policy
    failed --> queued: explicit same-job recovery
    running --> failed: stale orphan reaped
```

`paused` remains in `TaskStatus` for schema compatibility; current pause semantics belong to the workflow cursor. Results are exposed through module result tables or task artifact records, not the removed `TaskRecord.result_path`. Workers also maintain heartbeat, dead-letter, dependency, stale-job, and cursor-reconciliation state.

## Durable workflow engine

A `WorkflowDefinition` names `definition_id`, `start_state`, and `StateSpec` handlers. A handler receives JSON state input plus a freshly built `WorkflowServices` bundle and returns immutable `StateResult(next_state, output)`. Output and initial input must be JSON-serializable. Optional `output_schema` validates before cursor advance.

`StateSpec` controls timeout, retry budget, retriable exception classes, failure/success edges, backoff, and whether timeout can resume the same state. The engine caps one `execute()` call at 1000 transitions. Cursor updates use optimistic versions and commit the audit-exit transition with the cursor advance. Services are rebuilt per state attempt; external side effects must be idempotent at the handler level because the engine cannot roll them back.

```mermaid
stateDiagram-v2
    [*] --> start_state
    start_state --> handler: load or initialize cursor
    handler --> next_state: validated StateResult
    next_state --> handler: nonterminal
    handler --> handler: retriable timeout or exception, within budget
    handler --> on_failure: failure edge
    handler --> __crashed__: unhandled or retries exhausted
    next_state --> __succeeded__
    next_state --> __failed__
    next_state --> __cancelled__
    next_state --> __paused__: operator pause
    __paused__ --> handler: resume archived state
    __succeeded__ --> [*]
    __failed__ --> [*]
    __cancelled__ --> [*]
    __crashed__ --> [*]
```

Reserved terminals are `__succeeded__`, `__failed__`, `__cancelled__`, and `__crashed__`. `__paused__` preserves the archived state. Re-executing an existing terminal run is a no-op except for the engine's explicit terminal handoff to a different definition. Cursor reaping is coordinated with active `TaskRecord` state; terminal cursor presence alone is not proof that a worker is active.

## Session, chat, and operation contracts

### Session turn fence

`POST /sessions` creates an owner/team-scoped conversation. `POST /sessions/{session_id}/messages` transactionally writes the user message, queued `SessionTurnRecord`, attachment bindings, and durable event, then binds an ARQ task on the `sessions` track. It always returns JSON HTTP 202 with turn/message/cursor state; `Accept: text/event-stream` on the POST does not select token streaming. Clients follow `GET /sessions/{session_id}/events`, which returns bounded JSON or SSE using matching `after`/`Last-Event-ID` cursors. The queue payload is opaque turn identity, not credentials or transcript history.

The active statuses are `queued`, `running`, `waiting_for_user`, and `cancelling`; one active turn is allowed per session. `(session, user, Idempotency-Key)` replays the same turn only when the content/attachment request hash matches. Failed or cancelled turns can be requeued with an incremented attempt when no other turn is active.

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> running: start_turn, matching attempt
    running --> waiting_for_user: question pending
    waiting_for_user --> running: answer or decline
    running --> completed: assistant message and event committed
    queued --> failed
    running --> failed
    queued --> cancelled: immediate cancel
    waiting_for_user --> cancelled: immediate cancel
    running --> cancelling: cancellation requested
    cancelling --> cancelled: worker acknowledges
    failed --> queued: same-key retry, new attempt
    cancelled --> queued: same-key retry, new attempt
```

Every worker write checks turn id, owner/team, expected attempt, and legal current state. Provider checkpoints, tool-step count, operation proposals, deltas, questions, and terminal messages are durable. The worker reloads history and attachments and revalidates the live principal and exact grant on each attempt. Client disconnect does not cancel execution.

Attachments are raw files in the shared attachment directory plus metadata and parsed chunks in PostgreSQL. Only ready, unexpired, same-owner/team attachments can bind, with at most 16 distinct attachments per message. Binding and the turn event commit together.

### Operation proposal and confirmation

Dante discovers static HTTP, module-action, and tool operations plus caller-authorized live MCP operations. `OperationDescriptor` carries public schema/risk/delivery and a trusted binding; private approval, auth, idempotency, and provider-state fields are excluded from the public wire shape. `OperationProposal` freezes exact arguments and a descriptor fingerprint.

Consequential invocation persists a `SessionOperationRecord`; it does not claim execution. Confirmation atomically claims the row and invokes through `OperationService`. Fingerprint or live-catalog drift returns conflict and requires a fresh proposal. Result states distinguish `awaiting_confirmation`, `accepted`, `pending`, `pending_approval`, `completed`, `failed`, `denied`, `cancelled`, `conflict`, and `unknown`. Secure inputs are sealed/redacted by operation policy rather than inserted into prompts.

Event transports have deliberately different guarantees:

| Surface | Payload authority and lifetime |
|---|---|
| `GET /sessions/{id}/events` | PostgreSQL session outbox replay, bounded JSON or SSE, durable `after`/`Last-Event-ID` cursors. Redis is only a wakeup hint. |
| `GET /events/stream` | Process-local per-user/effective-team fanout with Redis domain-event bridging from workers, 15-second pings, five-minute connection lifetime, and a global connection cap. It is not the durable chat transcript. |
| Task/scan progress streams | Redis Streams with their own cursor, replay, lifetime, and terminal semantics. |

For durable session replay, slow consumers and expired cursors receive explicit resync frames. Heartbeats do not substitute for event persistence.

## Reasoning-agent contracts

`AgentTurnRunnerBase.run_turn()` is the shared per-branch loop used by VR and malware, with module subclasses supplying prompts, models, persistence types, tool dispatch, and submit gates. Forensics has a separate panel loop. A turn:

1. Loads investigation, branch, target snapshot, durable `ReasoningCaseState`, prior outcomes, sibling context, and operator steering.
2. Resolves prompt version/persona/model role and authorized tool specifications.
3. Derives an LLM request key from investigation id, branch id, next turn number, and system/user prompt hash.
4. Replays a valid unexpired cached decision or calls the configured LLM, validates `ReasoningTurnDecision`, and persists the decision/messages/cache in the post-LLM transaction.
5. Executes the selected action or terminal submit gates and absorbs the resulting case-state changes.

Supported decision actions are `tool_run`, `reasoning`, `recall`, `submit`, `submit_outcome_review`, `edit_outcome`, and module-gated `script_execute`/`artifact_query`. `ReasoningCaseState` carries contract, live/rejected/resolved hypotheses, JSON-only observables, current turn, and bounded revival ids. Reserved tool/directive/recall/ledger/gate observable prefixes cannot be agent-written. Agent scratchpad insertion and total keys are bounded; tool evidence is separately persisted in branch messages.

Tool commands have the shape `{"tool":"server.tool","args":{...}}` and a 64 KiB command ceiling. Module executors enforce their server allowlists. Successful responses persist tool payloads and observable deltas; malformed commands and repeated contract failures feed circuit breakers. Observable previews are bounded independently of full raw messages.

`ToolRouter` tries the next eligible instance only for `ToolInfraError` such as transport, timeout, or HTTP 5xx. Healthy application errors are returned unchanged. Three consecutive infrastructure failures disable a catalog instance by default; process-local counters reset on restart, while the disabled database flag persists.

The LLM idempotency cache is best-effort and expires by TTL. It prevents duplicate model charges across retries; it does not prove that tool or external side effects are exactly-once.

## MCP and ICUHUB contracts

| Server id | Default transport and endpoint | Bridge behavior |
|---|---|---|
| `audit_mcp` | HTTP `http://127.0.0.1:18822` | Source indexing/search/read tools through `AuditMcpMiddleware`; configurable URL. |
| `android_mcp` | HTTP `http://127.0.0.1:18823` | Android analysis through `AndroidMcpMiddleware`; persistent HTTP pool and configurable URL. |
| `rea` | stdio `rea mcp` | One child per AILA process by default. `REA_MCP_COMMAND` overrides argv; an HTTP(S) URL selects remote MCP HTTP. |
| `reverser_belt` | stdio `python -m reverser_belt_mcp.server` in the current interpreter | External package, one child per AILA process. Command or remote HTTP(S) is configurable. |

`make_bridge()` resolves canonical specs and middleware lazily. Catalog-only servers use generic middleware and a router-pinned instance. Stdio command overrides are shlex-split. Modules authorize which servers their agents may use; server presence in `SERVER_SPECS` does not grant universal access.

`resolve_instance()` precedence is environment, then `ConfigRegistry`, then an approved/enabled catalog row, then the static default. Disabled rows fall through to the default. Catalog rows are keyed by `(module_scope, name)`, carry team/capability/transport/schema-hash state, and use `pending`, `approved`, or `revoked` approval state. New API-created rows are pending and invisible to resolution until approved; revoked rows are also invisible. Stdio spawn argv comes from `ServerSpec` or its command override, not from the catalog endpoint field.

### Personal ICUHUB gateway

The ICUHUB gateway is request/task-scoped, not a global bridge. Catalog lookup and every call revalidate exact `(user, team, grant)` identity. Catalog/session caches are partitioned only by nonsecret deployment and principal metadata. Credential-management operations are filtered from the agent catalog, arguments are checked for secret-shaped input, live schemas are hash-pinned, and results are redacted and bounded.

Each MCP HTTP authorization request obtains a fresh token from the broker. Action idempotency keys hash grant id, tool name, internal namespace, and canonical arguments. `ready`, `completed`, and `no_op` are terminal success; `accepted`, `pending`, and `pending_approval` are nonterminal; `outcome_unknown` requires reconciliation and is not replayed as success.

Browser connector management is a separate direct-browser flow. AILA stores account-link/grant and connection metadata and a `SecretStore` reference for the deployment client secret. Passwords, connector secret values, and fresh browser tokens are not persisted in AILA React state, cookies, browser storage, or AILA grant metadata.

## Storage, evidence, and artifact contracts

- **PostgreSQL:** durable source of truth for platform/module rows, tasks, cursors, sessions, outbox events, schedules, grants, configuration, and metadata. `async_session_scope()` applies ambient or explicit team context. Knowledge uses pgvector with the configured BGE-M3/1024-dimensional contract; mismatched embedding writes are refused and retrieval falls back to FTS-only rather than padding vectors.
- **Redis:** ARQ jobs and coordination, not the sole domain record. Queue kwargs may contain domain JSON, while chat tasks deliberately carry opaque turn ids.
- **SecretStore:** keyring-backed AES-256-GCM. PostgreSQL stores ciphertext, nonce, key version, algorithm, and hint; the keyring is required for decryption. Rotation re-encrypts records and retains prior key versions.
- **EvidenceStore:** fixed-frame AES-256-GCM files with associated data binding artifact, module, owner, stream, offset, frame, and key version. `EvidenceArtifactRecord` stores metadata and hashes. Read authorization is checked before file decryption. Pentest also has an explicit plaintext evidence profile.
- **Reports/tasks:** report and task-artifact rows point to file bytes. Independent task JSON results are capped at 64 KiB; PDFs are atomically written and upserted by task/team identity. Module result tables remain authoritative for domain state.
- **Configuration:** schema registration inserts absent defaults without overwriting existing values. Writes are typed, audited, and invalidated across processes through Redis when available.

Schema changes require Alembic revisions. Existing runtime/bootstrap `create_all` behavior does not replace migration review or make a container's entrypoint an automatic migration runner.

## Automation and scheduled reporting

The API process starts one supervised automation tick loop with a 60-second base interval and bounded exponential failure backoff. A schedule stores action id/target, cron and IANA timezone, JSON kwargs, owner/executor, optional exact grant, revision, and enable/disable state.

For each due occurrence, the runner:

1. Revalidates action and required personal grant.
2. Computes the occurrence bucket and uses a Redis lock plus `UNIQUE(schedule_id, occurrence_at)` as cross-process claim protection.
3. Coalesces missed occurrences into the latest occurrence and writes audit rows.
4. Claims the exact schedule revision, creates a deterministic task id, and submits `run_automation_action` to `default` with ambiguous submission preserved for reconciliation.
5. Records task linkage and occurrence outcome without treating submission as successful action completion.

The default worker re-loads the exact schedule, occurrence, task, and revision before invoking the module action. Permanent grant or validation failures disable the schedule with a reason; transient provider/infrastructure failures remain retryable or await a later tick according to the action path. Orphan leases and `needs_reconciliation` outcomes are recovered by the runner rather than blindly replayed.

Scheduled report work uses the `reporting` queue where declared by VR/vulnerability. Report generation reads committed module results, writes artifact bytes and pointers, and leaves schedule/occurrence lineage in automation records. See [DATA_FLOW.md](DATA_FLOW.md) for the payload path.

## Recovery invariants

1. **Reauthorize at execution:** persisted identity is a claim to recheck, not reusable authentication.
2. **Use one id across stores:** deterministic task/occurrence ids link API, PostgreSQL, and ARQ reconciliation. Do not enqueue a replacement id when acceptance is ambiguous.
3. **Fence retries:** session attempt, workflow cursor version, schedule revision, operation fingerprint, and exact grant prevent stale writers.
4. **Commit domain truth before notification:** SSE and cache invalidation are hints over durable rows, not the only copy.
5. **Reconcile external writes:** timeouts after remote submission produce unknown outcomes. Automatic retry is safe only where the remote idempotency contract covers the same key.
6. **Treat files and rows as one operational dependency:** artifact metadata does not prove shared bytes or keyring material is present.
7. **Inspect all task liveness signals:** `TaskRecord.status`, workflow cursor, and Redis in-progress/job keys can diverge during failure.
