# HTTP, Configuration, and Persistence

[Module Standard index](../MODULE_STANDARD.md)

This document defines module-owned public APIs, typed configuration, SQLModel persistence, migrations, seed data, and platform aggregation hooks.

## HTTP route declaration

A module exposes routes by returning `ModuleRouteSpec` values from `route_specs()`. The router factory import MUST be deferred inside that method:

```python
def route_specs(self) -> list[ModuleRouteSpec]:
    from .api_router import create_my_module_router

    return [
        ModuleRouteSpec(
            prefix="/my_module",
            router_factory=create_my_module_router,
            tool_keys=("my_module.query",),
            config_namespace="my_module",
        )
    ]
```

Do not import `api_router.py` at `module.py` top level. Deferred import keeps discovery lightweight and avoids discovery-time router dependency cycles.

Return `[]` when the module has no HTTP surface. The presence of an `api_router.py` file does not mount routes unless `route_specs()` returns the spec.

### `ModuleRouteSpec` fields

| Field | Contract |
|---|---|
| `prefix` | Mount prefix such as `/my_module`. Router paths are relative to it. |
| `router_factory` | Zero-argument callable returning a FastAPI `APIRouter`. |
| `tool_keys` | Tuple of module tool keys surfaced through platform tool discovery. |
| `config_namespace` | Owned configuration namespace, or `None`. |
| `payload_type` | Optional discriminated-union payload type name. |
| `auth_required` | Defaults to `True`; disabling it removes the platform's global user/API-key dependency for this router and requires an explicit public-protocol justification. |
| `idempotency_exempt_post_paths` | POST templates relative to `prefix` whose responses MUST NOT be replayed from the idempotency cache. `{name}` matches one path segment. |

Use tuples for tuple fields. Do not repeat the mount prefix in endpoint paths: use `/status`, not `/my_module/status`.

## Public API contract

Module routes are stable API/browser contracts, not direct SQLModel or CLI serialization leaks.

Every route MUST:

- declare typed request bodies and `response_model=...`;
- provide a useful FastAPI summary and stable operation semantics;
- use the platform authentication/authorization dependencies appropriate to the resource;
- scope queries and mutations to the caller's team and ownership context;
- map internal storage names to stable public fields at the router boundary;
- return explicit empty, missing, conflict, unavailable, and validation states;
- avoid exposing raw local paths, credentials, internal exceptions, or arbitrary ORM rows.

Read routes MUST NOT trigger scans, rescoring, analysis, or other expensive writes implicitly. Expose those as explicit mutations, normally returning `202 Accepted` with durable task identity when queued.

Browsable list routes MUST paginate and perform supported filtering, counts, and facets server-side. The common page shape is `total`, `page`, `page_size`, `pages`, and `items`, unless an existing public contract intentionally differs.

Streaming, upload, download, and progress routes MUST report their real transport and state. Artifact responses SHOULD expose IDs, formats, filenames, and authorized download inputs, not host filesystem paths.

Do not build a generic catch-all route whose response shape depends on hidden flags. Prefer noun-based resources and one clear observable task per route.

## Typed module configuration

Operator-tunable module settings belong in a `config_schema.py` Pydantic model that subclasses `ModuleConfigBase`. The base sets `extra="forbid"` so undeclared keys fail closed.

Register the schema during `register_tools()`:

```python
if registry is not None:
    await registry.register(self.module_id, MyModuleConfigSchema)
```

Registration persists missing defaults without overwriting existing operator values. The optional registry guard supports lightweight fixtures; production startup supplies it.

Resolve settings through `ConfigRegistry` or a namespace-bound `ModuleConfigReader`:

- async: `await registry.get(namespace, key)`;
- synchronous: `registry.get_sync(namespace, key)`;
- typed readers: `get_int`, `get_float`, `get_str`, `get_bool`, or `get_typed` as appropriate.

Resolution precedence is environment variable, then cached/database value, then schema default. The default environment name is `AILA_<NAMESPACE>_<KEY>` uppercased. Do not read module-scoped knobs with ad hoc `os.getenv()` calls, and do not copy registry singletons into each module.

Open-ended but typed key spaces MAY use the registry's `DynamicKeyFamily` declarations. Do not use dynamic keys to bypass schema validation. LLM model routing remains platform-owned rather than being redefined as a module config convention.

Secret-like config keys are redacted by platform config APIs. Modules MUST still avoid logging resolved secret values or returning them in responses.

## SQLModel records and registration

Module-owned tables live in `db_models.py` or `db_models/`. Every table MUST:

