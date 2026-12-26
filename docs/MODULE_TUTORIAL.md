# Module Authoring Tutorial

Build a feature module from the current `_template` scaffold and wire only the surfaces it needs. This tutorial teaches the procedure; the [Module Standard](MODULE_STANDARD.md) owns the normative contracts.

The smallest live reference is [Hello World](../src/aila/modules/hello_world/README.md). The scaffold reference is [Template](../src/aila/modules/_template/README.md).

## Prerequisites

- Python 3.11 or later and the backend development dependencies installed.
- A repository checkout with `src/aila/modules/_template/`.
- PostgreSQL for configuration/persistence and PostgreSQL plus Redis for durable tasks.
- The frontend workspace installed only if the module adds a shell page.

Run commands from the repository root. Replace `my_module` with a lowercase package name matching `^[a-z][a-z0-9_]*$`.

## 1. Copy the scaffold

```bash
cp -r src/aila/modules/_template src/aila/modules/my_module
```

Choose an ID without a leading underscore. The underscore on `_template` deliberately excludes it from discovery.

Rename all scaffold identifiers and imports, including:

- `Template` and `TEMPLATE` in classes, constants, docstrings, and task names;
- `_template` in fully qualified imports such as `aila.modules._template.workflow...`;
- `template` in tool keys, action metadata, config namespace, task `module_id`, queue track, table names, and definition IDs;
- `replace_with_*`, example descriptions, example routing prompts, and sample results.

Use the package directory as `module_id`; the entry point already derives it with `Path(__file__).parent.name`.

Do **not** add the module to `src/aila/platform/modules/builtin.py`. Backend and platform-task discovery scan non-underscored packages automatically.

## 2. Decide which scaffold paths to keep

The scaffold contains separate alternatives, not an already connected product:

| Path | Current connection |
|---|---|
| `runtime.py` plus `workflow/__init__.py` | Synchronous `prepare -> execute -> response_emit` action wired to `TemplateRuntime` |
| `workflow/definitions.py`, `workflow/states/`, `workflow/task.py` | Durable investigation scaffold, not called by the simple runtime |
| `api_router.py` | Investigation lifecycle router scaffold, not mounted because `route_specs()` returns `[]` |
| `agents/`, investigation services, `db_models/` | Reasoning/persistence scaffolds requiring domain implementation and wiring |

For a small synchronous module, keep the simple runtime/workflow and remove unused durable/reasoning surfaces. For a durable investigation, explicitly wire the router, task submission, models, reasoning declarations, worker track, and response flow. Do not ship both as if they were one live pipeline.

## 3. Define the public action and input models

Edit `contracts/` so the payload and options describe everything the runtime accepts. Keep `extra="forbid"` for external inputs:

```python
from pydantic import BaseModel, ConfigDict, Field


class MyModulePayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    target_names: list[str] = Field(default_factory=list)


class MyModuleOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")
    force_refresh: bool = False
```

Export the models from `contracts/__init__.py`. Update the imports in `module.py` and `runtime.py`.

Edit `capabilities.py` with a factual routing description and examples. Then declare the exact models and policy in `module.py`:

```python
ModuleCapabilityProfile(
    module_id=self.module_id,
    action_id=self.action_id,
    description=MODULE_DESCRIPTION,
    tools=list(MODULE_TOOLS),
    examples=list(MODULE_EXAMPLES),
    payload_model=MyModulePayload,
    options_model=MyModuleOptions,
    risk="read",
    delivery="json",
    required_role="reader",
    include_in_chat=True,
)
```

Use `external`, `sensitive`, or `destructive` when those risks are real. Use `task` only when the action returns durable task identity. Give each independently executable behavior its own action profile.

A chat-included action must really execute. If the runtime is intentionally validation-only, set `include_in_chat=False` and provide a reason naming the canonical executable HTTP operation.

See [Capabilities, tools, and contracts](module-standard/02-capabilities-tools-and-contracts.md).

## 4. Implement and register tools

Edit `tool_keys.py`:

```python
MY_MODULE_QUERY_TOOL = "my_module.query"

__all__ = ["MY_MODULE_QUERY_TOOL"]
```

