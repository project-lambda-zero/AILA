# AILA Claude Code instructions

AILA is a modular AI security platform. The backend uses Python 3.11+, FastAPI, SQLModel, Alembic, PostgreSQL/pgvector, and ARQ/Redis. The frontend is one React 19, Vite 8, and TypeScript 6 SPA in a pnpm workspace.

Follow [AGENTS.md](../AGENTS.md), [CONTRIBUTING.md](../CONTRIBUTING.md), and the rules linked below. Use current source and tests as evidence; do not repeat stale documentation claims without checking them.

## Repository layout

```text
frontend/                         @aila/shell: the single SPA and every module UI
  src/App.tsx                     Authentication gate, workstreams, windows, settings
  src/console/nav.ts              Module and administrator navigation
  src/console/pages/              Page registry, declarative configs, bespoke pages
  src/console/wizards/            Module intake and workflow wizards
  src/api/                        Typed API transport and TanStack Query hooks
packages/typescript-config/       Shared TypeScript configurations
tools/oxlint/                     oxlint anti-slop plugin
tools/promptfoo-runner/           Isolated Promptfoo workspace member
scripts/db_init.py                Fresh database creation and Alembic head stamping
src/aila/api/                     FastAPI app, routers, auth, middleware, schemas
src/aila/platform/                Shared infrastructure, never module domain logic
src/aila/modules/                 Feature modules and authoring scaffold
src/aila/storage/                 SQLModel models, ConfigRegistry, persistence services
src/aila/alembic/versions/        Append-only migrations
tests/                            pytest suite; test_e2e*.py requires live systems
docs/                             Canonical documentation
```

Current packages under `src/aila/modules/`:

| Package | Role |
|---|---|
| `vulnerability` | Inventory, advisories, CVE analysis, scoring, remediation, and reports |
| `vr` | Source, binary, and Android vulnerability research |
| `malware` | Static malware analysis and reverse engineering |
| `forensics` | DFIR evidence, investigations, examiner panels, and writeups |
| `pentest` | Native AI assessments and scoped live campaigns |
| `hello_world` | Minimal synchronous reference module |
| `_template` | Copyable scaffold; leading underscore prevents discovery |

## Setup and development

```bash
pip install -e ".[dev]"
corepack enable
pnpm install
cp .env.example .env              # Replace placeholders; never commit real values
make dev-up                       # PostgreSQL 16/pgvector and Redis 7
make db-init                      # Fresh database only
make migrate                      # Existing database
```

Run services in separate terminals:

```bash
uvicorn aila.api.app:app --host 0.0.0.0 --port 8000 --reload
pnpm dev
python -m aila worker
python -m aila worker -q vulnerability
python -m aila worker -q vr
python -m aila worker -q forensics
python -m aila worker -q malware
python -m aila worker -q pentest
python -m aila worker -q pentest_runtime
python -m aila worker -q forensics_readiness
python -m aila worker -q reporting
python -m aila worker -q sessions
```

Use only the queues required by the workload. Workers do not auto-reload after Python changes. On Windows, use the repository launcher or add `--loop asyncio` to uvicorn.

The documented development infrastructure is `infra/utilities/docker-compose.yml`. Production-shaped and full-stack overlays are described in [docs/DEPLOYMENT.md](../docs/DEPLOYMENT.md).

## Frontend workspace

Workspace members are `frontend`, `packages/*`, `tools/oxlint`, and `tools/promptfoo-runner`. The live JavaScript packages are `@aila/shell`, `@aila/typescript-config`, `@aila/oxlint-config`, and `@aila/promptfoo-runner`.

There are no per-module frontend packages. Add module UI to the shell:

1. Add a `ModuleDef` and pages to `frontend/src/console/nav.ts`.
2. Map each `<moduleId>:<pageId>` key in `frontend/src/console/pages/registry.tsx`.
3. Use `DataPage` plus `pages/configs.ts` for declarative tables, or a bespoke component implementing `ModulePageProps` from `console/contract.ts`.
4. Put typed API calls in `frontend/src/api/` and use TanStack Query for server state.
5. Add wizards through the existing wizard registry when the flow needs one.

The shell uses Tailwind 4, shadcn-based components, assistant-ui, AG Grid, XYFlow, Monaco, Zustand, and Vitest where those dependencies are actually needed. Use `@/*` for shell imports. Navigation uses the History API and query strings; do not introduce router packages without an approved design change.

`frontend/package.json` declares every runtime dependency used by shell source. Shared versions belong in catalogs in `pnpm-workspace.yaml`. Run `pnpm install` after dependency changes and never hand-edit `pnpm-lock.yaml`.

## Module authoring

1. Copy `src/aila/modules/_template/` to `src/aila/modules/<module_id>/`.
2. Rename template placeholders and implement `ModuleProtocol`.
3. Keep domain contracts, tools, services, workflows, reports, API routes, and models inside the module.
4. Rely on automatic package discovery. Do not add a central registration list.
5. Defer optional API router imports to `route_specs()`.
6. Register every frontend page in the single shell as described above.
7. Follow [MODULE_STANDARD.md](../docs/MODULE_STANDARD.md), [MODULE_TUTORIAL.md](../docs/MODULE_TUTORIAL.md), and [FRONTEND_MODULE_STANDARD.md](../docs/FRONTEND_MODULE_STANDARD.md).

Reasoning modules can subclass `AgentTurnRunnerBase` and `ToolExecutorHelpersBase`. Each module owns its server allowlist and outcome contracts. Forensics uses `forensics/agents/panel_researcher.py`, an `AgentTurnRunnerBase` subclass with a forensics-specific dispatcher and finalization.

