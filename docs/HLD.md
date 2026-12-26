# AILA High-Level Design

[Documentation index](README.md) | [Low-level design](LLD.md) | [Data flows](DATA_FLOW.md) | [Topology](TOPOLOGY.md) | [Communication matrix](COMMATRIX.md)

## Purpose and scope

AILA is a modular security-analysis platform. A single React console and FastAPI API front a shared Python platform, domain modules, PostgreSQL, Redis/ARQ workers, file-backed artifacts, and externally provisioned analysis and vendor services. This document describes the currently implemented system, not a target architecture.

Normative behavior and setup details remain in [MODULE_STANDARD.md](MODULE_STANDARD.md), [SECURITY_MODEL.md](SECURITY_MODEL.md), [TASK_QUEUE_OPS.md](TASK_QUEUE_OPS.md), and [DEPLOYMENT.md](DEPLOYMENT.md). The diagrams here show component and failure boundaries; they do not imply that every optional integration is deployed.

## System context

```mermaid
flowchart LR
    Operator[Operator or administrator] --> Console[AILA React console]
    ApiClient[API client] --> API[FastAPI API]
    Console --> API
    Console -. direct credential and account calls .-> ICUHUB[External ICUHUB]
    API --> Platform[Shared platform runtime]
    Platform --> Modules[Domain modules]
    API --> PG[(PostgreSQL)]
    API --> Redis[(Redis)]
    Modules --> Workers[Queue-specific ARQ workers]
    Workers --> PG
    Workers --> Redis
    Workers --> Files[Shared files and artifacts]
    Workers --> MCP[Analysis and MCP services]
    Workers --> LLM[Configured LLM providers]
    Modules --> External[Advisories, managed systems, targets, and vendor APIs]
    API --> ICUHUB
```

The operator-facing product includes chat sessions, workstreams, module pages, administration, health, task control, reports, and connector settings. API clients use the same authenticated HTTP boundary. Long-running analysis is normally worker-owned; an HTTP or SSE disconnect does not own the lifetime of durable work.

## Trust and ownership boundaries

| Boundary | Current contract |
|---|---|
| Browser to AILA | Bearer access tokens authorize API calls. Browser refresh uses an HttpOnly cookie and CSRF protection for cookie-authenticated mutations. Effective team scope is separately authorized. CORS is required in development because the console and API use different origins. |
| AILA API and workers | The API authenticates and persists work. Workers reconstruct identity from persisted ids and reauthorize current user, role, team, and optional personal grant before execution. Bearer, cookie, and API-key bytes are not chat task payloads. |
| Platform to modules | The platform owns discovery, routing, runtime assembly, tasks, workflows, shared services, and API composition. Modules own domain contracts, workflows, tools, models, reports, and routers. Modules do not import each other. |
| Application to data services | PostgreSQL is the durable system of record. Redis carries queue and coordination state. Shared filesystems carry source, evidence, attachments, key material, and report bytes according to their owning service. |
| AILA to external systems | MCP servers, LLMs, advisory services, SSH analyzers, sandboxes, targets, notification providers, and ICUHUB are separate administrative and failure domains. Their availability and authorization are operator prerequisites. |
| Browser to ICUHUB | Account, credential, and connection-management payloads go directly from the browser to ICUHUB. AILA issues short-lived scoped browser tokens and stores grant and connection metadata, not vendor credential values. |
| Human confirmation | Consequential chat operations are persisted as exact proposals. Confirmation binds the caller, arguments, operation fingerprint, and idempotency identity before invocation. |

The role hierarchy is `admin`, `operator`, and `reader`. A platform-wide administrator is an admin with no home team. Ordinary rows and queries are team-scoped; selecting another effective team does not grant permanent platform administration.

## Major components

### Console

- One `@aila/shell` React 19 and Vite application contains all module and administrator pages. Module-specific frontend packages are not part of the runtime.
- The shell uses query-string History API navigation, page registries, typed API clients, in-memory access tokens, and per-user workstream state.
- Vite serves development and preview bundles. The static deployment uses Nginx for the built console and API/SSE TLS proxying.
- Entry points: [frontend/src/App.tsx](../frontend/src/App.tsx), [frontend/src/console/pages/registry.tsx](../frontend/src/console/pages/registry.tsx), and [frontend/src/api/client.ts](../frontend/src/api/client.ts).

### API and application lifecycle

