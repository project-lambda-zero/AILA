# AILA architecture

AILA is a modular AI security platform with a FastAPI backend, PostgreSQL persistence, Redis-backed ARQ workers, and one React single-page application. This document describes the current component boundaries and execution models. See the [documentation index](README.md), [high-level design](HLD.md), and [low-level design](LLD.md) for the broader architecture set.

## System context

```mermaid
flowchart LR
    Browser["Single React SPA"] -->|HTTP, SSE| API["FastAPI application"]
    CLI["AILA CLI"] --> Runtime["Platform runtime"]
    API --> Runtime
    API -->| enqueue | Redis[(Redis)]
    Workers["Queue-specific ARQ workers"] --> Redis
    Workers --> Runtime
    Runtime --> Modules["Discovered feature modules"]
    API --> DB[(PostgreSQL)]
    Runtime --> DB
    Workers --> DB
    Runtime --> Providers["LLM, MCP, SSH, HTTP providers"]
    API -->| progress and event streams | Browser
```

The browser does not call module runtimes directly. Module HTTP routes, platform routes, durable tasks, and session workers share the same runtime contracts and caller identity rules.

## Process and package boundaries

| Area | Responsibility |
| --- | --- |
| `src/aila/api/` | FastAPI composition, authentication dependencies, middleware, HTTP schemas, platform routers, SSE transport, and error handlers |
| `src/aila/platform/` | Runtime assembly, module contracts and discovery, routing, tools, LLM integration, tasks, workflows, sessions, operations, events, MCP, automation, and shared services |
| `src/aila/modules/` | Domain runtimes, workflows, contracts, tools, models, routes, reports, and module-owned agent behavior |
| `src/aila/storage/` | SQLModel records, async and sync database access, configuration and secret stores, and migration model registration |
| `src/aila/alembic/` | Reproducible PostgreSQL schema migrations |
| `frontend/` | The only browser application, including every module page and the console assistant |
| `infra/` and launcher scripts | Development and deployment process topology, not domain logic |

Platform code owns cross-cutting infrastructure. Modules own domain decisions and persistence models. A module must not import another module. Platform imports from feature packages are limited to discovery and worker bootstrap; normal interaction uses `ModuleProtocol`, capability profiles, route specifications, and registered tools.

## Automatic module discovery

There is no central hand-maintained feature-module list. `aila.platform.modules.builtin` scans top-level packages under `aila.modules`, skips underscore-prefixed packages, and sorts candidates before validation. A valid package provides `module.py` with a zero-argument `create_module()` returning a `ModuleProtocol` whose `module_id` matches the package name.

Discovery validates the required layout and caches each constructed module instance. The platform module is prepended to the discovered feature modules. A package that fails discovery validation is logged and disabled without silently becoming a partial registration. Route mounting uses the same cached factories and mounts each `ModuleRouteSpec` at its declared prefix.

A module can contribute:

- a runtime built from `ModuleContext`;
- capability profiles used for routing and operation discovery;
- namespaced tools registered in the shared `ToolRegistry`;
- deferred HTTP router factories and route-level authentication requirements;
- worker tracks, health checks, seed data, automation declarations, and task-control policy;
- module-owned SQLModel records and Alembic migrations.

Adding a conforming package does not require editing a platform router table. Deployment still has to run every worker track the installation uses. See [MODULE_STANDARD.md](MODULE_STANDARD.md) for the normative package contract.

## FastAPI composition

`aila.api.app:create_app()` constructs the ASGI application. Its lifespan creates and initializes one `AILAPlatform` per process, validates database access, initializes shared Redis support when configured, starts automation and event relays, and releases resources during shutdown. Startup fails rather than exposing a missing platform runtime.

The app mounts platform-owned routers first and discovered module routers afterward. It also installs:

- user and API-key authentication, role checks, and effective team scoping;
- correlation, security-header, CSRF, team-context, idempotency, CORS, body-size, exception, and metrics middleware;
- authenticated Swagger UI, ReDoc, and OpenAPI JSON endpoints;
- route and middleware error contracts described in [API_ERRORS.md](API_ERRORS.md);
- a Prometheus ASGI application at `/metrics`.

See [PLATFORM_INTERNALS.md](PLATFORM_INTERNALS.md) for request and worker execution details.

## Execution models

### Direct HTTP operations

Most HTTP routes perform authenticated reads or short writes through platform services or module-owned services. They return their declared response model directly. Long-running work is submitted to ARQ and observed through task APIs and event streams rather than being held open as a request.

### Natural-language platform actions

`AILAPlatform.handle()` creates run state, routes a query to a capability action, invokes the selected `ModuleRuntime.handle()`, and finalizes a `WorkflowRunRecord`. Module workflows use explicit named states and durable cursors where recovery is required.

`AILAPlatform.execute_action()` is the separate trusted-binding path used by the operation catalog. It resolves an exact action ID and caller context instead of asking the language-model router to choose again.

### Console chat

Chat submission and chat execution are deliberately separate:

```mermaid
sequenceDiagram
    participant SPA as React SPA
    participant API as Sessions API
    participant DB as PostgreSQL
    participant Q as Sessions ARQ queue
    participant W as Chat worker

    SPA->>API: POST /sessions/{id}/messages + Idempotency-Key
    API->>DB: Persist user message, turn, attachments, and outbox event
    API->>Q: Enqueue opaque turn identity
    API-->>SPA: 202 turn snapshot and event cursor
    W->>DB: Reload and revalidate turn and principal
    W->>DB: Persist deltas, tool events, questions, operations, and completion
    SPA->>API: GET /sessions/{id}/events after cursor
    API-->>SPA: Replay and follow durable outbox events
```

Closing an SSE connection does not cancel the worker. Turn cancellation, question settlement, and operation confirmation are explicit authenticated commands. See [CHAT_OPERATIONS.md](CHAT_OPERATIONS.md) and [SSE_GUIDE.md](SSE_GUIDE.md).

## State and communication

| Store or channel | Current role |
| --- | --- |
| PostgreSQL with SQLModel | Caller-owned sessions, turns and outbox events, tasks, workflow runs and cursors, module records, reports, audit records, configuration, and domain state |
| pgvector | Embedding-backed knowledge retrieval where enabled |
| Redis and ARQ | Durable queue handoff, task progress streams, revocation and idempotency support, cache invalidation, and event wake-up hints |
| Domain event bus | In-process typed events, journal persistence, and Redis bridging to API subscribers |
| Transactional event outbox | Replayable session and campaign envelopes; PostgreSQL rows are authoritative for replay |
| Artifact storage | Binary and large report or attachment content, with metadata and access checks in the database |

Redis availability is feature-dependent. It is required for normal queue execution and Redis-backed progress replay. PostgreSQL-backed outbox replay can continue by polling when Redis wake-ups are unavailable. Do not treat a queued record or an accepted HTTP response as proof of completion.

More detailed flow and network views live in [DATA_FLOW.md](DATA_FLOW.md), [TOPOLOGY.md](TOPOLOGY.md), and [COMMATRIX.md](COMMATRIX.md).

## Single SPA frontend

`frontend/` builds `@aila/shell`, a React, Vite, and TypeScript workspace package. It contains the shared console, assistant, administrator surfaces, and all module interfaces. Modules do not ship independent frontend packages or frontend entry points.

Backend module integration and frontend integration are separate:

- `frontend/src/console/nav.ts` declares module navigation and page IDs;
- `frontend/src/console/pages/registry.tsx` resolves page IDs to configured or bespoke renderers;
- `frontend/src/api/` owns typed HTTP, authentication, SSE, session, and query behavior;
- the shell owns workstreams, chat, live-event subscriptions, and team-scope changes.

A backend route discovered automatically is therefore not automatically a new console page. See [FRONTEND_MODULE_STANDARD.md](FRONTEND_MODULE_STANDARD.md).

## Identity and access boundaries

AILA accepts interactive-user JWTs and API-key-derived JWTs through bearer authentication. Interactive sessions also use refresh cookies, with CSRF checks on cookie-authenticated mutations. Roles are ordered `admin > operator > reader`; role membership alone does not remove resource scoping.

The effective team is resolved for every request. A platform administrator without a home team can select authorized cross-team scope where the route supports it. Team-scoped administrators do not inherit that global view. Resource routes and event streams must authorize the target before returning data or opening a stream.

OpenAPI documentation is authenticated. Session events are restricted to the owning user and team, task and scan events use task visibility, and module streams apply their module's resource and role policy. See [SECURITY_MODEL.md](SECURITY_MODEL.md).

## Design invariants

1. **One composition root.** API and workers assemble the same platform contracts rather than maintaining divergent module lists.
2. **No cross-module imports.** Shared behavior moves to a platform abstraction; domain behavior remains in its owning module.
3. **Explicit durable state.** Multi-step workflows use named states and serializable task inputs. ORM objects, sessions, bearer tokens, and Pydantic models are not queue payloads.
4. **Truthful asynchronous status.** Submission, acceptance, running, UI handoff, completion, failure, and unknown outcome are different states.
5. **Schema through Alembic.** Persistent model changes ship with migrations; runtime request handlers do not create schema.
6. **One browser shell.** New module pages join the existing SPA rather than introducing another application or dependency convention.
7. **Authorization at the resource boundary.** Catalog visibility, chat proposals, and SSE transport never replace the target route or resource's own checks.

## Related documents

- [High-level design](HLD.md) and [low-level design](LLD.md)
- [Platform internals](PLATFORM_INTERNALS.md)
- [Data flow](DATA_FLOW.md), [topology](TOPOLOGY.md), and [communication matrix](COMMATRIX.md)
- [Technical product design](TECHNICAL_PRODUCT_DESIGN.md)
- [OpenAPI notes](OPENAPI_NOTES.md), [API errors](API_ERRORS.md), and [SSE guide](SSE_GUIDE.md)
- [Chat operations](CHAT_OPERATIONS.md)