- declare an explicit, module-prefixed `__tablename__`;
- use typed SQLModel fields and appropriate indexes/constraints;
- prefix named constraints with the module ID because PostgreSQL constraint names are schema-wide;
- carry team/ownership columns and row-level security conventions where the resource is tenant-scoped;
- avoid storing plaintext credentials, raw secret payloads, or unbounded tool output when a platform secret/artifact/knowledge service owns that data.

Register model classes during `register_tools()`:

```python
if schema_registry is not None:
    schema_registry.push(MyModuleRecord, MyModuleFindingRecord)
```

`SchemaRegistry.push()` registers classes for platform schema bootstrap. Module code MUST NOT invoke `metadata.create_all()` or issue runtime DDL.

### Migration and bootstrap wiring

Every schema change MUST include a hand-reviewed Alembic migration under `src/aila/alembic/versions/` in the same change. Do not rely on `create_all()` to alter an existing deployment.

So SQLModel metadata is complete for migrations and fresh-database bootstrap, a module with tables MUST also be represented in the existing model-import surfaces:

- `src/aila/alembic/env.py`;
- `scripts/db_init.py`.

These are metadata/bootstrap imports, not feature-module registration lists. Backend discovery remains automatic.

Follow the current migration head and repository migration procedure. Test both upgrade and downgrade where downgrade is supported, and include data backfills when a new constraint depends on existing rows.

## Database session and write rules

- Use the session/unit of work supplied by the active request or service contract.
- Await async `session.exec()`, `session.commit()`, `session.merge()`, and other async database operations.
- Do not open a competing session inside `ModuleRuntime.handle()` or a seed hook that received a caller-owned session.
- Use `session.merge()` when a row may already exist and the intended operation is insert-or-update by primary key. `session.add()` is an insert and can raise an integrity error for an existing row.
- Keep team predicates and transaction-local identity handling in the platform-supported path. Never broaden a query to make a cross-tenant lookup succeed.
- Do not catch an integrity/authorization failure and return success. Roll back or propagate according to the unit-of-work contract.

## Seed data

`seed_data(session)` is optional and MUST be idempotent. Use a module-level `SEED_VERSION` and the platform `SeedVersionRecord`:

1. Query the row for `module_id`.
2. Return without writes when its `seed_version` already matches.
3. Insert or update module defaults deterministically.
4. Insert the seed-version row or update the existing row and `seeded_at`.
5. Await `commit()` on the supplied session.

Bump `SEED_VERSION` when a later startup must apply a deliberate seed update. Do not use seeding as an undocumented schema migration or as a way to overwrite operator-modified domain data on every boot.

A module with no domain defaults MAY use the protocol no-op. `hello_world` demonstrates version stamping without seeding domain rows.

## Platform aggregation and discovery hooks

Override optional protocol hooks only when the module owns the corresponding data.

| Hook | Contract |
|---|---|
| `system_summary(system_id, session)` | Return module-specific system detail or `{}`. |
| `system_findings(...)` | Return a paginated finding result for the requested system, respecting the supplied scope. |
| `fleet_severity_summary(...)` / `fleet_severity_counts(...)` | Aggregate a whole fleet page in one call; omit systems without data. |
| `report_count(run_id, session, *, team_id=None)` | Return counts for an owned report or `{}`. Accept `team_id` and scope aggregates when provided. |
| `dashboard_providers()` | Return named async zero-argument providers for real module statistics. |
| `health_checks()` | Return named zero-argument callables yielding `ModuleHealthResult`-compatible status objects. |
| `health_summary(session=..., team_id=...)` | Optionally replace generic workflow-count health with richer module-owned health. |
| `search_entities(session, query, *, team_id, limit)` | Return at most `limit` `SearchEntity` values using the supplied scoped session. |
| `automation_actions()` | Declare schedulable module actions and validators, not arbitrary shell commands. |

Search MUST treat user text literally; `%` and `_` are not caller-supplied wildcards. Use the session's team boundary and return stable entity type/ID/title/snippet fields. Do not stamp another module's ID onto a hit.

`filter_report_rows()` and report projections MUST honor the same tenant scope as their backing query. A correctly scoped list followed by an unscoped aggregate is still a data leak.

## Reports and artifacts

Use platform report/artifact services for durable output. Return artifact identity and authorized retrieval routes through API contracts. Do not place PDF bytes or large evidence payloads in Redis task results, chat messages, or workflow cursor input.

Report generation MUST be explicit and attributable to a real run/task. A requested report is not complete until its artifact record and retrievable content exist.

## Related contracts

Previous: [Workflows, tasks, and reasoning](03-workflows-tasks-and-reasoning.md). Next: [Shell, security, and verification](05-shell-security-and-verification.md). See also [Database Migrations](../DATABASE_MIGRATIONS.md).
