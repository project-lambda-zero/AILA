# Shell, Security, and Verification

[Module Standard index](../MODULE_STANDARD.md)

This document defines single-shell UI registration, module security obligations, and the tests required to prove a module's public contract.

## Single-shell frontend

Every module UI lives in `@aila/shell` under `frontend/`. There are no per-module frontend workspace packages, module-local `package.json` files, or module frontend extension registries.

A module UI consists of:

- typed API response models and TanStack Query hooks under `frontend/src/api/`;
- a `ModuleDef` in `MODULES` in `frontend/src/console/nav.ts`;
- one page registration for every rail page in `frontend/src/console/pages/registry.tsx`;
- either a declarative `PAGE_CONFIGS` entry or a bespoke component in `BESPOKE`;
- optional wizard or widget registrations that open real surfaces.

### Page registration

Page keys are `<moduleId>:<pageId>`. A nav entry without a matching `PAGE_CONFIGS` or `BESPOKE` entry is a dead link because `openNamedPage` cannot resolve it. Add both in the same change.

Use `DataPage` for supported list/detail behavior. Use a lazy-loaded bespoke component under `frontend/src/console/pages/<module>/` when behavior exceeds that model. Bespoke pages accept `ModulePageProps` and render through `ConsoleWindow`; they do not fork the shell's title bar, window host, or navigation.

Pages MUST use `frontend/src/api/` rather than direct `fetch()` calls. They MUST show real loading, empty, error, unavailable, and backend-confirmed success states. No optimistic analysis completion, inferred progress, or hidden fallback from a failed live read to invented data.

### Dependencies

The shell is the only frontend package with runtime dependencies. Add a dependency to `frontend/package.json` through the appropriate pnpm catalog in `pnpm-workspace.yaml`. Do not write literal catalog-managed versions or hand-edit `pnpm-lock.yaml`.

A backend-only module, including `hello_world`, needs no shell entry. Do not add a rail item merely to prove module discovery.

See the [Frontend Module Standard](../FRONTEND_MODULE_STANDARD.md) for page, wizard, widget, styling, and API-client details.

## Security contract

### Authentication, roles, and tenant scope

Module HTTP routes inherit platform authentication by default. Keep `auth_required=True` unless the route is an intentional public protocol boundary. Authenticated status and module metadata routes are not anonymous health endpoints.

Set every action's `required_role` to its actual minimum. Enforce role and resource authorization server-side. A hidden button or disabled proposal is not authorization.

Every tenant-owned query, aggregate, artifact reference, search hit, task submission, and mutation MUST preserve the caller's team/ownership boundary. Use caller-scoped sessions and platform identity propagation. Test both allowed access and cross-team denial. Never use an unscoped session to repair a missing-row result.

API keys, system tasks, and user sessions are different principals. Do not infer a personal integration grant from historical attribution or place one in agent-editable kwargs.

### Confirmation and side effects

Action `risk`, `delivery`, and role metadata MUST match implementation. Discovery and validation are side-effect-free. Mutations MUST pass the applicable durable confirmation/admission path and bind confirmation to the exact proposal.

External actions MUST be idempotent across retries and cancellation where possible. A retry MUST NOT repeat a purchase-like, destructive, remote-exploitation, or credential-changing effect merely because the first response was lost.

Caller-controlled hosts, URLs, commands, scripts, paths, archives, and binaries require explicit validation and the platform's intended isolation boundary. Do not convert an agent string directly into shell execution or unrestricted filesystem/network access. Optional sandboxes and external runtimes are operator prerequisites, not silently emulated local fallbacks.

### Direct tool invocation

Leave `operator_invocable=False` unless the tool satisfies the restrictive read-only criteria in the platform `Tool` contract. Workflow-safe does not mean direct-invocation-safe. Administrator-only defaults do not remove the need to validate paths, targets, query scope, and result size.

### Secrets in generic HTTP JSON operations

An intentionally accepted raw secret in an HTTP JSON route MUST be declared on the canonical Pydantic request model as a `SecretStr`-style string leaf whose OpenAPI schema has `writeOnly: true`. Do not add an ordinary string alias or a second plaintext field.

This declaration enables the generic secure-input flow only for HTTP JSON operations:

1. The console collects a masked value and sends it over the authenticated HTTPS request.
2. The durable proposal stores a per-value commitment with a random 32-byte salt and SHA-256 digest of the salt bytes plus the UTF-8 secret, not plaintext.
3. Confirmation accepts the raw value only in the pointer-keyed `secrets` object.
4. The platform verifies the exact commitment and materializes the value in memory for execution.

Plaintext secrets MUST NOT appear in operation records, task kwargs, workflow cursors, messages, errors, logs, analytics, or response bodies. Undeclared passwords, tokens, cookies, private keys, and similar leaves remain forbidden by the recursive sensitive-input policy. Opaque secret handles/references are permitted when they name an existing protected resource rather than wrapping plaintext.

Module runtime actions, direct tools, MCP tools, and non-JSON deliveries do not gain raw-secret acceptance from an HTTP schema. If credentials are needed to construct a composite resource, import them on that same operation and create internal references atomically. Avoid asking operators to copy secret handles through chat.

### Output and error handling

Return only fields the caller is authorized to see. Redact connection strings, authorization headers, cookies, credentials, personal grant material, and sensitive local paths from errors and observables.

