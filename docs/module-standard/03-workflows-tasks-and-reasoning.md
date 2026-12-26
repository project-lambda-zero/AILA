# Workflows, Tasks, and Reasoning

[Module Standard index](../MODULE_STANDARD.md)

This document defines synchronous workflows, durable execution, task queues, and reasoning-module extension points.

## Select the execution model

Use the simplest model that satisfies the behavioral requirement:

| Model | Appropriate use | Not appropriate |
|---|---|---|
| Simple in-process workflow | Small synchronous actions with no resume requirement | Long scans, investigations, restartable jobs, cross-process progress |
| Durable `WorkflowDefinition` | Multi-stage work, retries, persisted cursors, operator lifecycle | A trivial response that needs no durable state |
| Reasoning investigation | Evidence-driven, multi-turn agent work with explicit outcomes | Deterministic dispatch dressed up as an agent |

A public action MAY validate and enqueue durable work while its runtime remains thin. The returned delivery and task identity MUST match that behavior.

## Simple staged workflows

The `hello_world` reference and the template's `TemplateWorkflow` demonstrate a synchronous state machine:

- a `StrEnum` names stages;
- `STAGE_ORDER` defines default sequencing;
- `HANDLER_REGISTRY` maps every stage to a handler;
- handlers mutate a typed context and return an optional explicit next stage;
- a final stage produces `PlatformResponse`;
- import-time checks reject missing stage handlers.

Handlers registered in this pattern MUST declare `parallel_safe` and `writes_fields` after their definitions. Mark a handler parallel-safe only when its reads/writes cannot conflict with another parallel handler. List every top-level context field it may assign, including conditional writes. Use an empty list for read-only handlers. Sequential stages remain the default when no explicit parallel scheduler exists.

Do not imply durability, retries, or worker execution for this in-process pattern. `force_refresh` and similar options MUST affect real behavior or be removed from the public contract when implementing a production action.

## Durable workflow definitions

The durable engine persists workflow cursors and transitions in PostgreSQL. A `WorkflowDefinition` declares:

- stable `definition_id`, versioned when incompatible graph changes would affect in-flight runs;
- non-terminal `start_state`;
- a mapping of state names to `StateSpec`;
- async `services_factory(run_id)` that builds a fresh services bundle;
- optional dispatcher metadata and phase-handoff behavior.

State and definition identifiers MUST remain within the engine's 128-character bound. Reserved terminal states are auto-registered:

- `__succeeded__`
- `__failed__`
- `__cancelled__`
- `__crashed__`

`__paused__` is a resumable non-terminal engine state, not a successful or failed outcome. Do not redefine reserved terminal handlers.

### Handler contract

A durable handler has this shape:

```python
async def state_step(
    state_input: dict[str, Any],
    services: MyWorkflowServices,
) -> StateResult:
    ...
```

The handler returns `StateResult(next_state=..., output=...)`.

Requirements:

1. `output` MUST be JSON-serializable. Convert Pydantic models with `model_dump(mode="json")`; convert datetimes, UUIDs, bytes, sets, and custom objects explicitly.
2. `state_input` is a dictionary containing initial task input or the previous output. Validate the expected envelope at the module boundary.
3. Preserve unrelated envelope keys when advancing a shared snapshot.
4. Handlers MUST be idempotent under retry, timeout recovery, and crash recovery. Use durable idempotency keys or state checks for external effects.
5. Build dependencies through the services bundle. Do not hide global sessions, ad hoc Redis connections, or unbounded clients in module-level state.
6. Progress and audit events MUST report real transitions and results through the configured emitter. Do not synthesize percentages or completion.
7. Cancellation and timeout can interrupt non-database effects. Design those effects so a repeated attempt cannot duplicate an unsafe action.

`WorkflowServices` is rebuilt for state execution. A service-build failure follows the engine's failure path; it is not a successful empty state.

### `StateSpec` policy

| Field | Contract |
|---|---|
| `handler` | Async handler for the state. |
| `timeout_s` | Wall-clock bound enforced with `asyncio.wait_for`; default 300 seconds. |
| `max_retries` | Consecutive per-state retry budget; default 0. |
| `retriable_on` | Tuple of `BaseException` subclasses eligible for retry; default empty. |
| `on_success` | Declared success edge. A handler's `next_state` selects the actual transition. |
| `on_failure` | Failure target after retries; absent means the engine crash path. |
| `output_schema` | Optional Pydantic model applied before advancing. Forbidden on reserved terminal states. |
| `terminal` | Engine exits without invoking the handler. |
| `backoff` | Optional state-specific retry delay function. |
| `timeout_retriable` | Re-enter the same resumable state on timeout within `max_retries`; use only when the handler reloads durable progress. |

Declare `on_success` for every non-terminal production state so full graph validation checks reachability, reachable terminal states, and dead states. Every `on_success` and `on_failure` target MUST exist.

Retry specific transient infrastructure exceptions. Validation, authorization, permanent domain failures, and cancellation MUST NOT be hidden by broad retry tuples. A timeout is not automatically retriable.

### Dispatcher definitions

A two-level dispatcher sets `is_dispatcher=True` and a non-empty `dispatches_to` map. The `@platform_task` wrapper runs the dispatcher, reads `selected_definition_id`, validates that selection, and runs the selected inner definition under the same run ID.

