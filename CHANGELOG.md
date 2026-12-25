# Changelog

All notable changes to AILA are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Recent releases appear below. Older releases are preserved in the [changelog archive index](docs/changelog/README.md).

## Release archives

The archives are contiguous and ordered newest to oldest.

- [0.6.149 through 0.6.127](docs/changelog/0.6.149-to-0.6.127.md)
- [0.6.126 through 0.6.101](docs/changelog/0.6.126-to-0.6.101.md)
- [0.6.100 through 0.6.48](docs/changelog/0.6.100-to-0.6.48.md)
- [0.6.47 through 0.6.3](docs/changelog/0.6.47-to-0.6.3.md)
- [0.6.2 through 0.5.40](docs/changelog/0.6.2-to-0.5.40.md)
- [0.5.39 through 0.5.31](docs/changelog/0.5.39-to-0.5.31.md)
- [0.5.30 through 0.5.17](docs/changelog/0.5.30-to-0.5.17.md)
- [0.5.16 through 0.5.5](docs/changelog/0.5.16-to-0.5.5.md)
- [0.5.4 through 0.3.19](docs/changelog/0.5.4-to-0.3.19.md)
- [0.3.18 through 0.3.2](docs/changelog/0.3.18-to-0.3.2.md)
- [0.3.1](docs/changelog/0.3.1.md)
- [0.3.0, part 1 of 7](docs/changelog/0.3.0-part-1-of-7.md)
- [0.3.0, part 2 of 7](docs/changelog/0.3.0-part-2-of-7.md)
- [0.3.0, part 3 of 7](docs/changelog/0.3.0-part-3-of-7.md)
- [0.3.0, part 4 of 7](docs/changelog/0.3.0-part-4-of-7.md)
- [0.3.0, part 5 of 7](docs/changelog/0.3.0-part-5-of-7.md)
- [0.3.0, part 6 of 7](docs/changelog/0.3.0-part-6-of-7.md)
- [0.3.0, part 7 of 7](docs/changelog/0.3.0-part-7-of-7.md)
- [0.2.1 through 0.1.0](docs/changelog/0.2.1-to-0.1.0.md)

---

## [0.6.173] - 2026-12-25 -- Usability, reliability, and simple integrations

### Added

- Every ICUHUB connector now uses Test integration to run its real health check before saving. Healthy and degraded connections are saved with automatically created and attached credentials; failures save nothing and can be corrected and retried without duplicates.
- Settings Connectors shows saved credential names and timestamps only. Pentest live settings provide team-scoped credential creation, rotation, and guarded deletion, including rejection while a credential is referenced.
- Pentest endpoint onboarding, live campaigns, and traffic rewrites accept inline write-only values or saved credentials selected by name. Users no longer enter secret references, stored IDs, handles, or scope-and-key strings.
- Settings uses the available viewport with readable tabs and wrapping connector actions. The left rail exposes active locations and retained workstream pages through Open pages while preserving the complete page catalog.
- Pentest application images bootstrap isolated Garak and PyRIT environments plus the pinned Promptfoo runner, with an image smoke check for all three engines.
- Operator workflows now cover system CSV import, team membership, cost estimates, LiteLLM migration, VR projects and disclosures, patch attempts, retrieval evaluation, journal replay, task and finding histories, VR evidence graphs, secondary targets, and PDF reports.
- VR X-Ray displays stored or outcome PoC source, documented skip reasons, and a clickable complete keymap shared with Malware X-Ray.

### Changed

- Chat questions and ordinary tool calls use structured fields rather than raw JSON. Accepted sends clear the controlled composer immediately without erasing newer text.
- ICUHUB deployment defaults enable local sign-in and registration for loopback use while leaving Keycloak/enterprise SSO configurable. No email delivery is claimed without SMTP.
- Pentest results emphasize human-readable attack and detector names, engine metadata, scoring, evidence, and same-assessment retry. Campaign search uses server-side filters and totals, details expose the canonical scope, and creation fields explain authorization, capabilities, and budget semantics.

### Fixed

