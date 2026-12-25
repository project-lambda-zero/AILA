# AILA Pitfall Guide

[Documentation index](README.md) | [Golden rules](GOLDEN_RULES.md) | [Workflow guide](WORKFLOW_GUIDE.md) | [Test guide](TEST_GUIDE.md)

These are current, source-backed failure modes and the contracts that avoid them. For detailed behavior, follow the linked owning guide instead of adding a second implementation convention.

## Async and database boundaries

### 1. Calling synchronous `session_scope()` in async code

A synchronous session/DB operation on the event loop blocks other requests and tasks. Async routes, handlers, agents, and tests must use `UnitOfWork` or `async_session_scope()`.

```python
async with async_session_scope() as session:
    result = await session.exec(statement)
    await session.commit()
```

If a genuinely synchronous library must be called, use the platform's blocking-I/O boundary deliberately. Do not wrap the entire async request in a thread as a substitute for correct session ownership.

### 2. Creating a driver engine inside a feature module

Modules should not import asyncpg/psycopg engine constructors or create independent pools. That bypasses team scope, cached-engine lifecycle, configuration, and test isolation. Use the platform UoW/session services.

### 3. Using `session.add()` for a row that may already exist

`add()` is an insert request for a new instance. Reusing a primary key can produce an integrity error. Load and update the row, or use `session.merge()` when insert-or-update by primary key is the intended contract. Consider relationships and team scope rather than merging arbitrary detached graphs.

### 4. Assuming commit makes response serialization safe

A route can commit domain state and then fail while serializing a response. With `ConfigDict(extra="forbid")`, an undeclared summary kwarg is enough to trigger this. Every value passed to a response/summary model must be declared on that model and covered by a test that serializes the real result.

### 5. Treating bootstrap `create_all` as an upgrade migration

The repository has real bootstrap/runtime schema-creation paths, but they do not alter an existing table safely. Every persistent model change still needs an Alembic revision and an upgrade test against an existing database. Do not add ad hoc table DDL to compensate for a missing migration.

### 6. Reusing generic constraint names across modules

Use module-prefixed names for explicitly named constraints and indexes. This avoids cross-module name collisions and makes migration ownership clear. Never rename a constraint casually on a live schema without the corresponding migration.

### 7. Losing team or personal execution scope

Background work must use the identity persisted on `TaskRecord`; a worker does not inherit an API request's ambient context automatically. Submit root tasks with the correct user/team/grant identity and let `@platform_task` reconstruct/reauthorize it. Do not accept a team id from an untrusted task kwarg as authorization.

## Module discovery and imports

### 8. Adding a manual central module registration entry

Feature modules are discovered with `pkgutil` from top-level packages under `aila.modules`. There is no central builtin module list to update. The package must satisfy the required layout and expose zero-argument `create_module()` returning `ModuleProtocol`.

### 9. Expecting `_template` to load in production

Packages whose short name starts with `_` are skipped. `_template` is a copy-me scaffold, not a live module. Rename the copied package, replace placeholders, set its real module id, migrations, tasks, and queues, and restart processes.

### 10. Declaring a `module_id` different from the folder name

Discovery validates that `module_id` equals the package's short name. A mismatch disables that module with a startup warning. Keep folder, module id, config namespace, tool-key prefix, and shell module key aligned.

### 11. Assuming API startup proves every module loaded

Discovery catches specified import/validation failures, logs a warning, and skips the bad package so other modules can start. Check startup logs and the expected routes/tools rather than treating a healthy process as proof that every module loaded.

### 12. Importing another feature module

Python modules must not import each other's internals. Put genuinely shared contracts/services in platform, or communicate through public platform/module interfaces. Copying a domain-specific helper into several modules is not automatically reuse; first decide whether the behavior actually belongs to platform.

### 13. Turning the bootstrap exceptions into a general import permission

`platform/modules/builtin.py` may import the feature package for discovery. `platform/tasks/worker.py` may scan and import `<module>.workflow.task` to register decorators. These are composition/bootstrap exceptions, not permission for platform services to call module domain logic.

### 14. Importing `api_router` eagerly in `module.py`

Defer the router import to `route_specs()`. Eager imports can create module/runtime cycles and are checked by the honesty audit. Keep route-spec `tool_keys` tuple-valued as required by the protocol.

### 15. Forgetting public exports

