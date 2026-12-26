# Module Standard

This standard defines the contract for feature modules under `src/aila/modules/`. It covers backend discovery and execution, tools and contracts, durable work, reasoning, HTTP, persistence, configuration, shell integration, security, and verification.

The normative sources are the current `ModuleProtocol`, module loader and registry, workflow engine, task system, reference modules, and contract tests. Where this standard and an older example disagree, current source and tests take precedence.

## Normative language

**MUST**, **MUST NOT**, **SHOULD**, and **MAY** are requirement levels. A module MAY omit an optional surface, but it MUST NOT leave placeholder behavior on a surface it exposes as production-ready.

## Specification map

| Document | Contract owned there |
|---|---|
| [Package, discovery, and protocol](module-standard/01-package-and-protocol.md) | Required layout, automatic package discovery, lifecycle, contexts, ownership boundaries |
| [Capabilities, tools, and contracts](module-standard/02-capabilities-tools-and-contracts.md) | Action metadata, chat discovery, tool registration, typed models, exports, report filtering |
| [Workflows, tasks, and reasoning](module-standard/03-workflows-tasks-and-reasoning.md) | Synchronous and durable workflows, retries, task tracks, worker declarations, reasoning extensions |
| [HTTP, configuration, and persistence](module-standard/04-http-configuration-and-persistence.md) | Deferred routers, public API shapes, typed configuration, SQLModel, migrations, seed data, aggregation hooks |
| [Shell, security, and verification](module-standard/05-shell-security-and-verification.md) | Single-SPA registration, authorization, secret handling, safe side effects, tests and release checks |

## Cross-cutting invariants

1. A feature module is a package named `src/aila/modules/<module_id>/`. The directory name and `module.module_id` MUST match and use `^[a-z][a-z0-9_]*$`.
2. Discovery is automatic. There is **no central feature-module registration list**. Do not edit `platform/modules/builtin.py` to add a module.
3. Packages with a leading underscore are not discovered. `_template` is a scaffold, not a live module.
4. `module.py` MUST export a zero-argument `create_module()` that returns a `ModuleProtocol` instance.
5. Platform code owns shared infrastructure and extension points. Modules own domain behavior. Modules MUST NOT import one another, and platform/storage code MUST NOT import module internals.
6. Public inputs and outputs MUST be typed at the boundary. Runtime validation and generated schemas MUST use the same models.
7. Long-running or restartable work MUST use durable workflows and platform tasks. Task payloads and workflow outputs MUST be JSON-serializable.
8. HTTP routers MUST be imported lazily inside `route_specs()`. Schema changes MUST ship an Alembic migration.
9. Browser UI is registered inside the single `@aila/shell` SPA. Modules MUST NOT add frontend workspace packages.
10. Authentication, minimum role, team scope, risk, delivery, and side effects MUST describe real behavior. Placeholder results, fabricated progress, hidden fallback execution, and undeclared secret inputs are contract violations.

## Choose an execution shape

| Need | Shape |
|---|---|
| Immediate, small, side-effect-free computation | Synchronous `ModuleRuntime.handle()` plus a simple staged workflow |
| Multi-stage work that must survive process restarts | `WorkflowDefinition` executed by a `@platform_task` worker |
| Hypothesis-driven investigation with tool-using agents | Durable workflow plus the platform reasoning-agent base and module-owned domain wiring |
| Browser-only interaction | Canonical HTTP API plus a page in `@aila/shell`; no separate frontend service |

The shapes can be composed, but their entry points and persistence boundaries MUST remain explicit. Do not describe scaffold code as live until it is wired end to end.

## References

- [Module Authoring Tutorial](MODULE_TUTORIAL.md)
- [Frontend Module Standard](FRONTEND_MODULE_STANDARD.md)
- [Workflow Stages Guide](WORKFLOW_GUIDE.md)
- [Database Migrations](DATABASE_MIGRATIONS.md)
- [Task Queue Operations](TASK_QUEUE_OPS.md)
- [Template scaffold](../src/aila/modules/_template/README.md)
- [Hello World reference](../src/aila/modules/hello_world/README.md)
