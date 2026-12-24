# Platform internals

This guide traces the current FastAPI, runtime, worker, session, and event paths. It focuses on contracts useful when changing platform code or diagnosing execution. For system boundaries see [ARCHITECTURE.md](ARCHITECTURE.md); for component-level design see [LLD.md](LLD.md) and the [documentation index](README.md).

## Application composition and lifespan

`src/aila/api/app.py` exposes both `app` and `create_app()`. The factory builds the middleware and exception stack, mounts platform routers, discovers module routers, and mounts Prometheus metrics. The lifespan stores one initialized `AILAPlatform` at `app.state.platform`; request handlers do not construct a new platform.

Startup performs these relevant steps:

1. Configure logging and initialize the platform runtime.
2. Seed versioned prompts, declared MCP instance metadata, selected automation schedules, and stable-core knowledge where configured. These seed paths are idempotent and preserve operator-owned state.
3. Establish first-boot identity. A new database requires an explicitly supplied initial administrator password; no default password is created.
4. Initialize the shared Redis pool and validate PostgreSQL connectivity. Database failure aborts startup. Redis-backed features degrade according to their own contracts.
5. Start the automation supervisor, domain-event Redis consumer, investigation-status forwarder, and transactional outbox relay.
6. On shutdown, stop background consumers and supervisors before closing shared Redis and LLM resources.

Middleware supplies request metrics, streamed body-size enforcement, last-resort exception handling, CORS, idempotency replay, effective team context, cookie CSRF checks, security headers, and correlation IDs. The exact registration lives in `create_app()` and should be changed as one composition decision, not independently inside routers.

Module routers are mounted from cached `ModuleRouteSpec` declarations. `auth_required` adds the standard user-or-API-key dependency at the router boundary; the module router still owns finer role and resource checks.

## Runtime assembly

`build_platform_runtime()` constructs the process-local object graph:

- `ConfigRegistry`, `SecretStore`, and `AilaLLMClient`;
- LLM pipeline steps and cost tracking;
- the platform `ToolRegistry` and shared platform tools;
- `SchemaRegistry` and `ModuleRegistry`;
- automatically discovered modules and their namespaced tools;
- database/schema initialization and per-module seed data;
- each module runtime with its declared tool access and resolved configuration.

`builtin_module_factories()` is the common discovery source for API and workers. Candidate feature packages are sorted, validated, and instantiated once. Worker tracks and idempotency-exempt module POST paths are derived from the same declarations. This avoids separate API-only or worker-only registration lists.

The central contracts are:

| Contract | Meaning |
| --- | --- |
| `ModuleProtocol` | Module identity, capability profiles, runtime construction, tools, routes, health, seed data, worker declarations, and optional policies |
| `ModuleRuntime.handle()` | Execute one `ModuleRequest` for a selected action |
| `ModuleCapabilityProfile` | Independently executable action metadata used by routing and operation discovery |
| `ModuleExecutionContext` | Per-call memory, artifact, event, progress, and authorized MCP facilities |
| `ToolRegistry` | Namespaced direct tool registration and invocation |
| `AILAPlatform` | Query orchestration, exact-action execution, and console reply entry points |

## Query and exact-action execution

### `AILAPlatform.handle()`

The query path is:

1. Create `WorkflowRunRecord` and `RunState` identities.
2. Ask `ModuleRouter` for a `RouteDecision`. The router can reuse a valid decision-cache entry or call the configured model with registered capability profiles.
3. Build the request emitter and execution context, resolve the selected runtime, and invoke `ModuleRuntime.handle()` with a `ModuleRequest`.
4. Finalize the run with its route, response summary, and status. Non-debug responses omit internal state history.
5. On failure, attempt to finalize a failed run and emit a failure event without masking the original exception.

Routing, dispatch, and finalization use separate database scopes so a long module dispatch does not retain the routing or finalization connection.

An unroutable decision returns the platform's unknown-request response. It is not silently dispatched to a default feature module.

### `AILAPlatform.execute_action()`

Operation descriptors use trusted action bindings. `execute_action()` looks up the exact capability action, creates a route decision with `decision_source="operation"`, establishes caller team and direct-dispatch identity, and invokes the same module runtime contract without another model routing decision.

The direct-dispatch scope also distinguishes terminal failure from an unknown outcome after task execution may have started. This distinction is required for truthful chat operation results.

### Direct HTTP routes

