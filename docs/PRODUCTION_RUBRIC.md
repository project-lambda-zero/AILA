# Production Rubric

[Documentation index](README.md) | [Golden rules](GOLDEN_RULES.md) | [Test guide](TEST_GUIDE.md)

Use this rubric before merging a feature, production module, or platform change. A green static check is necessary but is not a substitute for behavioral tests, migration review, or operator readiness.

## Scope

The current production feature modules are `vulnerability`, `vr`, `malware`, `forensics`, and `pentest`. `hello_world` is a synchronous reference module. `_template` is a scaffold excluded from discovery by its leading underscore.

Module packages are discovered automatically under `src/aila/modules/`; there is no central hand-maintained module list. All module UI is part of the single `@aila/shell` SPA.

## 1. Static and build gates

| Gate | Command | Required result |
|---|---|---|
| Install | `pip install -e ".[dev]"` and `pnpm install` | Declared backend/frontend toolchains installed without dependency drift |
| Python lint | `python -m ruff check src/aila/` | Zero findings |
| Honesty audit | `python -m aila.tools.honesty_audit src/aila --whitelist honesty_whitelist.py` | Zero unapproved findings |
| Liveness audit | `python -m aila.tools.liveness_audit src/aila --whitelist liveness_whitelist.py` | Zero unapproved findings |
| Liveness authority | `python -m aila.tools.liveness_guard src/aila` | Passes |
| Compile | `python -m compileall -q src/aila` | No syntax errors |
| Workspace typecheck | `pnpm -r run type-check` | Clean |
| Frontend lint | `pnpm --filter @aila/shell run lint` | Clean for the changed frontend |
| Frontend production build | `pnpm --filter @aila/shell run build` | Typecheck, Vite build, and entry-bundle check pass |
| Frozen workspace install | `pnpm install --frozen-lockfile` | Manifest and lockfile agree |
| Security scan | `make security-scan` | pip-audit and Bandit findings addressed or explicitly reviewed |

`make check` is an aggregate for only these targets: `lint`, `honesty`, `liveness`, `liveness-guard`, `compile`, and `typecheck`.

It does **not** run backend tests, frontend tests, frontend lint, the production frontend build, frozen-lockfile verification, or security scanning. Run those separately.

## 2. Behavioral test gates

| Changed surface | Required verification |
|---|---|
| Backend logic/API | `make test` plus focused files that cover the changed behavior |
| Workflow/task/recovery | Focused PostgreSQL-backed workflow tests and broker-backed tests where Redis behavior changed |
| Frontend | `pnpm --filter @aila/shell test` plus focused Vitest files |
| Frontend production behavior | Shell production build; add real live acceptance only when the change requires it and the environment exists |
| Live SSH/LLM/advisory flow | Explicit E2E run in an intentionally provisioned environment, not a mocked unit-test claim |
| Persistent schema | Migration and schema-parity tests relevant to the model change, against PostgreSQL |

Test expectations:

- Tests fail when a plausible consumer-visible regression returns.
- Success and at least one meaningful failure path are covered for each changed public surface.
- Authorization tests include role and team scope, not only a platform administrator.
- Workflow tests cover retry/resume, terminal behavior, and side-effect idempotency where applicable.
- Frontend tests exercise rendered interaction, request/error behavior, and accessibility where relevant.
- No narrowed test, deleted assertion, fake fallback, or changed fixture is used to hide a regression.

