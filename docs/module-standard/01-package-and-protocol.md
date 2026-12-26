# Package, Discovery, and Protocol

[Module Standard index](../MODULE_STANDARD.md)

This document defines the feature-module package, loader, lifecycle, and ownership boundary.

## Required package layout

For `src/aila/modules/<module_id>/`, the layout validator requires these entries. `workflow.py` MAY be replaced by a `workflow/` package containing `__init__.py`.

```text
<module_id>/
  __init__.py
  module.py
  runtime.py
  capabilities.py
  workflow.py                 # or workflow/__init__.py
  tool_keys.py
  contracts/__init__.py
  tools/__init__.py
  services/__init__.py
  reporting/__init__.py
```

Common optional surfaces are:

```text
  api_router.py               # HTTP router factory
  config_schema.py            # ModuleConfigBase subclass
  db_models.py                # or db_models/ package
  workflow/task.py            # @platform_task entry points
  agents/                     # reasoning-module implementations
  _task_queue.py              # worker-side TaskQueue factory
```

Do not add empty packages or placeholder agents merely to imitate a larger module. Add a surface when the module implements its contract.

## Automatic discovery

`aila.platform.modules.builtin` scans the `aila.modules` package with `pkgutil.iter_modules`.

1. Plain `.py` files are ignored; only packages are candidates.
2. Package short names beginning with `_` are skipped.
3. Candidate names are sorted by short name for deterministic registration order.
4. The loader validates the required layout, imports `<package>.module`, checks the zero-argument factory, constructs the module, and checks its `module_id`.
5. `PlatformModule` is registered first, followed by discovered feature modules.

There is no manual module list to update. Creating a conforming, non-underscored package is sufficient for backend module and platform-task discovery on the next process start.

Discovery caches its factories. Running processes do not hot-reload a newly added package; restart the backend and affected workers. Worker task bootstrap independently scans non-underscored packages and imports `workflow/task.py` when present.

### Failure isolation

A module import, layout, factory, or registry validation failure is logged as a warning and that module is disabled. Other modules continue loading. This is reduced-functionality startup, not proof that the disabled module passed validation.

The factory built by `build_module_factory()` returns one constructed instance. Factory side effects therefore occur during loader validation, not on every registry lookup. `create_module()` SHOULD be side-effect-light; register resources in the documented lifecycle methods instead.

## Entry point and identity

`module.py` MUST expose:

```python
def create_module() -> ModuleProtocol:
    return MyModule()
```

The returned object MUST satisfy the runtime-checkable `ModuleProtocol`. Its `module_id` MUST equal the package directory name and match `^[a-z][a-z0-9_]*$`.

Use stable action identifiers built with `action_id_for(module_id, action_name)`. Do not derive public identity from display labels or rename IDs as part of internal refactoring.

## Lifecycle

```mermaid
sequenceDiagram
    participant Loader as Module loader
    participant Module as ModuleProtocol
    participant Registry as Tool/config/schema registries
    participant Runtime as ModuleRuntime
    Loader->>Module: create_module()
    Loader->>Module: validate profiles and required tools
    Loader->>Module: register_tools(...)
    Module->>Registry: register tools, config, and SQLModel classes
    Loader->>Module: build_runtime(ModuleContext)
    Module->>Runtime: construct with scoped dependencies
    Note over Loader,Runtime: handle(request) executes later requests
```

### Required implementation surface

| Member | Contract |
|---|---|
| `capability_profiles()` | Return at least one complete `ModuleCapabilityProfile`; see [action contracts](02-capabilities-tools-and-contracts.md). |
| `register_tools(...)` | Async startup hook. Register every module-owned tool and optional config/schema declarations. |
| `build_runtime(context)` | Return a `ModuleRuntime` with `module_id` and async `handle(request)`. |
| `module_id` | Stable identifier matching the package name. |

`required_tools()` has a protocol default of `["module_status"]`, but the registry rejects an empty result. Override it with module tool keys when the module registers tools. The runtime tool scope is the union of platform tool keys and this declaration; it is not the entire global registry.

`filter_report_rows()` and `report_filter_keys()` have safe defaults for modules without filterable reports. Other optional hooks are described in the workflow, HTTP, and persistence documents.

### Runtime construction and request handling

`ModuleContext` supplies application settings, a scoped `ToolAccess`, the runtime LLM client, an optional `ConfigRegistry`, and resolved configuration. Inject only dependencies the runtime actually uses.

`ModuleRequest` carries the request session, `run_id`, `action_id`, `RunState`, `ModuleExecutionContext`, payload, and options. `ModuleExecutionContext` can carry the memory store, report artifact store, progress callback, event emitter, module-bound task queue, and an optional personally scoped ICUHUB gateway.

`ModuleRuntime.handle()` MUST:

- dispatch using the declared action ID rather than hidden input switches;
- validate payload and options with the profile's models;
- use the supplied execution context and unit-of-work boundaries;
- return a truthful `PlatformResponse` or raise a classified error;
- avoid opening competing sessions or committing a caller-owned request transaction unless the specific contract explicitly transfers ownership.

A runtime is assembled with the platform runtime, not separately for every stage handler. Do not store mutable request data on shared runtime instance fields.

## Platform and module ownership

### Platform owns

- discovery, registry, routing, runtime assembly, and scoped tool access;
- shared contracts, authentication/team context, configuration infrastructure, and storage infrastructure;
- workflow engine, task queue, worker bootstrap, events, audit, artifacts, and shared services;
- MCP transport/middleware, shared reasoning-agent primitives, and generic operation discovery;
- the shell, window model, API client, and generic operation UI.

### A module owns

- capability/action declarations and domain payload/result contracts;
- domain tools, provider clients, services, policies, scoring, and report projections;
- workflow definitions and handlers, task declarations, and module-specific worker tracks;
- reasoning personas, strategy/domain declarations, tool allowlists, and domain finalization;
- SQLModel records, migrations, seed data, and module-owned HTTP routes;
- shell page content and typed API hooks added inside the shell.

## Import boundaries

Modules MAY import public platform, storage, API-schema, and configuration surfaces needed for their implementation. Modules MUST NOT import from another feature module, including a provider base class or helper that happens to look reusable. Promote genuinely shared behavior to a platform-owned contract/service instead of creating cross-module coupling.

Platform and storage MUST NOT import module internals. The discovery and worker package scans are the deliberate exceptions: they import package entry points without depending on domain internals. Shared platform surfaces MUST consume module behavior through protocol hooks, injected callables, registry declarations, or platform contracts.

## Public Python surface

- Every package `__init__.py` and public Python module MUST declare `__all__`.
- `__all__` MUST contain public names only, never underscore-prefixed names.
- Private modules such as `_helpers.py` omit `__all__`.
- Public functions, methods, and classes SHOULD use clear Google-style docstrings for behavior, arguments, results, and caller-relevant exceptions.
- Catch specific exceptions. Do not hide failures with blanket `except Exception` blocks or return fabricated success after an error.

## Related contracts

Next: [Capabilities, tools, and contracts](02-capabilities-tools-and-contracts.md).