Modules MUST NOT call `DurableStateMachine.execute()` to recreate this wrapper-owned dispatch sequence. The selected definition and response envelope MUST be explicit. `allow_phase_handoff=True` is for the authorized dispatcher-to-inner transition, not a general license to rewrite another run's terminal cursor.

## Platform tasks and worker tracks

Declare background entry points with `@platform_task`:

```python
@platform_task(
    track="my_module",
    module_id="my_module",
    max_tries=2,
    timeout_s=1800.0,
    retriable_on=(OSError, TimeoutError, ConnectionError),
    definition=MY_WORKFLOW,
)
async def run_my_module_work(ctx: TaskContext, **kwargs: Any) -> dict[str, Any]:
    ...
```

When `definition=` is present, the wrapper executes the workflow engine; the decorated body is not the workflow implementation. Without a definition, the async body performs the task and returns a JSON-compatible dictionary.

### Serialization and identity

- Every submitted kwarg MUST be JSON-serializable before `TaskQueue.submit()` or durable execution. Serialize Pydantic models with `model_dump(mode="json")`.
- Task registration and enqueue identity use the fully qualified `fn.__module__ + "." + fn.__qualname__`. Never enqueue by a bare function name.
- Module-prefixed function names are recommended for readability, but correctness comes from the qualified registration key.
- Preserve the task record's user/team/execution identity through platform submission APIs. Do not accept identity or secret tokens as agent-controlled kwargs.
- Construct worker-side queues as `TaskQueue(config_registry=ConfigRegistry(), module_id="<module_id>")`. `track` is a submission argument, not a constructor argument.

### Worker declaration and deployment

A module with owned queues MUST declare every expected track in `worker_tracks`. The platform derives automatic worker-health expectations from these declarations. The track in `@platform_task`, every `TaskQueue.submit(track=...)`, and the running worker's `-q` value MUST agree.

Start the required worker explicitly:

```bash
python -m aila worker -q my_module
```

A queue without a worker leaves work queued. There is no silent in-process production fallback when Redis or a worker is unavailable. Adding a new module does not require editing the worker's package scan, but deployment configuration MUST actually run its queue.

Worker processes import non-underscored packages' `workflow/task.py` at bootstrap. Keep task imports safe before database availability and restart workers after Python changes.

## Reasoning modules

A reasoning module owns domain investigation behavior while reusing platform reasoning infrastructure.

### Module declarations

- `module_kind()` returns `reasoning` by default. Deterministic aggregation/scoring modules with no reasoning surface SHOULD return `pipeline`.
- `reasoning_strategies()` publishes module-owned `ReasoningStrategyDeclaration` values to the platform strategy registry. The platform owns the `generic` family; domain families belong to modules.
- `reasoning_domain_profiles()` publishes the domain's strategy and profile declarations. Empty declarations MUST be intentional and consistent with the module kind.
- `persona_router()` returns the module's bounded `PersonaRouter` subclass when it has an agent panel, using a deferred import. Persona-less modules return `None`.
- `evidence_validators()` contributes module-owned validators without platform imports of concrete validator classes.

### Agent and tool boundaries

VR and malware researchers subclass `AgentTurnRunnerBase`; module executors subclass `ToolExecutorHelpersBase` and define their own MCP server allowlists. Forensics uses a separate panel loop, so do not assume every reasoning module shares one concrete researcher.

A reasoning module owns:

- persona and branch construction, domain prompts, researcher hooks, and finalization;
- the finite tool/server allowlist and module-specific tool error handling;
- investigation, branch, message, outcome, finding, and review persistence;
- synthesis, verification, outcome review/dispatch, and report behavior;
- knowledge namespaces and domain strategy declarations.

The platform owns shared turn-loop mechanics, message persistence helpers, idempotency, reasoning-state services, MCP transport/middleware, task execution, audit/events, cost accounting, and generic steering infrastructure.

Agents MUST NOT receive arbitrary server or filesystem access by default. Keep allowlists finite, validate structured reasoning decisions, use platform knowledge/recall interfaces, and preserve tool evidence rather than converting unsupported claims into findings.

### Finding lifecycle extensions

Modules that own findings MAY extend the platform finding state machine through `workflow_definitions()` and ownership checks through `finding_exists()`.

- Do not redefine the platform's unprefixed base states.
- Prefix every module-added state with `<module_id>.`.
- Return explicit `states` and `transitions` mappings.
- Answer `finding_exists()` through the caller's team-scoped session. Do not open an unscoped session or infer cross-module ownership.

## Optional operational policies

`task_control_policy()` MAY refuse generic task cancellation and direct operators to a module-owned lifecycle endpoint. The platform resolves the policy by the task's owning module, not by queue name. Return `None` when generic cancellation is correct.

`scan_submission_track()` is only for a module that accepts the shared scan-submission endpoint. Do not declare it merely because the module has some other background task.

## Related contracts

Previous: [Capabilities, tools, and contracts](02-capabilities-tools-and-contracts.md). Next: [HTTP, configuration, and persistence](04-http-configuration-and-persistence.md). See also the [Workflow Stages Guide](../WORKFLOW_GUIDE.md) and [Task Queue Operations](../TASK_QUEUE_OPS.md).