Public modules and package `__init__.py` files declare accurate `__all__`. Do not export underscore-private names or leave stale exports after a rename. Underscore-prefixed private modules need no public export list.

## Configuration and errors

### 16. Reading registry-owned configuration with `os.getenv`

Module/platform runtime knobs belong in a `ConfigRegistry` schema. Resolution supports environment, cached database value, and schema default, with cross-process invalidation through Redis. Direct environment reads bypass typing, defaults, administrative writes, and cache behavior.

### 17. Catching `Exception` without a boundary reason

Catch expected transport, timeout, parsing, or database exceptions at the layer that can handle them. Do not convert unexpected defects into empty results or fake success. Worker cron/reaper isolation is a deliberate operational boundary, not a pattern for ordinary domain handlers.

### 18. Returning success after an unavailable dependency

If a required broker, LLM, analyzer, runtime, or backend operation is unavailable, return/raise the explicit unavailable or failure contract. Do not manufacture cached findings, progress, health, or completion.

## Durable workflows and tasks

### 19. Calling the engine from module orchestration

Bind a `WorkflowDefinition` to `@platform_task(definition=...)`. Module routes and handlers should not create a second engine loop. The wrapper owns run creation, plan updates, execution, dispatcher handoff, and ARQ error integration.

### 20. Putting a workflow task where workers do not import it

Worker bootstrap imports `<module>.workflow.task` for feature modules. A decorator in an unimported module never reaches ARQ's function map. Platform-owned tasks outside that convention must be listed in the explicit platform bootstrap imports.

### 21. Enqueueing a bare function qualname

Task registry keys are fully qualified as `<python-module>.<qualname>`. Submit the decorated callable through `TaskQueue` and preserve `TaskRecord.fn_path` for resume/requeue. A bare `__qualname__` can be unresolved or collide with another module's function.

### 22. Passing `track` to the `TaskQueue` constructor

The constructor takes `config_registry` and `module_id`. The track belongs to `submit(track=..., fn=..., kwargs=...)` and to `@platform_task(track=...)`.

### 23. Passing Pydantic or Python objects as task kwargs

Task kwargs and workflow `StateResult.output` require strict JSON values. Serialize Pydantic models with `model_dump(mode="json")`; convert UUIDs, datetimes, enums, and dataclasses explicitly. Do not rely on `default=str`, which changes the deduplication contract.

### 24. Expecting state output to merge automatically

The next cursor receives exactly `StateResult.output`. Carry needed fields forward with `{**state_input, ...}` or return a new complete envelope. Empty output from a non-terminal handler is rejected.

### 25. Treating `on_success` as the runtime transition

The handler's `next_state` selects the next state. `on_success` declares graph metadata used for target/reachability validation. Keep both consistent; declaring an edge does not fix a handler that returns another destination.

### 26. Making every timeout retriable

Timeouts are non-retriable by default. `timeout_retriable=True` re-enters the same state only while budget remains and is safe only when the handler reloads durable progress. Retrying a non-idempotent external operation after a client timeout can repeat the effect.

### 27. Assuming cursor persistence gives exactly-once side effects

A crash can happen after an external mutation but before cursor commit. Use stable domain keys, upserts, remote idempotency keys, and recorded resource ids. Never infer that a remote mutation did not happen merely because the local attempt timed out.

### 28. Manually rewriting reserved cursor states

`__succeeded__`, `__failed__`, `__cancelled__`, and `__crashed__` are terminal cursor states. `__paused__` is non-terminal and stores the prior state in `archived_state`. Use lifecycle/task controls and the admin reconciler; direct cursor or Redis edits can desynchronize the three execution signals.

### 29. Retrying an ambiguous deterministic submission blindly

A lost Redis response can occur after the broker accepted the job. With deterministic ids and preserved ambiguous submissions, locate and reconcile the exact task before retrying. Active-input deduplication and same-job-id recovery are safer than generating a fresh id.

### 30. Starting too few queues

The full launcher has ten queues: `default`, `vr`, `vulnerability`, `forensics`, `malware`, `pentest`, `pentest_runtime`, `forensics_readiness`, `reporting`, and `sessions`. `make dev-all` starts only four; `start-linux.sh` omits `vr` and `malware`. A submitted task remains without execution if its track has no listener.

### 31. Forgetting that workers do not reload