Not every HTTP request passes through `AILAPlatform.handle()`. Platform and module routers commonly call services directly. This is the normal path for CRUD, status, exports, task controls, session commands, and module-specific APIs.

## Durable tasks

`TaskQueue` persists a `TaskRecord`, resolves dependencies and deduplication, and enqueues a registered function to an ARQ track in Redis. Workers run as separate processes and initialize their own process-local platform. There is no silent in-process fallback when queue submission cannot reach the worker infrastructure.

Queue payload rules:

- Pass JSON-serializable values only. Serialize Pydantic models with `model_dump(mode="json")` before submission.
- Do not pass ORM objects, database sessions, locks, callbacks, credentials, or application objects.
- Use the fully registered function path through `@platform_task`; do not enqueue by an unqualified function name.
- Run workers for the tracks used by enabled modules and platform services. A record in Redis without a matching worker remains queued.

Task APIs expose scoped status, transitions, progress, cancellation, and paused-task resume. Modules can declare task-control policy when generic cancellation must be refused in favor of a module-owned control surface. Shared queue administration is restricted to platform administrators without team scope.

See [TASK_QUEUE_OPS.md](TASK_QUEUE_OPS.md) for operations.

## Durable workflows

`DurableStateMachine` executes a declared graph of named states. Its durable controls are:

- a versioned `workflow_state_cursor` for resume after interruption;
- optimistic concurrency checks on cursor updates;
- entered and exited transition records for audit;
- per-state retry and failure policy from `StateSpec`;
- explicit terminal and failure states rather than implicit nested flow.

Workflow input and task kwargs must remain JSON serializable. Workflow exception text is redacted before persistence unless the exception explicitly inherits `WorkflowSafeMessage`. Full diagnostic traces belong in server-side logs.

Workflow guides own handler signatures and recovery semantics: [WORKFLOW_GUIDE.md](WORKFLOW_GUIDE.md). Error behavior is summarized in [API_ERRORS.md](API_ERRORS.md).

## Sessions and console execution

The console uses durable session turns, not request-owned token generation.

### Submission

`POST /sessions/{session_id}/messages` runs `submit_turn()` inside a transaction. It locks the caller-owned session, enforces one active turn, persists the user message and optional ready attachments, creates the queued turn, and appends `turn.queued` to the session outbox. Only after that durable commit does the API enqueue `run_chat_turn` on the `sessions` track.

The response is HTTP 202 with the turn, user message, cursor, and a `created` flag. `Accept: text/event-stream` does not select another execution mode.

### Worker

The chat worker receives opaque turn identity and attempt information. It reloads the turn, rebuilds the current principal, and rejects execution if the user or API key is inactive, the role or home team changed, effective team scope is no longer authorized, or the stored personal ICUHUB grant no longer matches.

`console_reply()` runs Dante against the caller-scoped operation catalog. The worker supplies an ASGI application so HTTP operations execute through real route dependencies in process. It does not serialize bearer tokens or cookies into the turn payload.

Execution hooks persist:

- `assistant.delta` events for streamed text;
- `tool.*` events and tool-step checkpoints;
- durable questions and continuation checkpoints;
- operation proposals and `operation.updated` events;
- queued, started, completed, failed, cancellation-requested, cancelled, and requeued turn events.

A disconnect only closes the client's transport. Cancellation is a separate turn-state transition with attempt fencing. Questions resume the same logical turn from a stored continuation checkpoint; they do not create an unrelated chat request.

See [CHAT_OPERATIONS.md](CHAT_OPERATIONS.md) for API commands and confirmation semantics.

## Operation catalog

`OperationService` builds descriptors from mounted OpenAPI routes, module capability profiles, and direct registry tools. An MCP provider adds caller-dependent live descriptors. Discovery and invocation are separate:

- `GET /operations` and `GET /operations/{operation_id}` search and describe;
- session invoke, confirm, reject, and action-status routes own execution.

HTTP arguments are divided into `path`, `query`, and `body`. Invocation validates the current schema, role, grant, and fingerprint. HTTP calls run through the in-process ASGI app, preserving route authentication and middleware rather than calling a route function directly.

Consequential operations first persist an exact proposal. Confirmation atomically claims the stored row, rediscovers the descriptor, compares its fingerprint, and executes once. A drift conflict requires a fresh proposal. An interruption after a possible side effect produces `unknown`, not an assumed safe retry.

