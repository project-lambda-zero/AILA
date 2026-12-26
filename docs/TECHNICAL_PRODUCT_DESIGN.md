# AILA Technical Product Design

[Documentation index](README.md) | [HLD](HLD.md) | [LLD](LLD.md) | [Data flow](DATA_FLOW.md) | [Communication matrix](COMMATRIX.md)

## 1. Purpose and current scope

AILA is a team-scoped security operations console that combines durable chat, background workflows, evidence and report management, and specialist modules in one React shell backed by FastAPI, PostgreSQL, Redis, and queue-specific workers.

This document describes behavior present on the current `dev` source line. It does not promote designs, proposals, or optional integrations into generally available capabilities. PostgreSQL is a baseline prerequisite. Redis and the appropriate workers are prerequisites for background execution. Configured model credentials are required for LLM-backed behavior. SSH analyzers, MCP servers, native pentest runtimes, sandbox infrastructure, and ICUHUB add their own prerequisites.

The product has five production module surfaces: vulnerability management, vulnerability research (VR), malware analysis, DFIR, and Agent Endpoint Tests with live pentest campaigns. `hello_world` is a backend contract reference. `_template` is an excluded authoring scaffold, not a discovered product module.

## 2. Users and responsibilities

Authentication roles and research responsibilities are different dimensions. A researcher still acts as a `reader`, `operator`, or `admin` at the API boundary.

| Persona | Current responsibilities | Authority and limits |
|---|---|---|
| Researcher | Create workspaces, projects, targets, and investigations; inspect evidence, findings, reports, and X-Ray timelines; steer VR, malware, or forensics work; review pentest observations and campaign evidence. | Requires the role and team access demanded by each route. Model output and detector hits remain claims to verify, not authoritative findings. |
| Operator | Run scans and investigations, submit chat turns, invoke confirmed operations, manage attachments and reports, monitor tasks, and control work that the route exposes to operators. | Non-read chat operations default to `operator`. Team scope applies to modules, tasks, chat, and live events. External side effects are not exactly once. |
| Administrator | Administer users, API keys, OIDC, platform configuration, integrations, health, audit views, and operational controls exposed to admins. | Team-scoped administration does not imply platform-wide visibility. |
| God-tier administrator | An admin with no home team who administers teams, cross-team views, global configuration, reconciliation, dead letters, and the deployment-wide ICUHUB client. | Selecting an effective team does not remove permanent platform-admin privilege. This is the only cross-team administrative persona. |
| Reader | Read authorized console data and own chat sessions where the route permits it. | Cannot invoke operations whose required role is `operator` or `admin`; no implicit access to team-less or other-team data. |

## 3. Current product surfaces

```mermaid
flowchart LR
    Auth[Authentication and team scope] --> Shell[Workstream shell]
    Shell --> Chat[Chat and specialist branches]
    Shell --> Pages[Module pages and wizards]
    Shell --> Admin[Admin pages]
    Shell --> Settings[User settings]
    Settings --> Connectors[ICUHUB account and connectors]
    Chat --> XRay[VR and malware X-Ray]
    Pages --> Evidence[Findings, evidence, reports, and exports]
    Admin --> Ops[Tasks, health, audit, config, and cost]
```

### 3.1 Shell, workstreams, and navigation

- The shell presents per-user workstream tabs. Each workstream retains a module, title, draft, optional chat session, optional bound investigation, and exactly one focused surface: chat, page, or specialist.
- Workstream layout and drafts are stored in browser local storage under a user-specific key. They are not server-synchronized collaboration objects. Chat messages, turns, investigations, tasks, and module records are server-persisted separately.
- History API deep links carry module, page, section, entity, workstream, thread, specialist, and branch state in query parameters. Unknown module/page combinations render a not-found page; entity-specific routes validate their entity identifiers.
- Module pages come from one shell registry, either configured data pages or bespoke components. Wizards handle target upload, project intake, automation, and scheduled reports. There are no module-owned frontend applications.
- Notifications, command palette, theme selection, responsive navigation, page windows, and admin rails share the authenticated shell and its effective team generation.

