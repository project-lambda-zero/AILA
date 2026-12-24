# Workflow Authoring Guide

[Documentation index](README.md) | [Engine internals](DURABLE_STATEMACHINE_DESIGN.md) | [Queue operations](TASK_QUEUE_OPS.md)

Use this guide to add or change a workflow. The platform owns execution, cursors, task registration, retries, and recovery. A module owns its definitions, handlers, service bundle, domain persistence, and response contracts.

## Choose the execution model

| Need | Implemented model |
|---|---|
| Short synchronous reference flow | Explicit `STAGE_ORDER` plus `HANDLER_REGISTRY`, as in `hello_world/workflow.py` |
| Resumable background work | `WorkflowDefinition` bound to `@platform_task` |
| Adaptive investigation phases | `PhaseGraphSpec` with `build_phase_workflow` or `build_dispatch_workflow`, which produces a durable definition |
| One async unit without a state graph | `@platform_task` without `definition` |
| Fenced live pentest action | The pentest live task state machine and runtime queue, not a generic module workflow |

Do not call `DurableStateMachine.execute()` from module handlers or route code. Bind the definition to `@platform_task`; the wrapper creates run records, drives execution, and handles dispatcher handoff. Direct engine calls remain useful in focused engine tests.

## Current workflow inventory

The authoritative graphs are the definitions in source. Their current responsibilities are:

| Area | Definition and execution shape |
|---|---|
| Vulnerability dispatch | `VULNERABILITY_DISPATCHER_V1`: routing and operation selection |
| Vulnerability full analysis | `VULNERABILITY_FULL_ANALYSIS_V1`: inventory, advisory, intel, scoring, report, persist, response emit |
| Vulnerability report modes | Separate definitions for summary, count, findings, and CVE explanation |
| VR investigation | `VR_INVESTIGATE_HUB`: setup, discovery-driven phase hub, and emit; separate tasks cover ingestion, fuzzing, PoC work, synthesis, verification, outcomes, reports, and evaluation |
| Malware investigation | `MALWARE_INVESTIGATE_HUB`: setup and readiness-gated triage, discovery-gated unpack/config extraction, full analysis, and emit; separate synthesis, verification, outcome, ingestion, and playbook tasks |
| Forensics dispatch | `FORENSICS_DISPATCHER_V1`: selects full analysis, freeflow, or raw-directory intake |
| Forensics full analysis | `FORENSICS_INVESTIGATE_HUB`: evidence-gated disk, memory, network, log, and binary lanes, followed by deep analysis, promotion, resolution, and writeup |
| Forensics freeflow | `FORENSICS_FREEFLOW_V1`: freeflow, promotion, writeup, response emit |
| Forensics raw directory | `FORENSICS_RAW_DIRECTORY_V1`: intake-only path |
| Forensics panel | Panel setup/investigate/emit plus a separate panel-writeup definition |
| Pentest assessment | `PENTEST_ASSESSMENT_V1`: prepare, execute, finalize, with an explicit failure state |
| Pentest live campaign | Explicit task state machines: campaign preflight/planning/admission on `pentest`, fenced action execution on `pentest_runtime` |
| Hello world | Synchronous prepare, execute, response emit; no worker queue |
| Template | A durable investigation scaffold, excluded from live discovery by its leading underscore |