Do not leak an internal traceback through a public response while claiming the operation succeeded. Preserve operator-private diagnostics through the platform logging/audit path, and expose a stable safe error class/message through the API contract.

### Honesty and availability

A module MUST NOT:

- return placeholder findings, fixed analysis results, or fabricated artifact IDs;
- report queued work as completed;
- treat a detector hit as a confirmed vulnerability without the required verification;
- treat a non-hit or unavailable tool as proof of safety;
- silently switch a remote/durable action to an unsafe local fallback;
- use broad exception swallowing to keep a health check green.

Health endpoints MUST distinguish up, degraded, down, and unavailable dependencies using real checks and sensible timeouts.

## Contract test matrix

Add focused tests for the surfaces the module exposes. Tests MUST exercise observable behavior, not just imports or source text.

| Area | Required evidence |
|---|---|
| Package and factory | Layout validation, zero-argument factory, protocol conformance, package/`module_id` match, automatic discovery with no central registration edit |
| Capability metadata | Non-empty unique actions, matching schemas, valid role/risk/delivery, chat exclusion consistency |
| Runtime | Each included action executes with representative payload/options; invalid and unknown fields fail; response identity and results are truthful |
| Tools | Registration keys, scoped access, supported/unsupported actions, input bounds, error mapping, direct-invocation policy |
| HTTP | Router mounting and OpenAPI schema, authentication, minimum role, team isolation, pagination/filtering, status codes, idempotency behavior |
| Operation catalog | Every runtime action, route, direct tool, and authorized MCP tool is discoverable or has an allowed exclusion |
| Simple workflow | Stage coverage/order, context writes, terminal response, concurrency declarations |
| Durable workflow | Graph validation, JSON serialization, output schemas, retry/timeout/failure transitions, idempotent re-entry, pause/resume or cancellation when exposed |
| Tasks | Fully qualified registration, JSON kwargs, correct track/module attribution, worker declaration, task/run terminal agreement |
| Reasoning | Finite strategy/persona/tool declarations, structured decision validation, unsupported-action rejection, evidence-backed outcomes, no cross-team recall |
| Persistence | Model registration, migration upgrade, constraints/indexes, tenant predicates, seed idempotency, response serialization after commit |
| Shell | Every nav page resolves, API hooks use the shared client, real error/empty states, no undeclared dependencies |

Do not make live external services a prerequisite for unit tests. Isolate provider clients and use deterministic contract fixtures. Keep a smaller number of explicitly marked live/end-to-end tests for real infrastructure.

## Focused verification commands

Run commands appropriate to the changed surface from the repository root:

```bash
python -m compileall -q src/aila/modules/my_module
python -m ruff check src/aila/modules/my_module
python -m aila.tools.honesty_audit src/aila/modules/my_module --whitelist honesty_whitelist.py
python -m aila.tools.liveness_audit src/aila/modules/my_module --whitelist liveness_whitelist.py
python -m pytest tests/test_my_module_contract.py -q
```

When frontend files changed:

```bash
pnpm --filter @aila/shell run type-check
pnpm --filter @aila/shell run lint
pnpm --filter @aila/shell run build
```

Before release, run the repository-required full quality gates and relevant test suite. Start the backend and inspect startup warnings, OpenAPI, and real route behavior. For queued work, start the declared worker and verify queued, running, terminal, retry, and recovery behavior against development PostgreSQL/Redis. Successful import alone is not end-to-end verification.

## Common contract failures

1. Adding the package name to `builtin.py` instead of relying on discovery.
2. Leaving the package name prefixed with `_`, which intentionally disables discovery.
3. Importing `api_router.py` at module top level rather than inside `route_specs()`.
4. Registering a nav item without its page registry entry.
5. Creating a per-module frontend package instead of extending `@aila/shell`.
6. Declaring one Pydantic model in the profile while runtime validation reads another shape.
7. Returning a fixed or validation-only response for a chat-included action.
8. Passing Pydantic objects, datetimes, UUIDs, or bytes directly as task kwargs or `StateResult.output`.
9. Declaring a task track without declaring/running its worker.
10. Calling `TaskQueue(..., track=...)` instead of passing `track` to `submit()`.
11. Adding SQLModel records without `SchemaRegistry.push()`, metadata imports, and an Alembic migration.
12. Opening a new session in `seed_data()` or forgetting async database `await`s.
13. Using `session.add()` for an insert-or-update row that may already exist.
14. Omitting `team_id` from `report_count()` or querying outside the supplied team scope.
15. Accepting an undeclared raw secret or persisting a declared secret in a proposal/task.
16. Setting `operator_invocable=True` on a tool that writes, executes, calls an LLM/MCP process, or reads arbitrary paths.
17. Catching broad exceptions and returning empty success, green health, or fake progress.

## Definition of done

A module is complete only when its advertised actions execute, routes and workers are mounted/running where declared, schemas and migrations agree, authorization and tenant tests cover denial as well as success, every shell page resolves, and the operation catalog accounts for every public operation. Any intentionally unsupported surface MUST be absent or explicitly excluded with a truthful reason, not represented by a stub.

## Related contracts

Previous: [HTTP, configuration, and persistence](04-http-configuration-and-persistence.md). Return to the [Module Standard index](../MODULE_STANDARD.md).