### 3.2 Chat and specialist work

The chat surface uses `assistant-ui` over AILA's durable session API.

1. A user creates, renames, archives, deletes, or exports a session and pages through message history.
2. Document attachments are uploaded as multipart data, parsed asynchronously, and polled until `ready` or `failed`. Only ready staged document attachments can be sent; duplicate attachments in one message are rejected.
3. Message submission uses an `Idempotency-Key` and returns HTTP 202 with a durable turn. Submission acceptance is not assistant completion.
4. The `sessions` worker executes the turn. The browser observes turn state and a replayable session event stream rather than treating the POST response as the final answer.
5. Stop requests cancel the active turn with optional attempt fencing. Provider questions support answer, decline, or cancellation. Active-turn state is visible in the session inventory.
6. Operation results render as reviewable cards. Non-read or secure operations first produce a proposal; the user confirms with any required secret inputs or rejects the action. `accepted`, `pending_approval`, and `awaiting_confirmation` are not completion.
7. VR and malware specialist surfaces address an investigation branch and its own messages. X-Ray provides the investigation cockpit and evidence timeline. These specialist conversations are not the same persistence model as general chat sessions.

### 3.3 Settings and administration

Settings contains Profile, Sessions, Connectors, Appearance, and, for god-tier admins, Administration.

- Profile shows identity, role, and authorized team choices. The selected effective team applies to modules, chat, tasks, and live event streams.
- Sessions links to session management and provides sign-out. Appearance applies a local console theme.
- Administration opens the platform onboarding capability wizard. The wider admin rail covers access, operations, platform data, cost, configuration, and audit.
- `/metrics` is exposed for Prometheus scraping. Health distinguishes component states; `/health` can return HTTP 200 while its body reports degraded or unhealthy. Log aggregation, alerting, and trace export remain operator-supplied.

### 3.4 ICUHUB

ICUHUB is an optional, separately deployed credential and connector service. The combined AILA and ICUHUB deployment assets are not live-certified.

- A god-tier admin configures one deployment client. Its secret is stored in AILA SecretStore and only a secret reference is kept in configuration.
- Account sign-in, signup, verification, recovery, and consent UI appears inside AILA Settings, but account credentials and email capabilities are posted directly from the browser to ICUHUB.
- AILA starts authorization with state, nonce, and S256 PKCE in an encrypted ten-minute transaction cookie. The callback validates the existing AILA session and transaction, exchanges the code, stores grant and nonsecret metadata, clears the transaction cookie, and redirects to Settings.
- Public catalogs and manifests are fetched without credentials. Connection and credential calls use a fresh AILA-issued, grant-bound browser token with a validated lifetime of 1 to 300 seconds. Tokens are not stored in browser storage or query caches.
- Inline vendor secrets go directly from browser to ICUHUB. AILA persists grants, selected connections, and nonsecret metadata, not those vendor secret values.
- New simple connections default to all non-destructive operations with destructive execution disabled. Creation is followed by health validation and an explicit full-consent selection. Rotation, pause/resume, operation updates, resync, deletion, revocation, and vendor OAuth are separate explicit actions.

## 4. Module use cases

