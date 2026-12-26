# Golden Rules

[Documentation index](README.md) | [Production rubric](PRODUCTION_RUBRIC.md) | [Pitfall guide](PITFALL_GUIDE.md)

These rules govern changes to AILA. Automated audits enforce some of them; review and behavioral tests enforce the rest. When an older example conflicts with current source and these rules, update the example rather than preserving the drift.

## 1. No legacy preservation

Replace a contract cleanly.

- Delete superseded implementations, imports, aliases, compatibility fields, re-exports, and dead call sites.
- Migrate every caller in the same change.
- Do not keep parallel old/new execution paths or silent fallback behavior merely to avoid a cutover.
- Do not preserve a test that pins a contract intentionally removed. Update tests for new behavior or delete obsolete contract tests.

## 2. No structural dishonesty

The structure must tell the truth about behavior.

- No string-mirroring constants, empty forwarding wrappers, fake managers, or classes that only rename one call.
- No reflection to discover a fixed set that can be declared directly.
- No `Agent`, `Manager`, or `Coordinator` naming for plain dispatch.
- No unused parameters, aspirational TODOs, dead configuration fields, or placeholder public capabilities.
- No comments or docstrings that merely restate a signature. Explain a non-obvious invariant or reason.

## 3. No hidden smartness

Do not present deterministic behavior as model reasoning or invent confidence/personalization.

- Rule-based routing and parsing must be visible as rule-based code.
- Model-driven paths must actually invoke the declared model path.
- Confidence, progress, health, cost, and success values need a real source and meaningful semantics.
- Unavailable dependencies produce explicit unavailable/error states, not fabricated results.
- UI state must not claim backend success before confirmation.

## 4. Explicit state machines over implicit flow

Name multi-step states and transitions.

- Durable background work uses `WorkflowDefinition`, `StateSpec`, `StateResult`, and `@platform_task`.
- Adaptive investigation graphs use the platform phase-graph substrate.
- Simple synchronous flows use explicit `STAGE_ORDER` and handler registries where that is the existing model.
- Avoid nested status-condition chains that reproduce a hidden workflow.
- Keep domain state transitions in module handlers; keep generic cursor/retry/recovery mechanics in platform.

See [Workflow Authoring Guide](WORKFLOW_GUIDE.md).

## 5. Respect ownership boundaries

### Platform

Platform owns routing, runtime assembly, shared contracts/services/tools, task registration and queues, workflow execution, persistence infrastructure, and generic reasoning machinery.

### Modules

Modules own domain logic, contracts, tools, services, reports, persistence models, domain prompts/adapters, and workflow definitions. Python modules do not import each other.

### Sanctioned composition exceptions

The normal rule is that platform/runtime/services do not import feature-module internals. Two bootstrap locations intentionally cross that boundary for discovery only:

1. `src/aila/platform/modules/builtin.py` imports/scans `aila.modules` to discover and validate module factories.
2. `src/aila/platform/tasks/worker.py` scans non-underscored module packages and imports `<module>.workflow.task` so `@platform_task` decorators register before ARQ builds its function map. Its explicit platform task imports register platform-owned entry points.

These exceptions do not authorize domain calls from platform services. Module behavior reaches platform through module protocols, contracts, registry capabilities, route specs, task declarations, and registered sweeps. Existing CLI composition code is not a reason to add new runtime dependencies on modules.

### Automatic discovery

A production module is a non-underscored top-level package under `src/aila/modules/`. It must satisfy the required layout, expose zero-argument `create_module()`, return `ModuleProtocol`, and use its folder name as `module_id`. There is no manual central registration list. `_template` is deliberately excluded.

## 6. Frontend dependency and architecture ownership

There is one runtime SPA: `@aila/shell` in `frontend/`. Modules do not ship frontend packages.

- Every bare import in frontend source must be declared in `frontend/package.json`.
- Shared dependency versions come from catalogs in `pnpm-workspace.yaml`, not literal versions in consumers.
- Regenerate `pnpm-lock.yaml` with pnpm; never hand-edit it.
- Add module UI through `frontend/src/api/`, `console/nav.ts`, page configs/registry, and optional wizard/widget registries.
- Use the existing History API/query-string navigation model unless an explicit architecture change replaces it.
- Page components use typed API helpers/hooks, not raw `fetch()`.

