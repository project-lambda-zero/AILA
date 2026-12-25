# Durable State Machine Design

[Documentation index](README.md) | [Workflow authoring](WORKFLOW_GUIDE.md) | [Queue operations](TASK_QUEUE_OPS.md)

This document describes the implemented engine in `src/aila/platform/workflows/`. It covers durable execution, persistence, concurrency, and recovery. Module authors should start with the authoring guide.

## Purpose and boundaries

`DurableStateMachine.execute(run_id, definition, initial_input)` advances a persisted workflow cursor until it reaches a terminal state. The normal integration is an ARQ job registered with `@platform_task(definition=...)`; the decorator supplies the task id as the workflow `run_id`.

The engine provides:

- a durable current state and JSON state input in PostgreSQL;
- an append-only transition history;
- per-state timeout, retry, and failure routing;
- optimistic concurrency control and atomic cursor/audit commits;
- dispatcher-to-inner-workflow handoff under one run id;
- heartbeats, terminal run bookkeeping, and post-commit transition events.

It does not provide exactly-once external side effects, execute arbitrary Python from persisted data, or replace task submission deduplication. Handlers must make file, network, process, and other non-transactional effects safe to repeat.

## Public contracts

### `StateResult`

A handler returns `StateResult(next_state: str, output: dict[str, Any])`.

- `next_state` must name a declared state or a reserved terminal.
- `output` is validated with strict `json.dumps` at construction time. Convert UUIDs, datetimes, enums, Pydantic models, and dataclasses to JSON values first.
- `output` becomes the next cursor's complete `state_input`; it is not merged automatically with the previous input.
- An empty output from a non-terminal handler is rejected.
- An optional `StateSpec.output_schema` performs an additional Pydantic validation before the cursor advances.

### `StateSpec`

| Field | Implemented meaning |
|---|---|
| `handler` | Async callable receiving `(state_input, services)`. |
| `timeout_s` | Wall clock for one handler invocation, enforced with `asyncio.wait_for`. |
| `max_retries` | Consecutive retry budget within the current state. |
| `retriable_on` | Tuple of exception classes eligible for retry. |
| `on_failure` | Destination after non-retriable failure, exhausted retries, or non-retriable timeout; defaults to `__crashed__`. Output-validation failure defaults to `__failed__` instead. |
| `on_success` | Declared graph edge used by static validation. The handler still returns the actual `next_state`. |
| `terminal` | Stops the loop before invoking the handler. |
| `backoff` | Optional retry-delay function; otherwise the shared default is used. |
| `output_schema` | Optional Pydantic model for the complete output object. |
| `timeout_retriable` | Allows a timeout to re-enter the same state while retry budget remains. |

A successful transition resets `retries_in_state` to zero. Services are built afresh for each state execution through the definition's `services_factory(run_id)`.

### `WorkflowDefinition`

A definition contains a stable `definition_id`, `start_state`, state mapping, and services factory. Reserved terminal states are inserted automatically and cannot be the start state. Definition and state names are bounded to 128 characters.

Static validation always checks declared `on_success` and `on_failure` targets. When every non-terminal user state declares `on_success` or is terminal, validation also checks reachability from the start and requires a reachable reserved terminal.

Two opt-in capabilities support composed workflows:

- `allow_phase_handoff=True` permits a new definition to take over a reserved-terminal cursor owned by a different definition.
- `is_dispatcher=True` with `dispatches_to` lets `@platform_task` run a dispatcher, resolve its `selected_definition_id`, update `plan_json`, and execute the selected inner definition under the same run id. A dispatcher requires a non-empty dispatch mapping.

## Reserved states and run outcome

| Cursor state | Terminal? | `WorkflowRunRecord` outcome |
|---|---:|---|
| `__succeeded__` | Yes | `completed` |
| `__failed__` | Yes | `failed` |
| `__crashed__` | Yes | `failed` |
| `__cancelled__` | Yes | `cancelled` |
| `__paused__` | No | No automatic outcome; `archived_state` retains the prior state |