| Surface | Supported current use cases | Important boundary |
|---|---|---|
| Vulnerability management | SSH inventory, supported distro advisory matching, NVD/EPSS/KEV enrichment, risk scoring, findings, CVE explanation, reports, scheduled scans, remediation status, network views. | Package/advisory analysis is not exploit execution or proof of exploitability. Inventory needs enabled distro profiles and reachable registered systems. |
| Vulnerability research | Workspace/target setup, source and binary research, multi-specialist investigations, variant and patch analysis, fuzz campaign records, PoC development, findings, disclosures, verification, and reports. | Canonical execution uses HTTP-created projects/investigations and workers. PoC execution requires isolation; fuzzing requires a dedicated remote workstation. Disclosure rendering is not a vendor communications system. |
| Malware analysis | Target ingestion, static triage, unpacking and configuration extraction when discovered, full multi-persona analysis, observations, findings, families, patterns, playbooks, and reports. | Static-analysis scope only: no CVE pipeline, fuzz campaigns, disclosure submission, MASVS reconciliation, or PoC execution pipeline. |
| DFIR | Project intake, analyzer readiness, evidence and artifact review, disk/memory/network/log/binary lanes, freeflow investigation, examiner panel, leads, timeline, suppressions, and writeups. | Evidence and tools live on configured analyzer machines unless explicitly retrieved. Raw-directory intake is intake-only, not a full analysis pipeline. |
| Agent Endpoint Tests | Configure target profiles, execute native AI assessments with separately provisioned PyRIT, Garak, or Promptfoo runtimes, inspect turns and probe aggregates, and export results. | Native frameworks are not installed in AILA's main interpreter. A detector hit is evidence, not a confirmed vulnerability; a non-hit is not safety proof. |
| Live pentest campaigns | Scope and budget admission, planner proposals, approvals, fenced remote OCI execution, observations, findings/evidence, traffic, OAST correlation, notifications, SIEM export, and campaign exports. | The fixed action catalog is not arbitrary planner shell. Approved remote sandbox infrastructure is required; the pinned image is ARM64-only and broad live retry/cancellation coverage remains unverified. |

## 5. Functional requirements

These are acceptance requirements for the current product contract, not future commitments.

| ID | Requirement |
|---|---|
| FR-01 | Authenticate local or OIDC users and API keys, reject inactive identities, and enforce `reader`, `operator`, and `admin` route requirements. |
| FR-02 | Resolve home and effective team membership on every scoped request; deny unauthorized overrides and team-less non-admin global visibility. |
| FR-03 | Restore browser sessions through the HttpOnly refresh cookie, share concurrent renewal, require CSRF on cookie-authenticated mutations, and revoke access and refresh state on logout. |
| FR-04 | Preserve per-user workstream surfaces and drafts locally while keeping durable sessions, turns, tasks, and domain records on the server. |
| FR-05 | Support session list, history pagination, create, rename, archive, delete, transcript export, document attachment staging, and ready-state validation. |
| FR-06 | Accept each chat turn once per scoped idempotency key, return durable 202 state, and expose queued, running, waiting, cancelling, and terminal states. |
| FR-07 | Permit turn cancellation and provider-question answer/decline/cancel without confusing submission abort with server-side cancellation. |
| FR-08 | Catalog only classified operations; validate arguments, enforce role and grant requirements, and require confirmation for every non-read or secure operation. |
| FR-09 | Render registered pages and valid deep links, reject unknown routes visibly, and open module records in their configured detail, wizard, or X-Ray surface. |
| FR-10 | Execute module workflows on their declared worker tracks, persist state and artifacts, and expose truthful queued, running, paused, failed, and terminal status. |
| FR-11 | Keep evidence, observations, model claims, verification results, and reports distinguishable; do not convert a tool or detector result directly into confirmed impact. |
| FR-12 | Deliver scoped global notifications and status invalidations over SSE and reconcile missed global events by refetching server state. |
| FR-13 | Provide ordered replay for session and live-campaign event streams with cursor validation and explicit resynchronization when replay cannot continue. |
| FR-14 | Provide profile, team selection, sign-out, theme, onboarding, and optional ICUHUB connector management through Settings. |
| FR-15 | Bind every ICUHUB operation to the exact user, effective team, grant generation, scope, and approved connection policy; clear submitted secret drafts. |
| FR-16 | Expose administration for authorized users, teams, configuration, systems, tasks, dead letters, reconciliation, health, audit, cost, prompts, MCP, and automation. |
| FR-17 | Evaluate due automation schedules with durable occurrence identity, latest-only coalescing, principal/grant checks, and explicit reconciliation for ambiguous submission. |
| FR-18 | Persist task, audit, LLM cost/log, report, and module evidence records with their owner/team lineage and authorized read paths. |