- JSON API clients reject HTML and malformed response shapes before rendering. Module and admin pages preserve the shell with named retryable errors instead of blank views or false empty records.
- Page windows reserve the active navigation width, workstream actions no longer overlap, mobile Settings tabs remain separated, and keyboard users receive skip navigation, required-field semantics, and accessible overflow controls.
- Campaign creation has five guided stages and a secret-safe final review. Live settings alerts, dense analyst tables, DFIR evidence, rendered reports, and X-Ray drawers expose readable controls without removing existing operations.
- Keycloak-backed full consent starts with offered active connections selected, enterprise null-CSRF responses are accepted without weakening local CSRF checks, and deliberate deselection still disables approval.
- ICUHUB migration 0018 corrects browser-session CSRF return types so successful local authentication can issue, look up, and rotate browser sessions.
- Question continuation validates the persisted answer contract directly, preventing valid selected, freeform, and declined answers from failing as malformed.
- New campaigns retain the backend's 1 GiB default traffic budget instead of overriding it with legacy-unlimited zero.
- Connector write access is enabled only for connectors with actual write operations. Failed tests do not start authorization or report success, and degraded tests show their warnings.
- Jira Data Center setup exposes the loopback-only plaintext HTTP opt-in while preserving its safe false default and server-side egress guard.
- Production campaign pages no longer crash during AG Grid initialization because of a circular vendor and feature chunk dependency.
- Endpoint validation and execution retain target, profile, team, snapshot, and task identity checks across retries and stale-worker completion paths.

### Upgrade notes

- Deploy ICUHUB 0.0.8 and apply ICUHUB migration 0018 through its existing migration path; no AILA schema migration is included. Rebuild the frontend and restart backend and worker processes.
- Production browser verification used all 22 real connector manifests and isolated HTTP transports. No live vendor certification was performed.

## [0.6.172] - 2026-12-21 -- Restore ICUHUB settings availability

### Fixed

- Settings Connectors now remains available to signed-in users while team-scope resolution is pending or unavailable, using the current session scope until the canonical selector is ready. Personal ICUHUB accounts, connections, and management controls are no longer hidden by a team-scope loading or failure state.

### Upgrade notes

- No database migration is required. Rebuild and deploy the frontend to restore connector settings.

## [0.6.171] - 2026-12-21 -- Universal ICUHUB execution and canonical team scope

### Added

- Every module and objective or specialist chat can use the existing personal, manifest-driven ICUHUB gateway, with exact user, grant, and effective-team identity propagated through direct execution, queued roots, and nested continuations.
- VR and malware can ingest GitHub, GitLab, Bitbucket Cloud, and generic-Git sources through grant-selected ICUHUB connections, including bounded archive uploads, optional default refs, and patched build-from-source inputs.
- Platform admins and authorized team members can select a global execution scope from Settings Profile. The scope applies to modules, chat sessions, tasks, API requests, and live event streams.
- Cross-repository HTTP coverage exercises the real ICUHUB OAuth, discovery, manifest, MCP call, and source archive contracts for Bitbucket Cloud and GitLab through the real AILA client and gateway.

### Changed

- Authentication now resolves current database role, home team, effective team, and platform-admin privilege independently. API keys retain fixed scope, deleted teams fail closed, and queued personal work revalidates authorization before execution.
- Chat sessions and SSE streams use exact effective-team isolation. Legacy sessions with unknown historical scope remain preserved in a nonselectable quarantine rather than being assigned to a current team.
- Source connection choices are bound to the active session, team, grant, and grant generation. Connection mutations invalidate stale choices immediately.
- Deployment pins ICUHUB and audit-mcp to reviewed revisions and shares VR and malware source staging volumes with audit-mcp.

### Fixed

- Source ingestion failures expose durable retry or re-enqueue state instead of leaving untracked pending work, duplicate targets, or taskless running investigations. Commit failures remove only unpublished source generations.
- Cached vulnerability explanations, LLM logs, audit seals, user and API-key administration, OIDC provider management, and VR eval gates now enforce canonical platform and team authorization.
- Existing home-less platform administrators can authenticate through OIDC and use both unselected and selected-team execution.
- VR SAST and template re-enqueue roots retain the caller's exact personal ICUHUB grant without granting credentials to API-key or system identities.