A custom `StateSpec(terminal=True)` stops execution but has no automatic run-status mapping. A dispatcher's `__succeeded__` does not close the run because the inner definition still has to execute. Finalization is idempotent; starting a fresh cursor or a valid handoff can reopen a previously finalized run.

`execute()` returns the terminal cursor's `state_input`. A conventional response emitter places the public result under the `response` key for dispatcher forwarding.

## Persistence model

### `workflow_state_cursor`

There is one cursor per `run_id`, with a foreign key to `WorkflowRunRecord`.

| Field group | Contents |
|---|---|
| Position | `current_state`, `definition_id`, JSONB `state_input` |
| Retry and concurrency | `retries_in_state`, monotonically increasing `version` |
| Pause | `archived_state` |
| Investigation lookup | Optional denormalized `investigation_id` and `branch_id`, copied from initial input when supplied |
| Timestamp | `updated_at` |

The cursor primary key is the task/run id, not an investigation or branch id.

### `workflow_state_transitions`

The transition table is append-only, keyed by `(run_id, seq)`. It records source and destination states, event name, input/output hashes, duration, error metadata, and timestamp. Normal attempts produce an `entered` row followed by an `exited:*` row. An unmatched `entered` row can therefore show where an attempt stopped.

Events include `exited:ok`, `exited:retry`, `exited:timeout_retry`, `exited:timeout`, `exited:failed`, `exited:failed_in_failure_handler`, and `exited:phase_handoff`.

Exception messages are redacted to the exception class by default. Only `WorkflowSafeMessage` subclasses opt into persisted message text, truncated to 2,000 characters. Worker logs carry diagnostic tracebacks. Transition retention is handled by the platform reaper; modules must not update or delete history themselves.

## Execution sequence

```mermaid
sequenceDiagram
    participant W as ARQ worker
    participant E as DurableStateMachine
    participant H as State handler
    participant DB as PostgreSQL
    participant R as Redis/SSE

    W->>E: execute(run_id, definition, initial_input)
    E->>DB: Load or create cursor
    loop Until terminal or job step limit
        E->>DB: Commit entered transition
        E->>E: Build fresh services
        E->>H: Await handler with timeout and heartbeat
        H-->>E: StateResult
        E->>E: Validate next state and output
        E->>DB: Commit exited transition + cursor update + run outcome
        E->>R: Best-effort post-commit transition event
    end
    E-->>W: Terminal state input
```

The engine caps one invocation at 1,000 transitions. Exceeding that limit moves the cursor to `__crashed__` instead of allowing a malformed graph to spin indefinitely.

## Cursor initialization and resume

1. **No cursor:** insert the definition's start state with `initial_input`, retry count zero, and version zero. A concurrent-insert loser reloads the winner.
2. **Existing cursor:** persisted state and input win; the new `initial_input` is ignored.
3. **Same-definition terminal cursor:** execution is a no-op, which makes a repeated terminal ARQ attempt safe.
4. **Different-definition terminal cursor:** only a definition with `allow_phase_handoff=True` can reset it. A row lock serializes handoff, and the handoff audit row plus cursor reset commit together.
5. **Dispatcher retry during inner execution:** a locked cursor read lets the dispatcher recover the inner definition id and resume it instead of restarting at the dispatcher start.

Changing a live graph requires a deliberate `definition_id` versioning decision. Existing cursors resume from persisted state; they are not migrated by editing a definition object.

## Transition outcomes

### Success

The engine validates the returned destination, rejects invalid output, then writes the exit audit row, advances the cursor, updates task heartbeat/run bookkeeping as applicable, and commits in one transaction. SSE fan-out happens after commit and does not define workflow correctness.

### Retriable exception