## 6. Nonfunctional requirements

| ID | Area | Current contract |
|---|---|---|
| NFR-01 | Confidentiality | Use in-memory browser access tokens; HttpOnly refresh and transaction cookies; double-submit CSRF; Argon2id password hashes; bcrypt API-key hashes; AES-256-GCM SecretStore values; redaction of secret-like configuration. |
| NFR-02 | Authorization | Apply server-side role, team, ownership, and god-tier checks. Browser hiding is not the security boundary. Personal writes can bind transaction-local user/team identity for database enforcement. |
| NFR-03 | Egress control | Treat LLM prompts, advisory requests, SSH commands, connector operations, sandbox actions, notifications, and SIEM records as external communication. Apply configured endpoints, scopes, manifests, allowlists, and secrets policy rather than planner-selected authority. |
| NFR-04 | Auditability | Preserve audit records, hash-chained platform journal entries, task history, domain event lineage, raw evidence references, and cost records. Export or detection markers alone do not prove target receipt. |
| NFR-05 | Durability | Use PostgreSQL transactions and constraints for system of record state, deterministic task identity, optimistic workflow cursor versions, durable transitions/checkpoints, and session/outbox rows. Redis is required for enqueue and is not replaced by in-process execution. |
| NFR-06 | Backpressure | Bound global SSE queues per tab, replay-stream buffers, SIEM lanes, response bodies, document inputs, and selected observable previews. Dropped global or SIEM events must be visible through recovery state or health counters. |
| NFR-07 | Availability | Report DB, Redis, worker, and module health honestly. A running API does not imply that any queue has a consumer. OpenTelemetry is opt-in and supplies no exporter by itself. |
| NFR-08 | Accessibility | Use semantic controls, labels, status/alert roles, keyboard-operable dialogs and sheets, focus trapping and restoration, and responsive drawer behavior. These implementations are not a claim of independent WCAG conformance certification. |
| NFR-09 | Performance | Share database engines, reuse the Android MCP HTTP pool, bound query pages and event buffers, batch live-event invalidation, and run one job per worker process by default. Capacity still depends on deployment sizing and external tools. |
| NFR-10 | Safety | Fail closed for missing required grants, disallowed endpoints, invalid manifests, approval errors/timeouts where configured, and unavailable token-revocation checks. Do not report `pending`, `accepted`, or `unknown` external outcomes as success. |

## 7. Recovery and verification model

### 7.1 Recovery expectations

- ARQ workers use a 3600-second job timeout, three maximum tries, retry enabled, and one concurrent job per process by default. Workflow checkpoints and task/cursor records support recovery; an external action still may have an ambiguous effect.
- Deterministic task IDs and idempotency keys protect submission identity. A lost Redis enqueue response is ambiguous and must be reconciled against the exact job, not blindly resubmitted.
- The global `/events/stream` is not replayable. Its per-tab queue holds 50 events and drops for a slow tab; reconnect invalidates and refetches affected queries.
- Session and campaign event streams use PostgreSQL outbox rows as payload source and Redis only as a wake-up hint. Expired cursors and slow consumers receive explicit resync behavior.
- `backup-db` and `restore-db` invoke PostgreSQL custom-format dump/restore with 300- and 600-second subprocess timeouts. Operators must provide the binaries, schedule backups, retention, WAL archiving if needed, and restore drills. There is no built-in backup scheduler.
- After worker or API restart, inspect TaskRecord status, workflow cursor, and ARQ in-progress state together. Operators must start every required queue after configuration or code changes.

### 7.2 Acceptance layers