See [Frontend Module Standard](FRONTEND_MODULE_STANDARD.md).

## Correctness before cleverness

7. **Prefer boring, direct code.** Add abstraction only when it removes real complexity or establishes a required boundary.

8. **Delete deadweight.** Unused code, stale imports, dead branches, and obsolete comments are defects, not documentation.

9. **Make error paths first-class.** Catch expected exception types at a layer that can act. Never silently swallow failure or return empty success.

10. **Use precise public types.** Avoid untyped `dict`/`Any` at public contracts when a Pydantic/TypeScript contract can express the shape.

11. **Keep names meaningful.** Name the domain operation and outcome; avoid `process_data`, `handle_request`, and generic manager wrappers.

12. **Avoid defensive code for impossible states.** Enforce invariants at construction/boundaries rather than repeatedly checking values the code just constructed.

13. **No production `assert` for validation.** Raise explicit exceptions. Assertions can be disabled and do not produce a public error contract.

14. **No copy-paste variants.** Parameterize genuine shared behavior, but do not merge unrelated domain semantics merely to reduce line count.

15. **No premature configurability.** A setting needs a real operational decision, schema, default, documentation, and consumer.

16. **Keep public exports accurate.** Public modules/packages declare `__all__`; private names are not exported and stale exports are removed.

17. **Avoid import cycles.** Restructure ownership. Deferred imports are appropriate at composition boundaries such as `route_specs()` and worker bootstrap, not a general way to hide cyclic domain design.

## Data, configuration, and security

18. **Use async database access in async code.** Use `UnitOfWork` or `async_session_scope()`, not synchronous `session_scope()` on the event loop.

19. **Keep database ownership in platform.** Modules use session/UoW boundaries rather than constructing driver engines or pools.

20. **Pair model changes with Alembic.** Existing `create_all` bootstrap paths are not a replacement for an existing-database upgrade migration. Test upgrade behavior against PostgreSQL.

21. **Use deliberate existing-row semantics.** Load/update or `session.merge()` when a primary key may already exist; do not blindly `session.add()`.

22. **Use `ConfigRegistry` for runtime configuration.** Register schemas and resolve environment > database > default through the registry. Do not add direct environment reads for registry-owned knobs.

23. **Enforce platform authentication and team scope.** Module routes use the platform route/mount auth contract. Background execution reauthorizes persisted personal identity and team scope.

24. **Never expose secrets.** Keep credentials/tokens out of source, documentation, logs, cursor/audit payloads, URLs, and test fixtures. Use SecretStore and the existing redaction boundaries.

25. **Keep responses truthful and typed.** Use current envelope/error contracts. Response models must include every emitted field, particularly under `extra="forbid"`.

26. **Attribute external cost and effects.** LLM calls use `AilaLLMClient`, intentional task types, and run/team attribution where supported. State-changing operations use the required audit trail.

## Workflow and queue invariants

27. **All task and workflow payloads are strict JSON.** Serialize Pydantic models, UUIDs, datetimes, enums, and dataclasses before submission/output.

28. **Use fully qualified task registration.** `@platform_task` owns `<python-module>.<qualname>` registration. Never enqueue a bare qualname or bypass `TaskQueue` from modules.

29. **Bind durable definitions through the decorator.** Module code does not create another `DurableStateMachine.execute()` orchestration loop.

30. **Return complete state output.** `StateResult.output` replaces cursor input and must be non-empty for non-terminal states.

31. **Declare graph edges.** Production states declare `on_success` for static validation while handlers return the actual `next_state`.

32. **Classify retry deliberately.** Retry only transient errors with bounded budgets. Use timeout retry only for handlers that reload durable progress.

33. **Make side effects replay-safe.** Durable cursors do not guarantee exactly-once file, network, process, or remote API effects.

34. **Preserve deduplication and identity.** Use active-input dedup/deterministic task ids appropriately. Reconcile ambiguous enqueue outcomes before replay.

35. **Recover through supported controls.** Do not manually rewrite reserved cursor states, task rows, transition history, or ARQ locks. Use task/module lifecycle APIs and the admin reconciler.