Restart every affected worker after Python task/workflow/agent changes. Use targeted `start.sh restart-worker <queue>` where available. Check import/registration warnings after restart.

### 32. Treating queue depth as the only liveness signal

`TaskRecord.status`, workflow cursor state, and ARQ in-progress/queue keys can disagree. Inspect all relevant signals and use `POST /admin/reconcile` for supported per-task healing. Do not call a task live merely because one row says `running`.

## Tests and quality gates

### 33. Running the shared fixtures against a valuable database

The test bootstrap terminates other connections, drops and recreates `public`, creates the schema, and stamps Alembic head. Use a dedicated disposable `aila_test` URL only. Never point it at development or production.

### 34. Assuming `make dev-up` creates `aila_test`

The Compose app database and the test database are distinct. Create the test database once or configure another dedicated URL. The bootstrap creates the pgvector extension and schema after connecting.

### 35. Claiming either that no test needs Redis or that every test does

JWT revocation and many broker edges are mocked/reset by shared fixtures. Real queue, stream, worker-health, and recovery tests still require Redis or declare a reachability skip. Match infrastructure to the focused test's actual behavior.

### 36. Expecting `ASGITransport` to run FastAPI lifespan

The shared async client creates app state explicitly and does not run lifespan by default. Initialize lifespan-owned dependencies in the test or use a lifespan-aware harness. For SSE, use bounded async streams rather than reading an infinite response to completion.

### 37. Sharing one test database across concurrent pytest processes

The schema reset and per-test row deletion are process-local coordination mechanisms, not cross-process isolation. Give concurrent runs different database URLs.

### 38. Saying pytest-asyncio or frontend tests are missing

`pytest-asyncio` is declared in the `dev` extra and `asyncio_mode = "auto"` is configured. The shell has real Vitest/jsdom/Testing Library tests under `frontend/src` and frontend scripts. Run `pnpm --filter @aila/shell test`.

### 39. Treating `make check` or CI as the complete test suite

`make check` runs static/compile/typecheck gates, not pytest, Vitest, frontend lint, production build, or security scans. Current CI adds the frontend build but runs neither pytest nor Vitest; frontend lint is non-blocking there. Report each verification separately.

## Frontend workspace and UI

### 40. Creating a per-module frontend package

There is one runtime SPA, `@aila/shell`. Add API types/hooks, navigation, page configs or bespoke registry entries, and optional shell wizards/widgets. No `frontendSpec`, extension-registry package, or module-owned frontend workspace is part of the current architecture.

### 41. Adding a rail page without a registry entry

`openNamedPage` resolves `<module>:<page>` through the page registry. Add the `PAGE_CONFIGS` or `BESPOKE` entry in the same change as `MODULES`. Apply the same resolution check to wizard and widget targets.

### 42. Adding an undeclared bare import or literal shared version

Declare runtime/build imports in `frontend/package.json`. Reference shared versions through the pnpm catalogs and regenerate `pnpm-lock.yaml` with `pnpm install`; do not hand-edit it.

### 43. Reintroducing a no-CSS-framework rule

The shell currently uses Tailwind 4 and shadcn, with `globals.css` importing Tailwind/shadcn/tw-animate/tw-shimmer and Vite using `@tailwindcss/vite`. Use existing shadcn primitives, Tailwind utilities, theme tokens, and product-specific CSS coherently. Do not add a competing framework or a parallel token system.

### 44. Writing a new chat shell

The workstream chat uses assistant-ui and shell-owned thread/attachment/tool-approval elements. Extend those components and the existing session runtime. Do not add a second chat framework or a module-local imitation.

### 45. Calling `fetch()` directly from a page

Use the typed client and hooks in `frontend/src/api/` so bearer renewal, team scope, errors, and query behavior remain consistent. The existing routing model uses History API query strings; do not add a second router for one page.

### 46. Reporting optimistic success without backend confirmation

Disable/wait/render according to actual request and stream state. Show explicit errors and unavailable states. Vitest tests should verify this behavior rather than mock a success that the component invented itself.

## Related references

- [Durable State Machine Design](DURABLE_STATEMACHINE_DESIGN.md)
- [Task Queue Operations](TASK_QUEUE_OPS.md)
- [Production Rubric](PRODUCTION_RUBRIC.md)
- [Frontend Module Standard](FRONTEND_MODULE_STANDARD.md)
- [API Errors](API_ERRORS.md)