### Upgrade notes

- Run `alembic upgrade head` for migration `184_session_team_scope`. Existing sessions are preserved under the nonselectable `__legacy_scope_unknown__` scope; recovering one requires a separate audited reassignment to a known team.
- Deploy ICUHUB revision `d4cf72c87e6894435a135b06c7bed22c2940d0f8` and audit-mcp revision `14bb8dd5d4d11b1b891ff8af707daad2f1c0d127`, or explicitly reviewed overrides. Apply the Compose staging-volume changes, rebuild the frontend, and restart backend and worker processes.
- Bitbucket Cloud and GitLab contract verification used the real public application and offline vendor responses. No live vendor certification was performed.

## [0.6.170] - 2026-12-21 -- Security and console issue corrections

### Added

- VR now exposes a paginated global fuzz-proposal queue with investigation, target, and status filters.
- Invalid console and investigation links now render an explicit Page Not Found surface with a return action.
- Secondary admin table columns can yield space at 1280px while identity, state, and primary values remain visible.

### Changed

- API-key and audit projections resolve creator and actor usernames in batched queries, and audit actions and timestamps use consistent human-readable formatting.
- Configuration responses label stored secret references without exposing their identifiers; update payloads and stored values remain unchanged.
- Expanded desktop navigation remains open after module and page selection, while compact navigation still closes and restores focus.

### Fixed

- Dissect analyzer commands quote caller-controlled evidence and query arguments for POSIX and Windows shells and reject invalid input before SSH execution.
- Every declared API rate limit now wraps the endpoint registered by FastAPI, with a static guard preventing decorator-order regressions.
- Team-less non-admin principals now fail closed instead of receiving unscoped team context; god-tier and team-scoped behavior remains intact.
- Patch differ routes ranked function changes through the configured reverser bridge instead of an undefined attribute.

### Upgrade notes

- No database migration is required. Apply the backend update and rebuild the frontend to receive all corrections.

## [0.6.169] - 2026-12-21 -- Console usability, TLS controls, and dependency hygiene

### Added

- Pentest targets and campaigns now support private CA bundles and explicit insecure TLS, with policy state propagated to sandbox, browser, and tool execution and recorded in raw results and finding observations. Verification remains enabled by default.
- Objective chat sessions now support persistent rename, archive, unarchive, delete, export, and owner-scoped refresh-session revocation.
- God-tier operators can select an explicit team scope for Pentest settings and requests.
- Connector creation now uses a keyed three-step wizard with product-specific help, inline validation, and isolated secrets and configuration.

### Changed

- Console URLs now preserve module, workstream, thread, specialist, entity, and branch context across reloads and browser history. Invalid page and investigation links resolve to Docs.
- Chat uses the available window width and live session-message events over the existing per-user event stream instead of polling.
- Settings, global search, administration navigation, data tables, operation pagination, and campaign dialogs have clearer state, navigation, formatting, and keyboard behavior.
- Production console delivery now uses gzip, lazy configured pages, and separate assistant-ui, Markdown, AG Grid, and Monaco chunks.
- Swagger, ReDoc, and OpenAPI remain available through direct authenticated FastAPI handlers.

### Fixed

- ICUHUB consent payloads now use the canonical singular `connection_id` contract.
- Global search includes authorized users, connectors, ICUHUB and DLENS metadata, and team-scoped campaigns.
- Team member counts combine primary and explicit memberships without double-counting, and user lists resolve team names.
- Compact conversation history contains keyboard focus, and short-screen navigation can reach every admin category.

### Removed

- Unused Python, JavaScript, and Rust dependencies and redundant packaging features were removed across the audited projects.

### Upgrade notes

- Run `alembic upgrade head` for migration `183_session_archive`. Rebuild the frontend and deploy the updated console nginx configuration. Existing legacy action-manifest hashes remain unchanged when default TLS fields are absent.

## [0.6.168] - 2026-12-18 -- Unified shadcn frontend

### Changed