36. **Run every required queue.** The full set is `default`, `vr`, `vulnerability`, `forensics`, `malware`, `pentest`, `pentest_runtime`, `forensics_readiness`, `reporting`, and `sessions`. A module without a listener is not operational.

37. **Restart workers after Python changes.** Workers do not auto-reload. Verify import-time task registration and module sweep registration after restart.

## Frontend design-system rules

38. **Use the declared stack.** The shell uses React 19, Vite, TanStack Query, Tailwind 4, shadcn, and assistant-ui alongside existing AG Grid, XYFlow, Monaco, Zustand, and product-specific CSS.

39. **Use Tailwind and shadcn coherently.** `globals.css` imports Tailwind, shadcn, tw-animate, and tw-shimmer. Reuse `components/ui/`, shared console primitives, theme/status tokens, and existing utility/CSS patterns. Do not add a competing framework or parallel token system.

40. **Extend assistant-ui for chat.** `WorkstreamChat` uses `@assistant-ui/react`, markdown support, and shell-owned thread/attachment/tool-approval elements. Do not write a second custom chat shell or introduce another chat framework.

41. **Preserve shell composition.** Pages use `ModulePageProps`, `ConsoleWindow`, `DataPage`, shared forms/wizards, and existing navigation. Do not fork chrome for one module.

42. **Register every navigable surface.** A rail page needs a matching `PAGE_CONFIGS` or `BESPOKE` key. Wizard and widget targets must also resolve.

43. **Keep UI claims backend-backed.** Progress, findings, health, availability, and success come from API/SSE state. Show explicit loading, empty, error, and unavailable states.

44. **Test real behavior.** Use the existing Vitest/jsdom/Testing Library suite for interaction, API contracts, navigation, errors, and accessibility. Do not describe jsdom tests as browser E2E certification.

## Verification and documentation

45. **Run gates that match the change.** Backend behavior needs pytest; frontend behavior needs Vitest; schema changes need migration/schema tests; queue changes need their real PostgreSQL/Redis prerequisites.

46. **Know what `make check` means.** It runs Ruff, honesty, liveness, liveness guard, compileall, and workspace typecheck only. It does not run tests, frontend lint/build, or security scans.

47. **Know what CI proves.** Current CI runs backend static audits and frontend typecheck/build. It runs neither pytest nor Vitest; frontend oxlint is non-blocking there.

48. **Use safe test infrastructure.** Shared PostgreSQL fixtures destroy the target test schema. Use a dedicated disposable database. Redis is required only for tests exercising real broker behavior, not as a substitute for focused unit isolation.

49. **Tests must catch consumer-visible regressions.** Do not add tautologies, source-text assertions, bare not-throw checks, or tests that merely echo implementation defaults.

50. **Never fabricate verification.** Report only commands/tests actually run and their observed results. Separate static checks, unit tests, live tests, and unverified prerequisites.

51. **Update the owning documentation.** Observable changes update user/operator contracts in the same change. Prefer links to the canonical guide over duplicated inventories.

52. **Write neutral, current documentation.** Remove session history, fixed phase archaeology, private identifiers, secret values, unverified failure claims, and aspirational capability statements.

## Enforcement map

| Mechanism | Current coverage |
|---|---|
| Ruff | Python lint and configured static rules |
| Honesty audit | Structural dishonesty, selected import boundaries, sync-in-async, exports, dead code, exception and wrapper patterns |
| Liveness audit and guard | Liveness-authority and workflow/task liveness invariants |
| compileall | Python syntax/import-independent compilation smoke check |
| Workspace typecheck | TypeScript across live workspace packages |
| Shell production build | TypeScript, Vite bundle, and entry-bundle budget/check |
| pytest | Backend behavior with real PostgreSQL fixtures and test-specific Redis |
| Vitest | Frontend units/components and frontend build scripts |
| pip-audit and Bandit | Dependency advisory and Python security scanning |
| Review | Ownership, truthfulness, idempotency, operator impact, migration safety, and documentation accuracy |

The detailed pre-merge matrix is in [Production Rubric](PRODUCTION_RUBRIC.md), and concrete failure modes are in [Pitfall Guide](PITFALL_GUIDE.md).