| Layer | Required evidence |
|---|---|
| Static and build | `make check`, frontend lint, workspace type-check, and the production shell build complete without errors. |
| Backend behavior | Run focused pytest tests for changed routes/services plus the default suite excluding explicitly live E2E files. Use an isolated PostgreSQL test database. |
| Frontend behavior | Run focused Vitest/Testing Library tests and the shell suite for changed chat, auth, navigation, settings, or connector behavior. |
| Contract acceptance | For each affected FR/NFR, verify the HTTP status and persisted state, not only a rendered success message. Include unauthorized team/role cases and idempotent replay where applicable. |
| Failure acceptance | Exercise timeout, disconnect, Redis ambiguity, worker restart, approval denial, and malformed upstream payload paths relevant to the change. Assert that pending or unknown is not shown as complete. |
| Live acceptance | Run E2E tests only with explicitly provisioned SSH systems, DB/Redis, advisory services, models, MCP tools, and sandbox targets. Record external prerequisites and evidence. |
| Recovery acceptance | Demonstrate resume or truthful terminal state after interruption and, for backup changes, perform an actual dump and restore into an isolated database. |

Example commands are documented in [TEST_GUIDE.md](TEST_GUIDE.md) and [QUICKSTART.md](QUICKSTART.md). Current main CI runs static/backend audit and frontend typecheck/build gates; it does not run pytest or Vitest. A green CI run therefore is not, by itself, behavioral acceptance.

## 8. Operational limits and out-of-scope behavior

- PostgreSQL is the only supported database. Task submission fails without Redis; there is no synchronous in-process queue fallback.
- The full stack defines ten tracks: `default`, `vr`, `vulnerability`, `forensics`, `malware`, `pentest`, `pentest_runtime`, `forensics_readiness`, `reporting`, and `sessions`. Work on an unstarted track remains queued. The Linux launcher currently omits VR and malware workers.
- The Vite development client calls the API at the current hostname on port 8000 without a Vite proxy. Static production serving uses the Nginx console overlay; frontend and API deployment must match that origin model.
- Browser workstreams are local preferences, not multi-device state. General global SSE is lossy under overflow/disconnect and recovers by refetch; only designated outbox streams provide ordered replay.
- No generic exactly-once guarantee exists for SSH, MCP, LLM, connector, target, notification, SIEM, or sandbox side effects. Consumers must use outcome state, lineage, and reconciliation.
- The platform does not provide built-in multi-region failover, log aggregation, alerting, trace export, backup scheduling, WAL management, or retention for every artifact class.
- Vulnerability matching does not confirm exploitation. Malware does not execute a PoC pipeline. Raw DFIR directories do not trigger full analysis. AI detector results do not establish safety or vulnerability truth.
- VR/malware generic runtime validation is not the canonical investigation execution path. MCP tools, worker containers, and remote analyzers must share the required target/evidence filesystem visibility.
- Live pentest excludes arbitrary planner shell and public OAST defaults. OAST callbacks are corroborating observations, not findings by themselves. SIEM export does not prove downstream indexing.
- ICUHUB does not turn AILA into a vendor-secret store. Account and credential secrets use direct browser-to-ICUHUB paths; grant revocation or identity/team change cancels dependent work rather than migrating it to another identity.
- `hello_world` and `_template` are not end-user product surfaces. No roadmap item or excluded scaffold behavior is part of the current acceptance baseline.

## 9. Related contracts

- [Security model](SECURITY_MODEL.md) and [Data protection](DATA_PROTECTION.md)
- [Chat operations](CHAT_OPERATIONS.md) and [SSE guide](SSE_GUIDE.md)
- [Task queue operations](TASK_QUEUE_OPS.md) and [Workflow guide](WORKFLOW_GUIDE.md)
- [MCP arsenal](MCP_ARSENAL.md) and [ICUHUB onboarding](ICUHUB_SELF_SERVICE_ONBOARDING.md)
- [DFIR guide](forensics/README.md), [VR frontend](vr/08_FRONTEND_UX.md), and [pentest guide](pentest/README.md)
- [Deployment](DEPLOYMENT.md), [Configuration](CONFIG_REGISTRY.md), and [Environment variables](ENV_VARS.md)