- The shell, workstreams, dialogs, settings, connectors, forms, tables, navigation, wizards, operations, administration, and module pages now use stock shadcn/Tailwind components, semantic theme properties, and Lucide icons.
- Compact navigation now uses an accessible Sheet with focus containment and invoker restoration. Workstream and module tabs use readable semantic active-state colors.
- Monaco, AG Grid, XYFlow, SVG visualizations, terminal execution, virtualization, streaming, drafts, operation review, and deep-link behavior remain supported.

### Fixed

- Command palettes expose the actual selected option to assistive technology and preserve keyboard focus across X-Ray layout flows.
- Scrollable knowledge, report, and forensics regions now have keyboard focus paths, and primary-button hover text meets contrast requirements.

### Removed

- Carbon components, icons, theme bridges, compatibility styles, and the unused Sass pipeline have been removed.

### Upgrade notes

- No database migration is required. Rebuild and deploy the frontend.

## [0.6.167] - 2026-12-17 -- Stock chat shell and session navigation

### Added

- Objective and specialist workstream chats now use the stock assistant-ui and shadcn chat shell, with searchable session history and controls to create and switch sessions.
- Chat messages now support Markdown rendering, copying, and smart scrolling that preserves the reader's position during streaming.

### Changed

- Chat composers and session navigation now adapt to desktop and mobile window sizes.
- Streaming responses, idempotent message retries, durable composer drafts, and operation launching remain supported in the new chat shell.

### Removed

- Unsupported chat controls are no longer shown.

## [0.6.166] - 2026-12-17 -- Reusable credential selection

### Added

- Connection forms now provide a credential dropdown scoped to the operator and active consumer grant, with human-readable existing credentials and named inline secret creation for each manifest-declared secret field.
- Jira Cloud forms now honor conditional manifest requirements so access token, API token, and client secret inputs follow the selected authentication method.

### Changed

- Secret controls now use the manifest field label instead of the generic `SecretRef` schema title.
- Existing credential selection sends only a server-issued credential ID. ICUHUB atomically re-encrypts the value under the target connection and field binding. Raw secret values and `SecretRef` objects are not retained in React state, TanStack Query, cookies, or browser storage.

### Upgrade notes

- No AILA or ICUHUB database migration is required. Rebuild the frontend and deploy ICUHUB 0.0.7 before using reusable credential selection.

## [0.6.165] - 2026-12-17 -- Tool-loop compatibility and bounded history

### Fixed

- Structured calls with tools now omit provider `response_format` throughout the tool loop, preserving tool availability while local schema validation remains in force.
- ICUHUB MCP authorization now requests `connections:read` alongside operation and action execution scopes, enabling grant-selected connection reads and discovery.
- Tool results passed into later model rounds are bounded by the configured history budget, preventing oversized vendor payloads from flooding tool history while retaining useful result metadata.
- Only ready tool outcomes qualify for ready-only short-answer confidence handling; pending and unknown outcomes remain rejected.

### Upgrade notes

- No AILA database migration or frontend production change is required. Restart the backend and workers. Upgrade ICUHUB to 0.0.6 and run `python -m icuhub migrate --to head` before starting its API and workers.

## [0.6.164] - 2026-12-16 -- Reliable state, truthful metrics, and reference workstreams

### Added

- Added durable specialist chats, streaming conversation deltas, idempotent message retries, and active-tab double-click/F2 renaming while keeping the objective composer chat-only and the reference header unchanged.
- Added stable campaign SSE resume cursors, bounded notification/report/tag/vulnerability pagination, LLM pricing attribution, and least-privilege ICUHUB personal connection ownership.

### Changed

- Task lists now use `limit`/`offset` with scoped totals and durable output flags; every consumer uses the canonical task envelope.
- Cost history, ROI, run, model, and LLM-log totals preserve configured pricing and recorded positive legacy spend separately, disclose pricing exclusions, and never render small spend as zero.
- Normal links, accents, and status badges meet text contrast across all themes; UTC timestamps and readable module labels are used consistently.

### Fixed