If the exception matches `retriable_on` and budget remains, the cursor stays in the same state with its original input and incremented retry/version counters. The exit audit and cursor update commit before the engine raises `arq.Retry` with backoff.

A non-matching exception or exhausted budget goes to `on_failure`, or `__crashed__` when no failure state is declared. If a state that is itself another state's failure handler raises, the engine forces `__crashed__` rather than recursively invoking failure handling.

### Timeout

Timeouts are non-retriable by default, even if `TimeoutError` appears in `retriable_on`. With `timeout_retriable=True` and budget remaining, the engine records `exited:timeout_retry` and re-enters the same state. This is suitable only when the handler reloads durable progress and can safely resume.

### Output-validation failure

Empty non-terminal output or an `output_schema` mismatch follows `on_failure`; without one it uses `__failed__`. The next input identifies the previous state and validation error. It is never converted into success.

## Concurrency and atomicity

- Cursor updates include the loaded `version`. A zero-row update raises `WorkflowConflictError`; the task wrapper converts it to an ARQ retry so the next attempt reloads current state.
- Each `exited:*` audit row and its cursor update share one transaction. Run finalization participates in that transaction.
- Transition sequence allocation is performed inside the insert statement, with bounded savepoint retries for primary-key races.
- Every committed transition stamps the task heartbeat. A background refresher also stamps it while a handler is running, then is cancelled on return, failure, or timeout.
- Redis/SSE publication after commit is best-effort. PostgreSQL cursor and transition rows are authoritative for replay position.

## Idempotency and external effects

Durable resume is not exactly-once execution. A process can stop after a handler's external effect but before the transition commit, causing that handler to run again.

Handlers should therefore:

- use stable domain keys or upserts for database writes;
- make remote requests idempotent where the provider supports it;
- record externally created resource ids before subsequent effects;
- avoid treating a client-side timeout as proof that a remote mutation did not happen;
- keep payloads JSON-clean and avoid embedding secrets in cursor or audit data.

`TaskQueue.submit()` separately hashes function, kwargs, and execution identity to deduplicate active submissions. A caller-provided deterministic `task_id` also binds the ARQ job id and workflow run id. These mechanisms complement, but do not replace, handler-level idempotency. See [Task Queue Operations](TASK_QUEUE_OPS.md#submission-deduplication-and-identity).

## Pause, recovery, and inspection

Pause/resume code archives and restores cursor state using `__paused__`; this state is intentionally outside the terminal set. Recovery respects operator-paused and cancelled work.

Worker startup and the once-per-minute reaper reconcile task rows, ARQ in-progress locks, and cursors. A running task with a resumable cursor but no owning ARQ lock can be requeued under the **same job id**. Terminal cursors whose task is no longer active are eligible for cleanup. The admin reconciler offers an on-demand, idempotent pass for one task.

Read-only inspection surfaces:

- `GET /tasks/{task_id}` for task and checkpoint availability;
- `GET /tasks/{task_id}/transitions` for an authorized task's history, capped at 500 rows;
- `GET /admin/workflows/runs` for cursor inspection by platform administrators;
- `GET /admin/workflows/runs/{run_id}/transitions` and `.../{seq}` for administrative audit reads;
- `POST /admin/reconcile` with a task id to evaluate and heal drift where the evidence supports it.

Do not repair workflow state by manually rewriting cursor JSON or deleting transition rows. Use module lifecycle operations, task controls, and the platform reconciler so PostgreSQL and Redis remain coordinated.

## Related source

- Contracts: `src/aila/platform/workflows/types.py`
- Engine: `src/aila/platform/workflows/engine.py`
- Run outcomes: `src/aila/platform/workflows/run_lifecycle.py`
- Transition logging and retention: `src/aila/platform/workflows/log.py`
- Task integration: `src/aila/platform/tasks/template.py`
- Recovery: `src/aila/platform/tasks/cursor_reaper.py` and `state_reconciler.py`
- Persistence: `src/aila/storage/db_models.py`