Implement one `Tool` subclass per provider or operation concern in `tools/`. The scaffold's single-action pattern is valid: validate `action`, reject unsupported values, and delegate to the implementation.

```python
from aila.platform.tools import Tool


class MyModuleQueryTool(Tool):
    name = "my_module_query"
    description = "Return the module's example query result."
    inputs = {
        "action": {"type": "string", "description": "Must be 'query'."},
        "query": {"type": "string", "nullable": True},
    }
    output_type = "object"
    skip_forward_signature_validation = True

    def forward(self, action: str | None = None, **kwargs) -> dict:
        effective = str(action or "query").strip().lower()
        if effective != "query":
            raise ValueError(f"Unsupported action: {action!r}")
        return {"result": kwargs.get("query")}
```

Replace the sample result with real domain behavior. Validate inputs, bound external calls, and return a documented JSON-compatible shape. Do not initialize the database in the tool constructor.

In `module.py`:

1. return the tool keys from `required_tools()`;
2. register each implementation in async `register_tools()`;
3. use the same keys in `MODULE_TOOLS` and any route spec.

Leave `operator_invocable=False` unless the tool meets the strict read-only direct-invocation criteria in the standard.

## 5. Implement the synchronous runtime and workflow

`TemplateRuntime.handle()` already validates `request.payload` and `request.options` with the contract models, then invokes the workflow. Update its imports and constructor arguments for the renamed models.

For a simple action, edit `workflow/__init__.py`:

1. Rename the stage enum and context.
2. Keep `STAGE_ORDER` and `HANDLER_REGISTRY` complete.
3. Replace placeholder prepare/execute work with real service calls.
4. Return a truthful `PlatformResponse` at `response_emit`.
5. Update every handler's `parallel_safe` and `writes_fields` declarations.

The reference response shape is:

```text
prepare: record validated request input
execute: perform domain work and set message/module_payload
response_emit: return PlatformResponse
```

This pattern is synchronous. It does not provide a PostgreSQL cursor, ARQ retries, pause/resume, or a worker. Use durable execution when those properties are required.

## 6. Add HTTP routes when needed

Create or adapt `api_router.py`. Define explicit request and response models, use platform auth/team dependencies, and keep paths relative to the mount prefix.

```python
from fastapi import APIRouter, Depends
from pydantic import BaseModel
from aila.platform.contracts.auth import AuthContext, require_auth


class MyModuleStatusResponse(BaseModel):
    module: str
    status: str


def create_my_module_router() -> APIRouter:
    router = APIRouter(tags=["my_module"])

    @router.get("/status", response_model=MyModuleStatusResponse)
    async def status(
        _auth: AuthContext = Depends(require_auth),
    ) -> MyModuleStatusResponse:
        return MyModuleStatusResponse(module="my_module", status="ok")

    return router
```

Mount the router with a deferred import in `module.py`:

```python
def route_specs(self) -> list[ModuleRouteSpec]:
    from .api_router import create_my_module_router

    return [
        ModuleRouteSpec(
            prefix="/my_module",
            router_factory=create_my_module_router,
            tool_keys=(MY_MODULE_QUERY_TOOL,),
            config_namespace="my_module",
        )
    ]
```

Do not import the router at `module.py` top level. Read endpoints must not launch hidden analysis. Queued mutations should return `202 Accepted` and real task identity.

See [HTTP, configuration, and persistence](module-standard/04-http-configuration-and-persistence.md).

## 7. Add configuration and persistence only when required

### Configuration

Adapt `config_schema.py` as a `ModuleConfigBase` subclass. Remove example fields and declare real defaults and constraints. In `register_tools()`:

```python
if registry is not None:
    await registry.register(self.module_id, MyModuleConfigSchema)
```

Read values through `ConfigRegistry` or `ModuleConfigReader`, not ad hoc `os.getenv()`. Resolution is environment, then database/cache, then schema default.

### SQLModel and migrations

For domain tables:

1. Define module-prefixed SQLModel tables in `db_models.py` or `db_models/`.
2. Prefix named constraints with the module ID.
3. Push every table class through `schema_registry.push(...)` in `register_tools()`.
4. Add the model package to the metadata import surfaces in `src/aila/alembic/env.py` and `scripts/db_init.py`.
5. Add a hand-reviewed Alembic migration under `src/aila/alembic/versions/`.
6. Test tenant scope, constraints, migration behavior, and response models.