- Scoped target health through campaign teams, separated dead-letter counts from worker health, prevented heartbeat keys from breaking queue probes, and contained cleanup failures after committed cancellation.
- Rejected out-of-range cron steps on create and update, mapped only NVD 404 responses to local misses, and returned VR grant conflicts before enqueueing work.
- Fixed N+1 database access, concurrent MCP probes, typed PostgreSQL binds, tenant-scoped logins, fail-closed token revocation, phantom-page actions, raw error envelopes, and auxiliary query states that previously masqueraded as zero or clean data.

### Upgrade notes

- Run `make migrate` before restarting the backend and workers so `182_llm_pricing_status` is applied. Historical LLM rows remain unknown rather than being inferred from token counts.
- Rebuild the frontend and reload the console proxy so the CSP/frame-ancestors policy and updated assets are served.

## [0.6.163] - 2026-12-16 -- Chat send and composer correction

### Fixed
- Typed every investigation-context team bind explicitly for PostgreSQL, preventing the untyped-parameter failure that returned 500 during chat sends.
- Removed the composer operation shortcut that created an Operations session and opened an inner catalog window instead of preserving the chat objective.

### Upgrade notes
- No database migration is required. Restart the backend and rebuild the frontend. PostgreSQL bind typing is covered by dialect-level regression tests; no live production request was replayed.

## [0.6.162] - 2026-12-15 -- Exact reference workstreams and flexible transports

### Changed
- Rebuilt the shell, live workstream chat, and VR target overview at the three native 1400x880 reference compositions, including the rounded outer frame, reference typography, tab geometry, transcript cards, and target result domains.
- Updated the pinned ICUHUB runtime to 1ebf31e7aaec2d85b8db805551cf2dbe5789808f.

### Fixed
- Restored immediate user messages, visible pending activity, assistant responses, operation review, and reachable specialist steering in workstream chat.
- Enabled explicit loopback HTTP testbed account flows with same-site cookies while retaining Secure cross-site HTTPS behavior, exact-origin CORS, and Origin/CSRF enforcement.
- Added private-CA trust configuration for browser and Python HTTPS clients without disabling certificate or hostname verification.

### Upgrade notes
- No database migration is required. Run `pnpm install` and rebuild the frontend. Rebuild the pinned ICUHUB runtime for HTTP testbed and private-CA support. Chromium verification used a disclosed stateful HTTP fixture and does not certify live backend, SMTP, IdP, container, or vendor behavior.

## [0.6.161] - 2026-12-15 -- Focused visual shell and dynamic integrations

### Added
- Added durable per-user workstream tabs, independent drafts, Carbon AI Chat presentation, resizable navigation, and a single focused chat, page, wizard, or specialist surface.
- Added immediate browsing of live ICUHUB connector summaries and manifest-driven configuration forms before account authorization.
- Restored target identity, execution phases, and result-domain navigation into the intact X-Ray surfaces.

### Changed
- Applied the recovered Midnight Cloud 8 visual system through shared shell, module, form, settings, and widget surfaces without replacing the existing palette or typography.
- Moved account signup and signin behind an explicit Connect or Reauthorize action. Static catalog metadata is publicly readable; personal connections, credentials, and execution remain grant-protected.
- Updated the pinned ICUHUB runtime to 2517efedb3fc7b43880e35a7079e009321e7edb5.

### Fixed
- Removed overlapping page windows, duplicate focused-window footers, stacked header rows, default visible widgets, decorative layout controls, and agent-authored pane orchestration.
- Fixed command-palette opening, compact Settings focus restoration, widget geometry, and catalog layout on compact screens.
- Preserved direct lists, settings, admin role gates, chat operations, browser history, emailed ICUHUB capabilities, and X-Ray workflows.

### Upgrade notes
- No database migration is required. Run `pnpm install` and rebuild the frontend. Rebuild the pinned ICUHUB runtime to enable anonymous static catalog metadata. Chromium verification used a disclosed frontend/network fixture and does not certify live backend, SMTP, IdP, or vendor behavior.

## [0.6.160] - 2026-12-15 -- AILA-rendered ICUHUB account integration

### Added
- Added in-console ICUHUB signup, signin, verification, recovery, password reset, connection-selection consent, and denial flows.
- Added direct credentialed JSON authorization between the AILA console and the exact configured ICUHUB origin, including AILA-targeted email capability links.