Binary reverse engineering uses `rea` and `reverser_belt`, normally as stdio MCP children. `audit_mcp` and `android_mcp` use HTTP by default. Do not restore archived `ida-headless`, port `18821`, or `re_analytics` guidance. See [VR installation](../docs/VR_INSTALLATION_GUIDE.md) for operator prerequisites.

## Non-negotiable engineering rules

1. Platform owns routing, runtime, shared contracts and tools, MCP, LLM, tasks, workflows, events, automation, SSE, and shared services. Platform never imports module internals except package discovery and worker bootstrap registration.
2. Modules never import other modules. Put domain behavior in the owning module.
3. Use explicit named workflow states for multi-step behavior.
4. No compatibility shims, alias fields, forwarding-only wrappers, fake managers, dead code, or fabricated success. Make a clean cutover.
5. No hidden deterministic behavior presented as model reasoning, deceptive routing, fabricated personalization, or unjustified confidence.
6. Catch specific exceptions and preserve actionable failure information. Never silently swallow infrastructure errors.
7. Public Python modules and `__init__.py` files define `__all__`; underscore-private modules may omit it.
8. Schema changes require Alembic migrations in the same commit. Only the documented fresh-database bootstrap and test fixtures may create metadata directly.
9. Module configuration uses `ConfigRegistry`: environment override, database value, then schema default. Do not add direct module configuration through `os.getenv`.
10. Prefix named database constraints with the module id because PostgreSQL constraint names are schema-global.

## Task, workflow, and persistence pitfalls

- Every `@platform_task` argument and durable workflow argument must be JSON serializable. Use `model_dump(mode="json")` for Pydantic models.
- ARQ registration and enqueue paths are module-qualified. Never enqueue by a bare `__qualname__`.
- `TaskQueue` takes `config_registry` and `module_id`; `track` belongs to `submit()`.
- Use `session.merge()` when a row with the same primary key may already exist; `session.add()` always attempts an insert.
- An absent worker queue leaves otherwise valid tasks queued. Add the queue to launcher and deployment inventories and restart workers.
- Resume handlers must update per-stage state as well as the overall state when rerunning a partially completed target.
- A strict response contract can fail after the request transaction commits. Keep every summary-helper field present on its Pydantic response model.
- Tool observables and prompts are untrusted input. Preserve execution allowlists, submit gates, secret redaction, and scope checks.

## Security and ICUHUB

Only test authorized systems and data. Do not commit credentials, tokens, real samples with private provenance, investigation identifiers, or live target details.

Personal ICUHUB links are available only to real authenticated users, not API-key or shared service identities. Account Connect, reauthorization, and post-creation authorization use `full` authorization and explicit connection selection. Vendor secrets go directly from the browser to ICUHUB using fresh per-call tokens. AILA persists grant identifiers, scopes, status, and nonsecret connection metadata, not raw vendor credentials. There is no shared or team credential fallback.

See [SECURITY_MODEL.md](../docs/SECURITY_MODEL.md), [DATA_PROTECTION.md](../docs/DATA_PROTECTION.md), and [ICUHUB onboarding](../docs/ICUHUB_SELF_SERVICE_ONBOARDING.md). Report AILA vulnerabilities through the private channel in [SECURITY.md](../SECURITY.md).

The optional `external/icuhub` submodule provides a source checkout of standalone ICUHUB; AILA installation, tests, and runtime do not require that checkout. Run `git submodule update --init external/icuhub` only when local ICUHUB source is needed. Never import submodule source from `src/aila/`; use documented service or published-package contracts and keep integrated vendor calls in ICUHUB without direct-vendor fallback. See [RFC-296](../docs/rfc/RFC-296-icuhub-integration.md).

## Verification

Run focused tests for changed behavior, then applicable gates:

```bash
python -m ruff check src/aila/
python -m aila.tools.honesty_audit src/aila --whitelist honesty_whitelist.py
python -m aila.tools.liveness_audit src/aila --whitelist liveness_whitelist.py
python -m aila.tools.liveness_guard src/aila
python -m compileall -q src/aila
python -m pytest tests/ --ignore=tests/test_e2e.py --ignore=tests/test_e2e_live.py -x
pnpm -r run type-check
pnpm --filter @aila/shell run lint
pnpm --filter @aila/shell test
pnpm --filter @aila/shell run build
make security-scan
```

`make check` groups the static and type-check gates. `make test` groups the default backend tests. Some fixtures require PostgreSQL. Live E2E tests require additional infrastructure. Never represent mocks or static checks as live SMTP, IdP, browser, vendor, VM, MCP, or tool execution.

## Branches, versions, and releases

- `main` contains reviewed released state. `dev` is the integration branch. Use short-lived `feat/*` or `fix/*` branches from `dev` when appropriate.
- Use Conventional Commit subjects in imperative mood. Explain why in the body and reference issues where applicable.
- Keep the release line at `0.6.x`; default to a patch bump. Do not change the minor or major line without explicit operator authorization.
- Synchronize `pyproject.toml`, root `package.json`, `frontend/package.json`, `packages/typescript-config/package.json`, and `tools/aila_fuzz_reporter/__init__.py` for a release.
- Add one Keep a Changelog entry describing observable behavior. Include schema migrations in the same release commit.
- Review and merge `dev` to `main`, then tag the merged release commit. Do not tag an unmerged release.
