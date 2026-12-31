# AILA repository guide

AILA is a Python 3.11+ FastAPI backend with SQLModel, Alembic, PostgreSQL/pgvector, and ARQ/Redis workers. Its frontend is one React 19, Vite 8, and TypeScript 6 SPA in a pnpm workspace.

Use [README.md](README.md) for setup and [CONTRIBUTING.md](CONTRIBUTING.md) for contributor workflow. Normative extension contracts are in [docs/MODULE_STANDARD.md](docs/MODULE_STANDARD.md) and [docs/FRONTEND_MODULE_STANDARD.md](docs/FRONTEND_MODULE_STANDARD.md).

## Repository map

- `src/aila/api/`: FastAPI application, routers, authentication, middleware, and schemas.
- `src/aila/platform/`: shared runtime, routing, contracts, tools, MCP, LLM, agents, tasks, workflows, events, automation, SSE, and services.
- `src/aila/modules/`: domain modules. Production packages are `vulnerability`, `vr`, `malware`, `forensics`, and `pentest`; `hello_world` is the synchronous reference; `_template` is the non-discovered scaffold.
- `src/aila/storage/` and `src/aila/alembic/versions/`: persistence, configuration, models, and migrations.
- `frontend/`: `@aila/shell`, the only frontend application and the home of every module UI.
- `packages/typescript-config/`, `tools/oxlint/`, and `tools/promptfoo-runner/`: shared workspace support packages.
- `tests/`: pytest suite. `tests/test_e2e*.py` requires live infrastructure.
- `docs/`: architecture, operations, security, module, and product documentation.
- `external/icuhub/`: optional source checkout of the standalone ICUHUB integration hub. AILA installs, tests, and runs without the submodule; initialize it only when local ICUHUB source is needed. Never import its source from `src/aila/`; use documented service or published-package contracts and keep integrated vendor calls in ICUHUB without direct-vendor fallback. See [RFC-296](docs/rfc/RFC-296-icuhub-integration.md).

## Ownership and design rules

1. Platform owns infrastructure and never imports module internals. The only exceptions are package discovery and worker bootstrap registration.
2. Modules own domain behavior and never import other modules.
3. Use explicit staged workflows for multi-step behavior. Do not hide state transitions in nested condition chains.
4. Do not add compatibility shims, aliases, fake implementations, forwarding-only wrappers, or dead code. Complete the cutover and remove superseded paths.
5. Do not bypass model reasoning with deceptive routing, hidden parsing, fabricated confidence, or fabricated execution results.
6. Catch specific exception types. Do not silently swallow failures.
7. Public Python modules and `__init__.py` files define `__all__`; private underscore-prefixed modules do not need it.
8. Every schema change requires an Alembic migration in the same change. Do not add runtime DDL or use `metadata.create_all()` outside the documented bootstrap and test fixtures.
9. Module configuration comes from `ConfigRegistry`, using environment, database, then schema-default resolution. Do not introduce direct module-level `os.getenv` configuration.
10. Prefix named PostgreSQL constraints with the module id because constraint names are schema-global.

## Frontend contract

- All module UI is registered inside `@aila/shell`; do not create per-module frontend packages.
- Add navigation in `frontend/src/console/nav.ts` and a matching `<moduleId>:<pageId>` renderer in `frontend/src/console/pages/registry.tsx`. Declarative data pages also use `pages/configs.ts`; bespoke pages implement `ModulePageProps` from `console/contract.ts`.
- Typed API transport belongs in `frontend/src/api/`. Use TanStack Query for asynchronous server state.
- The shell uses Tailwind 4 and shadcn-based components. Follow existing component and styling patterns.
- The supported internal path alias is `@/*` to `frontend/src/*`. Navigation uses the History API and query-string deep links, not React Router.
- Declare every shell bare import in `frontend/package.json`. Use pnpm catalogs for shared versions and regenerate `pnpm-lock.yaml` with `pnpm install`; never hand-edit the lockfile.

## Module and worker contract

Create a module by copying `src/aila/modules/_template/`, renaming its placeholders, and implementing `ModuleProtocol`. Non-underscored packages are auto-discovered; do not add a central registration entry. Defer optional API router imports to `route_specs()`.

Reasoning modules subclass the shared agent and tool-execution bases where appropriate. Binary reverse engineering uses the `rea` and `reverser_belt` MCP servers, normally spawned over stdio. Do not restore archived `ida-headless` or `re_analytics` integrations.

Task and workflow arguments must be JSON serializable. Serialize Pydantic models with `model_dump(mode="json")` before enqueueing or executing durable workflows. ARQ registration uses module-qualified function names; enqueue through the stored qualified path, never a bare `__qualname__`. Construct `TaskQueue(config_registry=..., module_id=...)` and pass `track` to `submit()`.

Run workers for every enabled queue. The launcher inventory is `default`, `vr`, `vulnerability`, `forensics`, `malware`, `pentest`, `pentest_runtime`, `forensics_readiness`, `reporting`, and `sessions`. Workers do not auto-reload after Python changes.

## Setup and verification

```bash
pip install -e ".[dev]"
corepack enable && pnpm install
make dev-up
make db-init                     # Fresh database only
make migrate                     # Existing database

make check                       # Backend static gates and workspace type-check
make test                        # Backend suite, excluding live E2E modules
make security-scan
pnpm --filter @aila/shell run lint
pnpm --filter @aila/shell test
pnpm --filter @aila/shell run build
```

Run focused tests for changed behavior. Do not describe live, browser, SMTP, IdP, vendor, VM, or external-tool behavior as verified when only mocks or static tests ran. Never commit secrets, private target data, generated runtime state, or real investigation identifiers.

## Commits and releases

Use concise Conventional Commit subjects such as `feat(pentest): ...`, `fix(api): ...`, or `docs: ...`. Explain why in the body and reference the relevant issue. Feature work targets `dev`; reviewed releases flow from `dev` to `main`.

Keep releases on `0.6.x` and use a patch bump unless the operator explicitly authorizes a different release line. Update all synchronized version sites and `CHANGELOG.md` together. A schema change is incomplete without its migration.