## Event paths

AILA has distinct event mechanisms for different durability needs.

| Mechanism | Producers and consumers | Delivery contract |
| --- | --- | --- |
| Request `EventEmitter` | Workflow and module progress to run history, audit persistence, callbacks, and `ProgressStream` | Redis-backed task and scan progress with cursor replay |
| `DomainEventBus` | Typed domain changes to journal subscribers and API SSE forwarders | In-process delivery with Redis bridge between workers and API |
| `/events/stream` fan-out | Session changes, notifications, and forwarded investigation or project status | Live, user-and-team-scoped, bounded queues; not a replay log |
| Transactional outbox | Session turns and pentest campaign events | PostgreSQL event rows with monotonic sequences; Redis is only a wake-up hint |

Outbox consumers receive explicit `resync` or replay-error frames when a gap cannot be served. They must reset and replay rather than pretending the stream is contiguous. Session transport closure never owns task lifetime.

Frame formats, cursors, and access rules are in [SSE_GUIDE.md](SSE_GUIDE.md).

## LLM and reasoning integration

`AilaLLMClient` centralizes provider access and the configured pipeline:

```text
classify -> provider call -> validate -> gate -> verify -> seal
```

Configuration determines whether individual policy steps observe or block. Cost records carry task type, model, token use, and correlation IDs. Agent turns use the investigation ID as their cost `run_id`; calls without a run ID use an internal sentinel and are not attributed to an investigation budget.

Reasoning modules share platform agent primitives for turn execution, request-keyed model idempotency, message persistence, observable merging, and circuit breaking. Each module still owns its researcher, tool allowlist, domain contracts, and completion policy. Platform reasoning services do not make one module import another.

Prompt and specialist lifecycle APIs manage versioned configuration through platform registries. They do not create a second module discovery path.

## Persistence, configuration, and secrets

PostgreSQL is the system of record for runtime and module state. Runtime access uses async SQLModel/SQLAlchemy sessions; migrations use the migration configuration and model registry. Schema changes belong in `src/aila/alembic/versions/` with the owning model change.

`ConfigRegistry` resolves environment override, stored database value, then schema default. Runtime configuration is not a collection of ad hoc module `os.getenv` calls. Secret material uses the platform secret facilities and request-scoped identity context, not durable chat arguments or queue payloads.

Redis has several independent roles: ARQ queues, revocation state, idempotency and cache invalidation, progress streams, heartbeats, and event wake-ups. A Redis key is not the sole proof that a task or workflow is active; inspect the database task/workflow state and queue state together during recovery.

Large binary content is stored through artifact or attachment services with database metadata. Raw storage paths and unverified bytes are not exposed as public session contracts.

## Frontend integration

The SPA is a consumer of these contracts, not a second runtime. It maintains in-memory access tokens with cookie-based restoration, adds bearer and team-scope headers through the shared API client, and uses TanStack Query for authoritative refetching.

The shell opens one global live-event subscription and separate replayable session streams as needed. Native `EventSource` is not the shared authenticated transport; `frontend/src/api/sse.ts` uses `fetch` so it can supply credentials and resume parameters.

Every module UI remains in `@aila/shell`. Backend module discovery does not modify frontend navigation or page registration.

## Debugging map

| Symptom | Inspect first |
| --- | --- |
| Route absent | Module package validation, cached factory logs, `route_specs()`, router factory, and generated `/openapi.json` |
| Task remains queued | `TaskRecord`, selected track, running worker declarations, Redis queue state, and enqueue errors |
| Workflow resumes incorrectly | Cursor state and version, transition log, task identity, and JSON state input |
| Chat stops when browser closes | Distinguish transport from worker state; inspect turn events, task record, attempt, and cancellation state |
| Operation will not confirm | Caller role/team/auth type, exact grant, stored fingerprint, schema drift, and action status |
| Events missing after reconnect | Identify whether the stream is live-only, Redis-backed, timestamp-polled, or outbox-backed before assuming replay |
| Error lacks useful client detail | Check both error envelopes, `trace_id`, and server logs; raw exception text is intentionally withheld on typed paths |

Related references: [DATA_FLOW.md](DATA_FLOW.md), [TOPOLOGY.md](TOPOLOGY.md), [COMMATRIX.md](COMMATRIX.md), [OPENAPI_NOTES.md](OPENAPI_NOTES.md), and [docs index](README.md).
