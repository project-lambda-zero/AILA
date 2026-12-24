# Hello World Module

## Purpose and scope

`hello_world` is the smallest live reference for AILA's synchronous module contract. It proves automatic package discovery, capability metadata, tool registration, runtime dispatch, a simple staged workflow, deferred HTTP router mounting, authentication, and seed-version stamping.

It is a contract smoke/reference module, not a production analysis pipeline. New modules should start from [Template](../_template/README.md), not copy this intentionally minimal implementation.

## Current capabilities

| Surface | Current behavior |
|---|---|
| Module action | `hello_world.run`, chat-included, `risk="read"`, JSON delivery, minimum `reader` role |
| Payload | `HelloPayload`: optional `target_names: list[str]`, unknown fields forbidden |
| Options | `HelloOptions`: `force_refresh: bool = false`, unknown fields forbidden |
| Workflow | Synchronous in-process `prepare -> execute -> response_emit` |
| Action result | Fixed greeting plus a request echo in `module_payload`; no external work |
| Direct tool | One registered `hello_world.greet` tool implemented by `HelloGreetTool` |
| HTTP | One authenticated `GET /hello_world/status` route |
| Persistence | Inserts or updates only `SeedVersionRecord` for `hello_world`, seed version `1` |
| Background work | None: no `@platform_task`, worker track, or durable workflow |
| Reasoning | None beyond protocol defaults |
| Shell UI | **No page, rail entry, wizard, widget, or module frontend package** |

The workflow does not call `HelloGreetTool`; the action and direct tool are separate reference surfaces.

## Prerequisites

- Backend dependencies installed and the AILA application configured.
- Platform database initialization for normal startup and seed-version stamping.
- An authenticated caller for the status route and module operation policy.
- No Redis, worker, external provider, domain database table, or frontend package is required for the greeting workflow itself.

## Use

### Module action

Invoke `hello_world.run` through the platform's normal module-operation dispatch with:

```json
{
  "payload": {
    "target_names": ["example"]
  },
  "options": {
    "force_refresh": false
  }
}
```

The runtime validates those objects with `HelloPayload` and `HelloOptions`. A successful response has:

- `message`: `Hello from hello_world module!`
- `module_payload.request`: the module ID, copied target list, and `force_refresh` value
- `module_payload.greeting`: `hello`
- `artifacts`: an empty object

`force_refresh` is echoed by this minimal reference; it does not trigger a cache bypass or external rescan.

### Greeting tool

`hello_world.greet` accepts only the `greet` action and an optional `query`. Its result is:

```json
{
  "greeting": "Hello from hello_world module! query=example"
}
```

With no query, the string ends in `query=None`. Unsupported actions raise `ValueError`. The class sets `operator_invocable=True`; this does not make the workflow call the tool.

### Status route

```http
GET /hello_world/status
Authorization: Bearer <access-token>
```

The response model is:

```json
{
  "module": "hello_world",
  "status": "ok"
}
```

The route uses `require_auth` and the module router retains the platform's default `auth_required=True`. It is not an anonymous liveness endpoint.

## Architecture and files

```mermaid
flowchart LR
    A[ModuleRequest] --> B[HelloWorldRuntime]
    B --> C[HelloPayload and HelloOptions validation]
    C --> D[prepare]
    D --> E[execute]
    E --> F[response_emit]
    F --> G[PlatformResponse]
    H[HelloWorldModule.route_specs] --> I[GET /hello_world/status]
    J[HelloWorldModule.register_tools] --> K[hello_world.greet]
```

| File | Responsibility |
|---|---|
| `module.py` | `HelloWorldModule`, `hello_world.run` profile, deferred route import, tool registration, runtime construction, seed stamping |
| `runtime.py` | Validates request payload/options and invokes `HelloWorldWorkflow` |
| `workflow.py` | Stage enum, typed mutable context, three handlers, stage registry/order, concurrency declarations, response emission |
| `contracts/__init__.py` | Strict `HelloPayload` and `HelloOptions` models |
| `capabilities.py` | Description, `hello_world.greet` tool list, and two routing examples |
| `tool_keys.py` | `HELLO_WORLD_GREET_TOOL = "hello_world.greet"` |
| `tools/__init__.py` | Separate single-action `HelloGreetTool` |
| `api_router.py` | `HelloWorldStatusResponse` and authenticated `/status` router factory |
| `services/`, `reporting/` | Empty package locations; no implemented services or reports |

`build_runtime()` constructs `HelloWorldRuntime` with module/action identity and the capability profiles. The runtime performs no I/O beyond validation and the synchronous workflow.

### Workflow details

- `prepare` writes the request echo into `module_payload`.
- `execute` sets the fixed message and `greeting` value.
- `response_emit` causes the orchestrator to return `PlatformResponse`.
- `STAGE_ORDER` and `HANDLER_REGISTRY` cover all three stages.
- Handlers declare `parallel_safe` and `writes_fields`; the workflow itself runs sequentially.

This is not a `WorkflowDefinition` executed by `DurableStateMachine`. It has no persisted cursor, retry policy, pause/resume, or task record.

### Discovery and UI boundary

The non-underscored package is discovered automatically. No entry is added to `platform/modules/builtin.py`.

Current `frontend/src/console/nav.ts` and the page registry contain no `hello_world` surface. There is no `hello_world/frontend/` directory. The backend reference is complete without a shell page.

## Verification

The existing focused smoke suite covers layout, factory/protocol compliance, automatic discovery, route specs/router construction, tool registration, profiles, optional method defaults, and runtime construction:

```bash
python -m pytest tests/test_hello_world_smoke.py -q
```

Relevant API contract coverage also lives in:

- `tests/api/test_app_deps_deep_review.py` for route discovery;
- `tests/api/test_xcut_openapi_module_discovery.py` for authenticated OpenAPI surface;
- `tests/api/test_93_rbac_exhaustive_matrix.py` for status-route role access;
- `tests/platform/operations/test_real_catalog.py` for the action, route, and direct-tool catalog.

For local changes, also run the focused compile, lint, honesty/liveness, and operation tests described in the [verification standard](../../../../docs/module-standard/05-shell-security-and-verification.md).

## Extending a real module

Use `_template` and follow the [Module Authoring Tutorial](../../../../docs/MODULE_TUTORIAL.md). The normative requirements are in the [Module Standard](../../../../docs/MODULE_STANDARD.md). Do not extend `hello_world` into a production domain module or add placeholder reports, agents, queues, or UI merely to fill its empty surfaces.
