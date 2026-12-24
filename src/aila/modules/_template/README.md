# Module Template

## Purpose and scope

`_template` is the copy-me scaffold for new AILA feature modules. It contains a simple synchronous action plus separate durable investigation, reasoning, HTTP, configuration, and persistence scaffolds.

It is **not a live module**. Automatic discovery skips package names beginning with `_`, so `_template` is not registered, its routes are not mounted, and its tasks are not imported by the worker's feature-package scan.

Use [Hello World](../hello_world/README.md) for the smallest working synchronous reference. Use the [Module Tutorial](../../../../docs/MODULE_TUTORIAL.md) for the authoring procedure and the [Module Standard](../../../../docs/MODULE_STANDARD.md) for normative contracts.

## Current contents

| Path | What the scaffold provides | Live by default |
|---|---|---|
| `module.py` | `ModuleProtocol`, one sample capability, tool/config registration, report and seed hooks | No; package is excluded |
| `runtime.py` | Payload/options validation and delegation to `TemplateWorkflow` | Simple path only after copying |
| `workflow/__init__.py` | Synchronous `prepare -> execute -> response_emit` workflow | Called by `TemplateRuntime` |
| `tools/__init__.py` | `TemplateSampleTool` with placeholder `sample_query` behavior | Placeholder must be replaced |
| `contracts/` | Strict sample payload/options plus investigation/outcome contracts | Placeholder/domain adaptation required |
| `config_schema.py` | Strict module config fields and investigation caps | Example schema must be adapted |
| `api_router.py` | Investigation lifecycle route factory | Not mounted; `route_specs()` returns `[]` |
| `workflow/definitions.py` | Durable `investigation_setup -> investigation_loop -> investigation_emit` definition | Separate from the simple runtime |
| `workflow/task.py` | `run_template_investigate` and `run_template_outcome_dispatch` on nominal `template` track | Not live for `_template` |
| `agents/` | Researcher, executor, synthesis, verification, routing, and outcome-dispatch scaffolds | Require domain wiring |
| `services/` | Investigation, MCP, readiness, branch, pattern, and recovery scaffolds | Require domain wiring |
| `db_models/` | Workspace/project/target/investigation/branch/message/outcome/review/pattern/MCP-call records | Not registered by the sample `register_tools()` |
| `reporting/` | Domain reporting location | Replace empty/sample behavior as needed |

The simple and durable paths are alternatives to compose deliberately. Copying the directory does not connect the simple runtime to `TEMPLATE_INVESTIGATE_V1`, mount the investigation router, register every model, or start a worker.

## Prerequisites

- Python 3.11 or later and backend development dependencies.
- A new module ID matching `^[a-z][a-z0-9_]*$` and not beginning with `_`.
- PostgreSQL when using typed configuration or persistence.
- PostgreSQL and Redis plus a running worker when using durable tasks.
- The frontend workspace only when adding a page to `@aila/shell`.

## Quickstart

1. Copy the package:

   ```bash
   cp -r src/aila/modules/_template src/aila/modules/my_module
   ```

2. Replace all `Template`, `TEMPLATE`, `_template`, and `template` identifiers as appropriate. This includes fully qualified imports, tool keys, action/definition IDs, config namespace, task `module_id` and track, table names, and placeholder filter keys.
3. Replace `MODULE_DESCRIPTION`, `MODULE_TOOLS`, and `MODULE_EXAMPLES` with real routing metadata.
4. Replace `TemplatePayload` and `TemplateOptions`, and point `payload_model`/`options_model` to the exact models used by the runtime.
5. Set real action `risk`, `delivery`, `required_role`, and chat inclusion. Do not expose placeholder execution as a production action.
6. Implement the tool, service, and workflow behavior. Remove the unused execution alternative and unrelated scaffold code rather than shipping dead surfaces.
7. Restart the backend. Automatic package discovery finds `my_module`; **do not edit `platform/modules/builtin.py` and do not add a central registration entry**.
8. Add optional surfaces explicitly:
   - mount `api_router.py` through a deferred import in `route_specs()`;
   - register SQLModel classes with `schema_registry.push()`, add metadata imports, and write an Alembic migration;
   - bind durable definitions to `@platform_task`, declare `worker_tracks`, and run the matching queue;
   - add shell navigation, page registration, and API hooks in `frontend/` if the module has a UI.

## Key contracts

### Identity and discovery

The package directory name is the module ID. `create_module()` must remain zero-argument and return the renamed `ModuleProtocol` implementation. Non-underscored packages are discovered automatically; malformed packages are logged and disabled without disabling other modules.

### Tools and configuration

Module tool keys use `<module_id>.<tool_name>`. `register_tools()` registers tool implementations and awaits typed config schema registration. Read operator-tunable values through `ConfigRegistry` or `ModuleConfigReader`.

The sample tool returns a placeholder string and is not direct-operator enabled. Replace its name, description, input schema, action validation, and result together.

### Synchronous workflow

`TemplateRuntime` validates the sample payload/options and invokes `TemplateWorkflow`. Its handlers carry `parallel_safe` and `writes_fields` declarations. This path is in-process and has no durable cursor, ARQ retry, pause/resume, or queue.

### Durable investigation

`TEMPLATE_INVESTIGATE_V1` defines:

```text
investigation_setup -> investigation_loop -> investigation_emit -> __succeeded__
```

`workflow/task.py` binds that definition to `run_template_investigate` and declares a separate outcome-dispatch task. Both use the nominal `template` track. After copying, rename the track and module ID consistently, add the queue to `worker_tracks`, and start a worker. There is no live template queue for `_template` itself.

All task kwargs and `StateResult.output` values must be JSON-serializable. The investigation and agent files are scaffolds, not evidence of a working domain investigation.

### HTTP and persistence

Although `api_router.py` exists, `TemplateModule.route_specs()` returns `[]`. Keep it that way until the routes and their contracts are implemented, then return a `ModuleRouteSpec` with the factory imported inside the method.

The sample `register_tools()` currently discards `schema_registry`; it registers only the sample tool and config schema. A copied module with tables must push its models explicitly and include migrations. Do not interpret the presence of `db_models/` as a migrated production schema.

### Frontend

There is no template shell page and no module-owned frontend package. Add UI inside `frontend/` using `MODULES`, `PAGE_CONFIGS` or `BESPOKE`, and shared API hooks. See the [Frontend Module Standard](../../../../docs/FRONTEND_MODULE_STANDARD.md).

## Verification

For the copied module, not `_template` itself:

```bash
python -m compileall -q src/aila/modules/my_module
python -m ruff check src/aila/modules/my_module
python -m aila.tools.honesty_audit src/aila/modules/my_module --whitelist honesty_whitelist.py
python -m aila.tools.liveness_audit src/aila/modules/my_module --whitelist liveness_whitelist.py
python -m pytest tests/test_my_module_contract.py -q
```

Verify real discovery, action execution, route OpenAPI/auth behavior, and operation coverage. For durable work, run the declared worker and exercise retry/recovery. For UI, run the shell type-check, lint, and build. Use the [verification contract](../../../../docs/module-standard/05-shell-security-and-verification.md) for the complete matrix.

## Deeper documentation

- [Module Authoring Tutorial](../../../../docs/MODULE_TUTORIAL.md)
- [Package and protocol](../../../../docs/module-standard/01-package-and-protocol.md)
- [Workflows, tasks, and reasoning](../../../../docs/module-standard/03-workflows-tasks-and-reasoning.md)
- [HTTP, configuration, and persistence](../../../../docs/module-standard/04-http-configuration-and-persistence.md)
- [Hello World reference](../hello_world/README.md)