### Changed
- Create/link and reauthorization no longer open ICUHUB API-hosted HTML pages. Only an explicitly selected enterprise SSO option leaves the console before the final AILA callback.
- Updated the pinned ICUHUB runtime with bounded JSON account requests, exact-origin CORS, secure cross-origin browser cookies, and consent callbacks restricted by AILA to its own console callback.

### Upgrade notes
- No new AILA or ICUHUB database migration is required. Run the combined upgrade to rebuild the pinned ICUHUB runtime. The direct browser flow requires HTTPS and `SameSite=None; Secure` cookies when AILA and ICUHUB use different origins. Chromium verification used a disclosed frontend and ICUHUB network fixture; it does not certify live SMTP, IdP, container, or vendor behavior.

## [0.6.159] - 2026-12-15 -- Restore the established console interface

### Removed
- Removed the AI-first workstream shell and its replacement navigation, chat, pane, target-overview, and Carbon AI Chat dependencies.

### Fixed
- Restored the established module navigation, windows, direct lists, settings, X-Ray behavior, and console layout without changing backend workflows or stored investigation data.

### Upgrade notes
- No database migration is required. Run `pnpm install` to remove the dependencies used only by the reverted shell, then rebuild the frontend.

## [0.6.158] - 2026-12-15 -- Provider-secret CLI timestamp output

### Fixed
- Fixed `set-provider-secret` and `list-provider-secrets` to emit the stored ISO timestamp directly instead of calling `isoformat()` on a string.

### Upgrade notes
- No database migration or frontend behavior change is required.

## [0.6.157] - 2026-12-15 -- AI-first workstream shell

### Added
- Added per-user persistent workstream tabs with objective titles, bound investigations, restorable drafts, pane history, and explicit new, resume, split, focus, reorder, pin, close, and undo controls.
- Added Carbon AI Chat component-based orchestrator and specialist panes using real module transcripts and branch-targeted steering, plus validated Dante layout directives shared with direct manipulation.
- Added target-level phase and result-domain overviews that use existing stage and investigation data and open the intact X-Ray surfaces.
- Added pointer and keyboard navigation resizing with per-user geometry persistence.

### Changed
- Reorganized the console around the active workstream while preserving every module page, list, form, wizard, settings entry, admin role gate, notification, docs entry, and saved widget layout.
- Navigation now starts minimized and opens the complete existing rail; investigation pins survive drawer closure and reload.
- X-Ray keyboard commands are scoped to the active workstream pane without changing X-Ray layouts or investigation behavior.
- Disabled IBM build telemetry in CI and the full-stack frontend container environment.

### Fixed
- Preserved in-flight chat sends and newer draft edits across workstream switches, rejected unknown specialist branches, and protected pinned panes and edited page forms from agent-directed closure.
- Corrected Carbon chat production chunk ownership so the optimized frontend bootstraps without module initialization failures.

### Upgrade notes
- No database migration is required. Workstream and navigation geometry are stored per user in browser localStorage. Run `pnpm install` to adopt the pinned Carbon chat components, then rebuild the frontend. `IBM_TELEMETRY_DISABLED=true` is required for CI and container installs. Chromium verification used a disclosed frontend-only network fixture and does not certify a live backend, database, IdP, or vendor integration.

## [0.6.156] - 2026-12-14 -- OIDC-optional ICUHUB self-service onboarding

### Added
- Added ICUHUB-hosted local signup, email verification, login, recovery, and opaque browser sessions as independently enabled alternatives to enterprise OIDC.
- Added a management-only bootstrap grant for account linking and an explicit second consent before execution scopes are granted to selected connections.
- Added local-account, SMTP, and enterprise browser OIDC settings to the alternate Compose deployment without changing the AILA-only deployment path.

### Changed
- Updated **Settings > Connectors** to create or link an ICUHUB account and to start full reauthorization after connection creation.
- Corrected ICUHUB OAuth form encoding, code-exchange audience, token renewal, response validation, and reauthorization identity binding.