- `create_app()` builds middleware, platform routers, discovered module routers, documentation, and the Prometheus ASGI mount.
- FastAPI lifespan constructs one `AILAPlatform` per process, initializes registries and module prompts, reconciles declared MCP instances, starts the automation supervisor and event relays, and closes resources on shutdown. An empty user database requires `AILA_ADMIN_PASSWORD` at first boot; there is no built-in default password.
- Middleware supplies correlation ids, security headers, CSRF checks, team context, idempotency, CORS, authentication integration, rate limiting, and body limits.
- `/health` and `/status` are public status surfaces. Interactive API documentation requires authentication. `/metrics` is mounted separately and must be protected by deployment network policy.
- Entry points: [src/aila/api/app.py](../src/aila/api/app.py), [src/aila/cli.py](../src/aila/cli.py), and [src/aila/api/auth.py](../src/aila/api/auth.py).

### Shared platform runtime

- Builds the module, tool, configuration, schema, LLM, reasoning-strategy, and report-service registries once per process.
- Routes module actions, exposes operation discovery and invocation, owns durable tasks and workflow cursors, and provides event, audit, knowledge, SSH, secret, evidence, and artifact services.
- A worker lazily constructs its own process-local platform. No platform object or ORM session crosses a process boundary.
- Entry points: [src/aila/platform/runtime/orchestrator.py](../src/aila/platform/runtime/orchestrator.py), [src/aila/platform/runtime/builder.py](../src/aila/platform/runtime/builder.py), and [src/aila/platform/modules/protocol.py](../src/aila/platform/modules/protocol.py).

### Domain modules

| Module | Current execution role | Declared worker tracks |
|---|---|---|
| `vulnerability` | Inventory, advisory and intelligence collection, scoring, findings, remediation, and reports around registered systems. | `vulnerability`, `reporting` |
| `vr` | Source, binary, mobile, fuzz, exploit, disclosure, and multi-branch vulnerability research workflows. | `vr`, `reporting` |
| `malware` | Static malware ingestion, triage, unpacking, configuration extraction, investigation, and playbooks. It does not provide the VR CVE/fuzz/disclosure pipeline. | `malware` |
| `forensics` | Evidence intake and readiness, disk/memory/network/log/binary analysis, investigations, panel review, and writeups. | `forensics`, `forensics_readiness` |
| `pentest` | Native AI assessments and explicitly scoped live campaigns with separate admission and fenced runtime execution. | `pentest`, `pentest_runtime` |
| `hello_world` | Minimal synchronous module-contract reference. | None |

Non-underscored packages under `aila.modules` are discovered automatically. `_template` is a scaffold and is not discovered. See [src/aila/platform/modules/builtin.py](../src/aila/platform/modules/builtin.py).

### Storage and artifacts

- PostgreSQL 16 with pgvector stores identities, teams, sessions, module records, tasks, workflow cursors, events, configuration, grant metadata, encrypted secret records, and artifact metadata. Runtime access uses asyncpg; migrations and synchronous utilities use psycopg.
- Redis 7 provides ARQ queues and job keys, idempotency and revocation state, event wakeups, configuration invalidation, worker health, and dead-letter structures.
- File stores hold the secret keyring, staged VR and malware sources, session attachments, generated reports/PDFs, and sealed or explicitly configured plaintext evidence. API and workers must see the shared paths required by their tasks.
- Alembic owns schema revisions. Runtime and bootstrap also invoke the implemented `SchemaRegistry.create_all` path; operators must not assume the container entrypoint runs migrations automatically.
- Entry points: [src/aila/storage/database.py](../src/aila/storage/database.py), [src/aila/storage/secrets.py](../src/aila/storage/secrets.py), [src/aila/platform/services/evidence_store.py](../src/aila/platform/services/evidence_store.py), and [src/aila/storage/report_store.py](../src/aila/storage/report_store.py).

### Workers and external services

Queue-specific ARQ processes import module task declarations and execute against the same PostgreSQL, Redis, and shared files. `audit_mcp` and `android_mcp` have HTTP defaults; REA and `reverser_belt` are stdio children per AILA process by default, with remote MCP HTTP configurable. LLM, advisory, ICUHUB, SSH, sandbox, target, and notification endpoints are external dependencies, not embedded platform processes. Exact listeners are inventoried in [TOPOLOGY.md](TOPOLOGY.md).

## Quality attributes