Do not call `metadata.create_all()` from module code. The metadata imports support migration/bootstrap only; they are not feature-module registration.

Adapt `seed_data()` only for real deterministic defaults. Keep it idempotent with `SeedVersionRecord`, use the supplied async session, and await the commit.

## 8. Wire durable work and reasoning when required

For durable execution:

1. Define a versioned `WorkflowDefinition` with explicit states and success/failure edges.
2. Return JSON-serializable `StateResult.output` from every async handler.
3. Use a fresh services bundle and make side effects idempotent.
4. Declare a `@platform_task` with matching `track` and `module_id`.
5. Submit only JSON-serializable kwargs, serializing Pydantic models first.
6. Add every owned queue to the module's `worker_tracks` tuple.
7. Start a worker with `python -m aila worker -q my_module`.
8. Test retry, timeout, crash recovery, cancellation, and terminal task/run agreement.

For two-level dispatch, use `is_dispatcher=True` and `dispatches_to`; let `@platform_task` perform the handoff rather than manually recreating it.

For a reasoning module, implement the domain researcher/executor, finite MCP allowlist, persistence, synthesis/verification/outcome flow, and module-owned `reasoning_strategies()` and `reasoning_domain_profiles()`. Deterministic modules should declare `module_kind() == "pipeline"` rather than pretending to run an agent.

See [Workflows, tasks, and reasoning](module-standard/03-workflows-tasks-and-reasoning.md).

## 9. Add a shell page when the module has a UI

The frontend is one SPA. Do not create `src/aila/modules/my_module/frontend/` or a new pnpm package.

1. Add API response types and query/mutation hooks under `frontend/src/api/`.
2. Add a `ModuleDef` to `MODULES` in `frontend/src/console/nav.ts`.
3. Register `<moduleId>:<pageId>` in `PAGE_CONFIGS` for a `DataPage`, or lazy-load a bespoke component and add it to `BESPOKE` in `registry.tsx`.
4. Render bespoke content through `ConsoleWindow` with `ModulePageProps`.
5. Add any dependency to `frontend/package.json` through a pnpm catalog.
6. Verify loading, empty, error, unauthorized, and success states against real backend responses.

A backend-only module needs no nav entry. See the [Frontend Module Standard](FRONTEND_MODULE_STANDARD.md).

## 10. Verify the implementation

Start with focused checks:

```bash
python -m compileall -q src/aila/modules/my_module
python -m ruff check src/aila/modules/my_module
python -m aila.tools.honesty_audit src/aila/modules/my_module --whitelist honesty_whitelist.py
python -m aila.tools.liveness_audit src/aila/modules/my_module --whitelist liveness_whitelist.py
python -m pytest tests/test_my_module_contract.py -q
```

Add tests for discovery, profile/runtime schema agreement, actual action execution, tool behavior, HTTP auth/team scope, and operation coverage. Add workflow/task/migration tests for those surfaces. For UI changes:

```bash
pnpm --filter @aila/shell run type-check
pnpm --filter @aila/shell run lint
pnpm --filter @aila/shell run build
```

Then start the backend and confirm there are no module-disabled warnings. Check mounted routes in OpenAPI. For background work, run the declared worker against development PostgreSQL/Redis and follow a real task to its terminal state.

Before release, run all repository-required quality gates and the relevant suite. The complete checklist is in [Shell, security, and verification](module-standard/05-shell-security-and-verification.md).

## Reference map

- [Module Standard](MODULE_STANDARD.md): normative requirements
- [Template README](../src/aila/modules/_template/README.md): scaffold contents and limitations
- [Hello World README](../src/aila/modules/hello_world/README.md): current synchronous reference behavior
- [Workflow Guide](WORKFLOW_GUIDE.md): durable engine details and production examples
- [Database Migrations](DATABASE_MIGRATIONS.md): schema-change procedure
- [Task Queue Operations](TASK_QUEUE_OPS.md): deployment and task lifecycle