The shared test database bootstrap destroys its target schema. Use only a dedicated `aila_test` or other disposable URL. See [Test Guide](TEST_GUIDE.md#required-test-infrastructure).

## 3. CI distinctions

The current main GitHub Actions workflow runs:

- backend: Ruff, compileall, honesty audit, liveness audit, and liveness guard;
- frontend: frozen pnpm install, workspace typecheck, and shell production build;
- frontend oxlint as `continue-on-error`.

It currently runs **neither pytest nor Vitest**. A green CI workflow therefore does not prove either test suite passed. Report local/focused test results separately and do not describe CI as end-to-end certification.

## 4. Architecture and ownership

| Rule | Production bar |
|---|---|
| Automatic discovery | A non-underscored module package satisfies the required layout, exports zero-argument `create_module()`, returns `ModuleProtocol`, and uses the folder name as `module_id`. |
| Discovery failures | No unexpected "module disabled" warning during startup. Discovery can skip a malformed package, so successful API startup alone does not prove the module loaded. |
| Platform boundaries | Platform runtime/services do not import feature-module internals. The sanctioned exceptions are package discovery in `platform/modules/builtin.py` and task bootstrap scanning in `platform/tasks/worker.py`; these load entry points rather than implement domain behavior. |
| Module boundaries | Python modules do not import each other. Shared behavior moves to platform contracts/services or stays duplicated only when the domains are genuinely different. |
| Frontend ownership | No per-module frontend package. Add shell navigation, page registry/config, wizards, and typed API hooks as needed. |
| Configuration | Module-scoped runtime configuration uses `ConfigRegistry` and its schema, with `AILA_<NAMESPACE>_<KEY>` resolution. Do not add ad hoc `os.getenv` reads for registry-owned values. |
| Async database | Async code uses `UnitOfWork` or `async_session_scope`; synchronous `session_scope()` is not called directly on the event loop. |
| Persistence | Every table/column/index/constraint change has an Alembic revision in the same change. Existing bootstrap/runtime `create_all` paths do not replace upgrade migrations. |
| State machines | Multi-step background behavior uses `WorkflowDefinition`/`@platform_task` or the platform phase graph. Simple synchronous flows use explicit named stages. |
| Task registration | Tasks live on an importable `workflow/task.py` path or an explicit platform bootstrap module and use their fully qualified registry key. |
| Task payloads | All task kwargs and workflow state are strict JSON values. Pydantic models are serialized before submission. |
| Recovery | Modules use task controls, lifecycle operations, and platform reconciliation rather than manual cursor/Redis rewrites. |
| Errors | Public failures use the platform's typed error/envelope contract. Expected infra exceptions are specific; unexpected errors are not silently swallowed. |

## 5. Backend surface conformance

- `module.py` defers the optional `api_router` import until `route_specs()` to avoid import cycles.
- Route specs use the platform auth mount contract and tuple-valued tool-key declarations.
- Tool keys are prefixed with `module_id.` and declared in `tool_keys.py`.
- Public modules and `__init__.py` files declare accurate `__all__`; private names are not exported.
- Success responses use the current `DataEnvelope` conventions and errors follow [API Errors](API_ERRORS.md).
- Pydantic response models include every emitted field, especially under `extra="forbid"`; persistence can already have committed when response validation fails.
- Database access stays behind platform session/UoW boundaries rather than direct asyncpg/psycopg engine construction in modules.
- Potentially existing rows use load/update or `session.merge()` semantics appropriate to the model.
- LLM calls use `AilaLLMClient`, an intentional `task_type`, team/run attribution where available, and configured pricing for new models.
- State-changing operations write the required audit events without logging secrets or sensitive payloads.
- Long-running tasks emit truthful progress and store results/artifacts through the task artifact services when those outputs are exposed.

## 6. Frontend surface conformance

### Registration and data

- Add a `ModuleDef` and page entries to `frontend/src/console/nav.ts` for rail navigation.
- Every `<module>:<page>` key resolves through `PAGE_CONFIGS` or `BESPOKE` in `frontend/src/console/pages/registry.tsx`.
- Bespoke pages use `ModulePageProps` and shared shell/window primitives rather than creating a second window system.
- Wizards and widgets resolve to real registry entries.
- Page data access goes through typed helpers/hooks in `frontend/src/api/`; no raw `fetch()` in page components.
- URL state uses the existing History API/query-string model in `pageHistory.ts`; do not add a second router without an explicit architecture change.

### Styling and components

The current frontend uses **Tailwind 4, shadcn, Tailwind-aware CSS custom properties, and bespoke CSS**. `globals.css` imports Tailwind, shadcn, tw-animate, and tw-shimmer; Vite loads `@tailwindcss/vite`.

- Use existing `frontend/src/components/ui/` shadcn primitives and shared console components.
- Use Tailwind utilities and theme tokens coherently with existing component styles; retain bespoke CSS where it expresses product-specific layout.
- Do not introduce a competing component library, CSS framework, or parallel design-token set.
- Do not add one-off hardcoded palette values when existing theme/status tokens express the same meaning.

### Chat

`WorkstreamChat` is built on `@assistant-ui/react`, `@assistant-ui/react-markdown`, and shell-owned assistant-ui elements. Extend the existing runtime, thread, attachment, tool-approval, and session integration. Do not replace it with a custom chat shell or add another chat framework for one module.

### Dependencies and tests

- Every bare import is declared in `frontend/package.json`.
- Catalog-managed dependencies use `catalog:*` entries from `pnpm-workspace.yaml`; no literal shared versions.
- Regenerate `pnpm-lock.yaml` with pnpm, never by hand.
- Add or update real Vitest/Testing Library tests for changed user-visible behavior.

## 7. Queue and operational readiness

The ten full-stack queues are `default`, `vr`, `vulnerability`, `forensics`, `malware`, `pentest`, `pentest_runtime`, `forensics_readiness`, `reporting`, and `sessions`.

For any task change:

- document the queue and start the required listener;
- remember that `make dev-all` starts only four queues and `start-linux.sh` omits `vr` and `malware`;
- restart affected workers after Python changes;
- verify qualified task registration and no import-time bootstrap warnings;
- preserve same-job-id cursor recovery and active-task deduplication;
- exercise cancellation, retry, and dead-letter behavior where the change affects them;
- update [Task Queue Operations](TASK_QUEUE_OPS.md) and deployment notes for operator-visible changes.

Also verify:

- structured logs with useful task/run correlation and no secret values;
- appropriate Prometheus metrics without unbounded label cardinality;
- PostgreSQL and Redis health behavior under the changed path;
- migrations on an existing populated database, not only fresh bootstrap;
- configuration defaults and `.env.example`/environment documentation when knobs change;
- backup/restore or external runtime prerequisites when deployment assets change.

## 8. Documentation and release evidence

- Update the owning guide for every observable behavior change; do not copy stale claims forward.
- Keep source-derived inventories and contracts synchronized, including module pages, queues, tests, and configuration.
- Record the exact commands actually run. Do not claim an unrun test or live certification.
- List migrations, operator actions, worker restarts, external service prerequisites, and remaining limitations in the change description.
- Follow the repository's branch, version-site, changelog, and release process when the change is being released.

## Pre-merge checklist

```text
[ ] make check
[ ] make test, plus focused backend tests
[ ] pnpm --filter @aila/shell test, if frontend changed
[ ] pnpm --filter @aila/shell run lint, if frontend changed
[ ] pnpm --filter @aila/shell run build, if frontend changed
[ ] pnpm install --frozen-lockfile, if JS manifests/lockfile changed
[ ] make security-scan, or documented reason it was not required
[ ] Dedicated PostgreSQL/Redis prerequisites used safely
[ ] Alembic migration and upgrade evidence included for schema changes
[ ] Module discovery and qualified task registration checked
[ ] Required queues and worker restart steps documented
[ ] Every nav/wizard/widget key resolves to a real registry entry
[ ] Tailwind/shadcn/assistant-ui conventions preserved
[ ] No stale imports, dead code, silent fallback, or unverified capability claim
[ ] Exact verification results and remaining limitations reported
```