### Upgrade notes
- No new AILA database migration is required. The pinned ICUHUB runtime adds migrations 0013 and 0014, which the combined installer accepts for subsequent upgrades. Local signup and recovery require operator-configured SMTP. Focused mocked tests and static deployment checks do not certify live SMTP, enterprise IdP, container, or vendor behavior.

## [0.6.155] - 2026-12-14 -- Alternate AILA and ICUHUB deployment

### Added
- Added an opt-in full-stack Compose overlay and ordered installer for AILA plus a pinned ICUHUB API, worker, migration job, and separate PostgreSQL database while preserving the AILA-only deployment path.
- Added distinct ICUHUB runtime and migration database roles, read-only operator secret mounts, fresh and upgrade workflows, non-destructive shutdown, and container health gates.
- Documented required OIDC and HTTPS settings, secret preparation, consumer provisioning, staged legacy migration boundaries, and rollback behavior.

### Fixed
- Aligned AILA's personal ICUHUB OAuth, REST, browser, and MCP scopes with the hub's colon-form authorization contract.

### Upgrade notes
- No new AILA database migration is required. The alternate installer builds ICUHUB from pinned unreleased source and requires operator-held secrets, real OIDC settings, and a shared browser-and-container-reachable HTTPS origin. Static validation and mocked installer tests do not certify upstream CI, container startup, live IdP linking, or vendor behavior.

## [0.6.154] - 2026-12-10 -- Focused agent endpoint testing and restorable results

### Changed
- Reorganized Agent Endpoint Test into a single-column Target, Checks, and Results workflow with stacked endpoint, run, attempt, profile, and conversation lists.
- Replaced raw JSON inputs and result displays with named fields and structured values while retaining JSON as an export and resolved-configuration download format.
- Added restorable browser navigation for workflow stages, selected runs, and expanded attempts, including reload and Back/Forward restoration.

### Upgrade notes
- No database migration is required. Rebuild the frontend to deploy the redesigned endpoint workflow and browser history behavior.

## [0.6.153] - 2026-12-08 -- Universal operation discovery and governed chat execution

### Added
- Added a typed operation catalog that discovers module HTTP routes, runtime actions, direct tools, and live personal MCP operations without per-module chat dispatch or static operation lists, with explicit exclusions and duplicate/coverage diagnostics.
- Added Dante `operation_search`, `operation_describe`, and `operation_invoke` tools plus durable session invocation, revision, confirmation, rejection, and outcome records.
- Added generic schema-driven chat forms, editable proposals, structured task/artifact/error results, multipart upload handoff, authenticated streaming, and browser downloads.
- Added operation metadata to module capability profiles and split vulnerability analysis into explicit analysis, summary, count, findings, and CVE-explanation actions.
- Added masked secure inputs for generic HTTP JSON operations, with salted SHA-256 commitments in durable proposals, plaintext supplied only during confirmation, and no raw-secret persistence in operation records, messages, errors, or logs.
- Added composite credential-import guidance so Dante prepares one-confirmation resource creation and carries any unavoidable returned opaque handles into later proposals without operator copying.

### Changed
- Replaced Dante's fixed proposal types and module-specific chat execution with the bounded generic operation tool loop. New modules inherit chat through their existing HTTP, capability, and tool contracts.
- Bound every confirmation to exact server-stored arguments, schema/policy fingerprint, principal, role, and operation binding. Personal MCP confirmations additionally bind the exact grant and resolved ICUHUB deployment identity.
- Bound inline runtime task execution to the caller's user and team identity and preserved truthful accepted, failed, denied, conflict, and unknown outcomes across HTTP, module, and MCP execution.
- Centralized recursive rejection of undeclared secret arguments while making HTTP catalog exclusion leaf-aware for opaque references and declared `writeOnly` secrets; non-`writeOnly` sensitive leaves remain excluded.
- Generic HTTP POST execution now always forwards the operation-bound idempotency key, independently of middleware idempotency-cache opt-outs, so campaign creation reaches its required route contract.