A module can also expose asynchronous report or readiness tasks outside its main graph. Queue ownership is listed in [Task Queue Operations](TASK_QUEUE_OPS.md#queue-inventory).

## Handler contract

A durable handler is an async function that accepts the complete current input and a fresh service bundle, then returns `StateResult`.

```python
from aila.platform.workflows import StateResult


async def prepare(
    state_input: dict[str, object],
    services: WorkflowServices,
) -> StateResult:
    request_id = str(state_input["request_id"])
    return StateResult(
        next_state="respond",
        output={
            **state_input,
            "prepared": True,
            "request_id": request_id,
        },
    )
```

Rules:

1. Treat `state_input` as data from a previous attempt, not as a trusted Python object.
2. Return JSON-native dictionaries, lists, strings, numbers, booleans, and nulls only.
3. Carry forward every field later states need. `output` replaces state input; the engine does not merge it.
4. Return a non-empty output from every non-terminal handler.
5. Return an existing declared state or a reserved terminal as `next_state`.
6. Raise expected transient exceptions so retry policy can classify them. Do not convert failure into an empty successful result.
7. Make external effects safe to repeat. A retry can occur after an effect but before the cursor commit.

`StateResult` rejects non-JSON output when it is constructed. This includes raw UUID, datetime, enum, dataclass, and Pydantic values. Use `model_dump(mode="json")`, ISO strings, and explicit string conversion at the boundary.

## Define states and services

A services factory is called for every state execution. Construct or acquire dependencies there rather than capturing attempt-specific sessions or clients in a global handler closure.

```python
from dataclasses import dataclass

from aila.platform.workflows import (
    RESERVED_SUCCEEDED,
    StateSpec,
    WorkflowDefinition,
    WorkflowServices,
)


@dataclass(slots=True)
class ExampleServices:
    run_id: str

    @classmethod
    async def build(cls, run_id: str) -> "ExampleServices":
        return cls(run_id=run_id)


async def build_services(run_id: str) -> WorkflowServices:
    return await ExampleServices.build(run_id)


EXAMPLE_WORKFLOW = WorkflowDefinition(
    definition_id="example.request.v1",
    start_state="prepare",
    states={
        "prepare": StateSpec(
            handler=prepare,
            timeout_s=60.0,
            max_retries=2,
            retriable_on=(TimeoutError, ConnectionError),
            on_success="respond",
        ),
        "respond": StateSpec(
            handler=respond,
            timeout_s=30.0,
            on_success=RESERVED_SUCCEEDED,
        ),
    },
    services_factory=build_services,
)
```

The example omits module-specific services, but not the execution contract: `prepare` and `respond` are normal handlers, every output is JSON data, and every declared edge has a target.

### `StateSpec` decisions

- Set `timeout_s` to the expected external operation, not to the lifetime of the whole investigation.
- List only genuinely transient exception classes in `retriable_on` and set a finite `max_retries`.
- Use `on_failure` for a real compensation or domain-status handler. Without it, ordinary handler failure ends at `__crashed__`.
- Set `output_schema` when downstream code depends on a stable output shape.
- Declare `on_success` on production states so static graph validation can check reachability and terminal reachability.
- Use `timeout_retriable=True` only for resumable handlers that reload durable progress. A timeout otherwise follows failure handling even when a timeout exception is listed in `retriable_on`.

The handler's returned `next_state` drives runtime dispatch. `on_success` documents and validates the expected edge; it does not remove the need to return the correct destination.

## Bind a definition to a task

```python
from aila.platform.tasks.context import TaskContext
from aila.platform.tasks.template import platform_task


@platform_task(
    track="example",
    module_id="example",
    max_tries=3,
    timeout_s=3600.0,
    definition=EXAMPLE_WORKFLOW,
)
async def run_example(ctx: TaskContext, **kwargs: object) -> dict[str, object]:
    """Registration seed; the decorator runs EXAMPLE_WORKFLOW."""
    del ctx, kwargs
    ...
```

When `definition` is present, the decorator executes the definition instead of the seed body. Put the task in `<module>/workflow/task.py`: worker bootstrap imports that path to fire decorators before building ARQ's function map.

Task names are registered as `module.qualname`, so identically named functions in different modules remain distinct. Submit the decorated callable through `TaskQueue`; never enqueue a bare `__qualname__` string.

For a task without a workflow definition, the async body performs the work and returns a JSON-serializable dictionary. `TaskContext` exposes the task/run id, attempt number, user/team identity, and personal execution metadata.

## Two-level dispatch

A dispatcher selects one of several inner definitions:

1. Define the dispatcher with `is_dispatcher=True` and a `dispatches_to` mapping keyed by stable definition ids.
2. Its terminal output includes `selected_definition_id` plus the inner input.
3. Bind the dispatcher definition to `@platform_task`.
4. Each inner definition sets `allow_phase_handoff=True` and is present in `dispatches_to`.
5. The wrapper creates/updates `WorkflowRunRecord.plan_json`, executes the dispatcher, resolves the selection, and runs the inner definition with the same run id.

The inner definition receives the dispatcher terminal input without `selected_definition_id`. The platform handles cursor handoff and retry-during-inner-run recovery. Module code must not implement a second dispatcher loop around the engine.

## Adaptive phase graphs

For multi-persona investigations, use the platform phase-graph substrate rather than adding another turn engine:

- `PhaseSpec` describes a bounded loop, optional tool allowlist and prompt family, turn cap, static exit or router, entry gate, retry wall, and domain directive.
- `build_phase_workflow` adds shared setup and emit states around ordered or routed phases.
- `build_dispatch_workflow` activates discovery-gated phases by condition, trust, capability, and priority.
- Module-provided builders bind domain records, branch creation, and loop behavior while the platform assembles the `WorkflowDefinition`.

VR, malware, and forensics use these primitives for their hub graphs. A phase's `catch_all` marker supports an open-ended terminal phase such as continued hunt. Keep evidence interpretation and domain prompts in the module; keep generic graph mechanics in the platform.

## Database and response patterns

Use `UnitOfWork` or `async_session_scope()` for async persistence. Do not call synchronous `session_scope()` in an async handler.

```python
from aila.platform.uow import UnitOfWork


async with UnitOfWork() as uow:
    existing = await load_domain_row(uow.session, row_id)
    if existing is None:
        uow.session.add(new_row)
    else:
        existing.status = "processed"
        uow.session.add(existing)
    await uow.commit()
```

Use `session.merge()` or an explicit load/update when the platform may already have created the row. Choose one approach based on the model's ownership and relationships; do not blindly add a potentially existing primary key.

A response emitter normally returns `{**state_input, "response": public_payload}` and transitions to `__succeeded__`. Ensure the public payload matches the module's response contract, including every field required by `extra="forbid"` models. Database commits can precede response serialization, so contract correctness is part of the workflow, not only an API concern.

## Submission and idempotency

All `TaskQueue.submit()` kwargs must be strictly JSON-serializable. Do not pass `RunState`, route decisions, request models, datetimes, UUID objects, or arbitrary class instances. Serialize at the route/service boundary.

Use deterministic task ids or normal active-task deduplication for logical singletons. Use `bypass_dedup=True` only for a deliberate continuation that must not match its own running task; it cannot be combined with a deterministic task id. Investigation/branch continuations also have branch-scoped protection against duplicate queued work.

Cursor persistence does not make non-database effects exactly once. Upsert generated artifacts, use provider idempotency keys where available, and record stable resource identifiers.

## Testing a workflow

Use focused tests with the real PostgreSQL fixtures described in [Test Guide](TEST_GUIDE.md). Cover behavior that a caller can observe:

- the initial state and each meaningful branch;
- JSON serialization and complete state-input carry-forward;
- output-schema rejection and failure routing;
- retry followed by resume from the persisted cursor;
- timeout behavior, including whether timeout retry is safe;
- repeated execution after a terminal cursor;
- dispatcher selection and invalid selection;
- idempotent domain effects after a repeated handler attempt;
- cancellation or pause behavior where the module exposes it.

Do not test only that a definition exists, that a handler does not raise, or that source contains a state name. Engine tests can use small definitions; module tests should also prove the domain records and public response produced by the real graph.

## Authoring checklist

- [ ] Correct execution model chosen; no duplicate orchestration loop.
- [ ] Stable definition id and complete declared graph.
- [ ] Every non-terminal handler returns non-empty, JSON-native output.
- [ ] Retry and timeout policy matches actual transient operations.
- [ ] Services are fresh per state execution and sessions are async.
- [ ] Definition is bound in `workflow/task.py` with the intended queue.
- [ ] Task kwargs and result payloads are JSON-serializable.
- [ ] External effects tolerate replay.
- [ ] Existing rows use update/merge semantics where required.
- [ ] Focused PostgreSQL-backed tests cover success, failure, and recovery.
- [ ] Queue launch and operator documentation include every new track.