| Attribute | Implemented mechanisms |
|---|---|
| Security and isolation | Authenticated routers, role checks, effective-team authorization, ORM team scope, CSRF double-submit checks, token revocation, bounded operation catalogs, confirmation fingerprints, scoped personal grants, and secret redaction. |
| Confidentiality | AES-256-GCM secret records with an external keyring, framed encrypted evidence, HttpOnly refresh and link-transaction cookies, fresh short-lived ICUHUB tokens, and no browser persistence of those tokens. Some pentest evidence can deliberately use a plaintext profile. |
| Durability and recovery | PostgreSQL task and workflow records, optimistic cursor versions, deterministic task ids where required, request/LLM idempotency, session checkpoints, durable outbox replay, orphan reconciliation, and dead-letter handling. |
| Scalability | Independent queue processes, configurable Windows worker counts, one runtime and database engine pool per process, bounded pages and payloads, and lazy frontend chunks. Full Compose starts one container per queue. |
| Observability | Structured logs with correlation ids, health and comprehensive probes, Prometheus metrics, task progress and event streams, module health contributions, and opt-in OpenTelemetry GenAI spans. Exporter and alert infrastructure are operator-supplied. |
| Maintainability | `ModuleProtocol`, automatic discovery, typed contracts, JSON-only task and workflow payloads, shared workflow/task primitives, module-owned persistence, and a single shell page registry. |
| Honest execution | Operation states distinguish proposal, acceptance, completion, denial, failure, and unknown outcome. Tool routing retries infrastructure failures only, not application-level semantic errors. |

## Deployment view

```mermaid
flowchart TB
    subgraph Edge[Browser and optional TLS edge]
        SPA[Vite or static Nginx console]
        Proxy[Nginx API and SSE proxy]
    end
    subgraph App[AILA application zone]
        API[FastAPI process]
        W[Independent ARQ worker processes]
        Stdio[Per-process REA and reverser_belt children]
    end
    subgraph Data[Data and shared-file zone]
        PG[(PostgreSQL)]
        R[(Redis)]
        V[Named volumes or shared host paths]
    end
    subgraph External[External execution and vendor zone]
        MCP[audit-mcp, android-mcp, remote MCP]
        LLM[LLM and vendor APIs]
        SSH[Analyzers, managed systems, and sandboxes]
        Hub[ICUHUB and connector vendors]
    end
    SPA --> API
    Proxy --> API
    API --> PG
    API --> R
    W --> PG
    W --> R
    API --> V
    W --> V
    API --> Stdio
    W --> Stdio
    API --> MCP
    W --> MCP
    API --> LLM
    W --> LLM
    W --> SSH
    API --> Hub
    W --> Hub
```

Deployment shapes in the assets are local development with loopback PostgreSQL/Redis, full Compose with internal-only base listeners, the full development override with host publications, and full Compose plus the static Nginx console overlay. The full Compose frontend is Vite for iteration, not a production static server.

**Current full Compose frontend limitation:** [package.json](../package.json) requires Node `>=22.22.0`, while the frontend service in [docker-compose.full.yml](../infra/utilities/docker-compose.full.yml) uses `node:20-bookworm-slim`. The Compose Vite frontend is therefore not a verified supported runtime until its image is updated and its install/build/startup path is verified. For production, prebuild `frontend/dist`, use the static Nginx console overlay, and scale the Compose `frontend` service to zero. This limitation is specific to the frontend image, not the backend/worker image.

Optional ICUHUB Compose adds a separate API, worker, migration job, and PostgreSQL instance; its overlay explicitly does not certify live integration.

## Failure boundaries

| Failure | Observable boundary and recovery behavior |
|---|---|
| PostgreSQL unavailable | API startup database validation fails. Durable task, session, workflow, and grant operations cannot be presumed successful. Restore database service before reconciling work. |
| Redis unavailable | API startup treats pool initialization as non-fatal, but queue submission fails, revocation checks fail closed, and Redis-backed idempotency/coordination degrades according to its local contract. PostgreSQL event replay can continue by polling where implemented. |
| Worker absent or stopped | Queued records remain visible but do not execute. Health reports missing workers. Start the exact required queue and reconcile task, cursor, and ARQ state rather than assuming one status field is authoritative. |
| Worker crash | ARQ job state, `TaskRecord`, and workflow cursor can diverge. Worker sweeps reap stale work, reserved terminal cursors are reaped when no active task remains, and same-job recovery is used where supported. External side effects still require domain-specific reconciliation. |
| LLM or MCP unavailable | The affected turn or tool call fails or reroutes only across eligible instances. The rest of the API remains independent. ToolRouter disables a catalog instance after repeated infrastructure failures; semantic tool errors are returned, not retried elsewhere. |
| Shared volume missing | Ingestion, attachment, report, evidence, or local MCP operations fail at their file boundary. A database pointer alone does not prove the bytes are available. |
| ICUHUB or connector vendor unavailable | Direct browser operations report no confirmed change. Personal grant invalidation removes exact-grant sessions and metadata; schedules requiring an invalid grant are disabled with a reason. Unknown write outcomes require reconciliation, not blind replay. |
| Console or Nginx unavailable | Durable API and worker execution is unaffected. Restore the static/development serving layer and reconnect SSE from its last event id. |

For concrete contracts and recovery entry points, continue to [LLD.md](LLD.md). For payload movement and secret classification, see [DATA_FLOW.md](DATA_FLOW.md).