### Fixed
- Mitmproxy capture now uses the supported `upstream_cert=false` setting instead of the removed `--no-upstream-cert` flag.
- Browser actions now recover extensionless download navigations through the existing scoped, no-redirect request fallback instead of reporting a partial failure after a successful response.
- Live pentest image CI now builds and publishes the intended `linux/arm64` toolchain on an ARM64 runner; smoke probes use current Dalfox and Nuclei contracts, manifests use current scope and capability-budget contracts, and non-root browser artifacts are readable by the evidence collector. FFUF smoke uses only its six target-selected paths.
- Secure-operation responses now redact confirmed values before truncation, identical secure retries retain stable idempotency, and opaque credential-bearing schemas fail closed.
- Composite campaign imports now reject handle collisions and broader credential targets, and idempotent replay or conflict checks complete before any credential mutation.

### Removed
- Removed unused `tiktoken` and `openpyxl` runtime dependencies and the duplicate development-only `httpx` declaration.
- Removed module-specific scan, steering, and vocabulary dispatch from the console chat path and retired the legacy five-proposal execution model. Historical proposals are preserved as inert expired records.

### Upgrade notes
- Apply Alembic migration `181_session_operations`, rebuild the frontend, and restart the backend and workers. Upload arguments persist only file metadata; selected file contents remain in browser memory until the operator confirms delivery.
- Catalog tests and mocked gateway proofs do not constitute live vendor acceptance. Retain separate authorized evidence before certifying personal ICUHUB case creation or other external effects.

## [0.6.152] - 2026-12-08 -- Personal ICUHUB connections and user-scoped execution

### Added
- Added ordinary-user ICUHUB account linking and personal connection management under Settings, with generic full manifests, explicit operation opt-in, direct browser-to-ICUHUB secret submission, and Jira and GitLab vendor OAuth enrollment.
- Added grant-selected per-user MCP access for Dante and the VR, malware, forensics, pentest, and template agent paths, including typed pending approvals and bounded user-authorized source-archive retrieval.
- Added persistent owner, execution-user, and grant identity for personal tasks, continuations, explicit resumes, and automation schedules.

### Changed
- AILA now stores only ICUHUB grant references, nonsecret connection metadata, and its own encrypted deployment client credential. Vendor secrets and refresh tokens are not stored by AILA, and integration calls have no service-account, shared-connection, or platform fallback.
- Personal execution identity now participates in task deduplication. Schedules revalidate their selected grant and disable permanently invalid identities without substituting a newer account link.

### Upgrade notes
- Apply Alembic migrations through `180_icuhub_execution_identity`, configure the ICUHUB deployment client and exact callback URLs, then rebuild the frontend and restart the backend and workers. Historical task identity fields remain null; no owner is inferred automatically.
- Offline tests, mocked vendor responses, and PostgreSQL proofs do not constitute live vendor acceptance. Retain separate authorized live-tenant evidence before certifying Jira or GitLab enrollment, operations, refresh, and revocation.

## [0.6.151] - 2026-12-08 -- Remediated dependency security advisories

### Changed
- Upgraded filelock to 4.3.0 and aligned the pentest image with cryptography 50.0.0, mitmproxy 12.3.1, and SSLyze 7.0.1.
- Raised npm security floors for DOMPurify, Hono's Node server, glob, minimatch, cross-spawn, and ws while preserving strict peer resolution.

### Upgrade notes
- No database migration is required. Rebuild the frontend, promptfoo runner, and pentest images to consume the patched dependency trees.

## [0.6.150] - 2026-12-07 -- Focused operator workflows and actionable runtime diagnostics

### Changed
- Migrated the operator console to Carbon components and simplified agent endpoint testing into focused Target, Checks, and Results stages.
- Reworked campaign findings, evidence, operations, adaptive rules, resources, and settings around readable human context instead of internal identifiers and raw serialized data.

### Fixed
- Excluded observation-only records from actionable campaign findings and restored sealed terminal output when live event previews are unavailable.
- Prevented team-scoped administrators from requesting global queue metadata and corrected retry and readiness gates in live pentest settings.
- Preserved the first actionable stderr or stdout diagnostic for nonzero action exits while retaining sealed output streams.
- Routed reverse-sweep same-job resumes through the task-state reconciler so worker recovery has one liveness authority.

### Upgrade notes
- No database migration is required. Rebuild the frontend and pentest worker images.
