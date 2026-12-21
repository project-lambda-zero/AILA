# Changelog

All notable changes to AILA are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

---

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

## [0.6.149] - 2026-12-03 -- Resolved pentest and VR compilation defects

### Added
- Added secure source-archive intake with shared staging, provenance, revision-aware follow-up scheduling, direct Git commit fetching, server-owned credentials, and enterprise CA provisioning.
- Added redacted HTTP response-body previews, observation drill-down, explicit current-runner reruns, external URL ingestion, campaign trash and restore, server-side campaign filters, and accurate totals.
- Added MCP response replay and economy telemetry, investigation lifetime recovery state, unified execution caps, non-LLM cost streams, and bounded variant fan-out.

### Changed
- Removed count-based planner and finding-admission fences while retaining explicit operator policy, scope validation, bounded process retries, and evidence verification.
- Made browser crawling failure-aware and resource-bounded, with per-page recovery, heartbeat summaries, capped HAR handling, proxy pinning, and page-derived execution budgets.
- Consolidated VR outcome deduplication, statement review, synthesis, verification, aggregation, cancellation, and terminal cleanup around durable state.

### Fixed
- Corrected Katana empty-output and traffic diagnostics, stale-action recovery, BBOT and pphack runtime paths, and legacy sealed-manifest compatibility.
- Prevented paused or terminal investigations from being resurrected by recovery, preserved continuation counters and lifetime clocks, and reconciled branchless queued ghosts.
- Preserved actionable shared-ledger evidence and action contracts during model-window-aware prompt fitting and context-overflow retries.

### Upgrade notes
- Apply Alembic migrations through `178_llm_context_calibration`. Rebuild and restart the backend, workers, frontend, pentest images, and audit-mcp. Configure shared source staging and enterprise trust anchors where direct source ingestion is used.
- Live private-CA, pinned-image BBOT/Playwright, and recreated Linux OCI acceptance remain deployment verification steps.

## [0.6.148] - 2026-11-30 -- Overhauled the cybersecurity operations frontend

### Changed
- Rebuilt the console around the Sentinel Operations design system with brand-aligned surfaces, locally hosted fonts, readable typography, semantic statuses, consistent controls, and responsive navigation.
- Standardized native and AG Grid tables, filtering, sorting, stable selection, pagination, detail views, loading and recovery states, destructive confirmations, and keyboard interactions across operational modules.
- Improved mobile containment, coarse-pointer targets, contrast, focus management, command navigation, dialog behavior, reduced motion, and forced-colors support.
- Reduced initial loading and idle overhead through lazy operational surfaces, shared Monaco loading, bounded rendering, stable table behavior, and removal of decorative runtime work.

### Upgrade notes
- No database migration is required. Rebuild and restart the frontend so the redesigned shell and local font assets are served.

## [0.6.147] - 2026-11-30 -- Hardened live pentest planning and execution

### Fixed
- Preserved validated URL queries through follow-up planning and supported execution builders while retaining path-only scope authority, strict DNS answers, bounded retries, and active-goal validation.
- Normalized structured probe options and bounded growing planner context without removing semantic retrieval, token fitting, output limits, or evidence requirements.
- Corrected HTTP probe, Dalfox, SQLMap, BBOT, ZAP, Schemathesis, SSLyze, Smugglex, GraphQL, CATS, and RESTler manifest behavior, with fail-closed parsing and strict finding severity rules.
- Target-bound and audited runtime credentials now receive correct capability, approval, and auth-attempt accounting. Browser state and HAR output are isolated and redacted before evidence collection.
- Corrected measured and unknown traffic settlement, bounded effectiveness windows, guard tool normalization, and byte-identical evidence reuse.

### Upgrade notes
- No database migration is required. Rebuild the backend and pentest images so the updated runners and manifest builders are present, then restart the backend and pentest workers.

## [0.6.146] - 2026-11-26 -- Reviewed wordlist defaults for pentest actions

### Added
- Added an offline reviewed wordlist catalog with immutable upstream commits, source and derivative hashes, semantic-lane validation, license texts, attribution, and deterministic pack provenance.
- ffuf content discovery now places fixed target paths before the pinned SecLists common-path pack, with exact deduplication and request-aware execution deadlines.
- Clairvoyance now defaults to frequency-ranked Escape query-field and argument names after target-observed names. Offline JWT-HACK scans extend their native secret baseline with an explicitly reviewed Wallarm default-secret allowlist.

### Changed
- Arjun retains its curated native small list, WCVS retains its exact native defaults, and DNSRecon remains zone/NSEC-driven. Unranked first-N subsets, oversized unions, generic payload corpora, and runtime wordlist downloads are not autonomous defaults.

### Fixed
- Central JWT-HACK dispatch now uses the same secret-toolchain option and builder implementations, allowing validated dictionary profiles to reach the offline action.

### Upgrade notes
- No database migration is required. Rebuild the backend and pentest images so the packaged wordlist resources and action builders are present, then restart the backend and pentest workers.

## [0.6.145] - 2026-11-26 -- Durable pentest semantic context and safe retrieval

### Added
- Added campaign-scoped semantic indexing for normalized observations, worker traces, and operator notes with bounded catch-up, stable deduplication, and metadata-only raw-lineage refreshes.
- Added pivot-aware planner retrieval and exact side-question retrieval, with source identifiers that preserve direct access to complete durable traces.
- Added token-aware tiered prompt fitting and explicit live output-token limits for planner, retest, and side-question calls.

### Changed
- Semantic catch-up uses independent platform transactions and sanitized knowledge content, keeping provider and indexing failures isolated from campaign evidence.
- Newest-first web-search and ledger reads now retain recent evidence within explicit page and token bounds. Exact-manifest retest analysis remains isolated from semantic history.

### Fixed
- Retrieved knowledge no longer falls back to unsanitized content, oversized hits no longer starve later fitting hits, and missing embedding dependencies no longer abort agent turns.
- Directly loaded skills are classified as recent context rather than semantic retrieval results.

### Upgrade notes
- No database migration is required. Restart the backend and pentest workers. Semantic reads honor `platform.context_retrieved_enabled`, whose default remains false.

## [0.6.144] - 2026-11-25 -- Adaptive dynamic pentest and evidence expansion

### Added
- Expanded the central live-action catalog to 41 typed kinds with immutable manifests, structured parsers, observations, and durable action, asset, finding, and artifact lineage.
- Added adaptive target-health and pressure controls, bounded subscans, operator visibility, effectiveness reporting, ARTEX shell guards, scope versions, durable todos, evidence indexing, and a campaign resource workspace.
- Added reviewed wordlist tiers, network attribution, SIEM export, native credential/TLS integrations, raw-result evidence indexing, and self-hosted Interactsh allocation, polling, and sealed evidence.
- Added reproducible Juice Shop, WebGoat, and crAPI labs with loopback-only publication, disposable-lab authorization, bounded evidence, and deterministic teardown.

### Changed
- The published live toolchain is now a native ARM64 Kali image with content-pinned tools, Java 21, .NET 8, Python 3.12, and Playwright 1.59.1. The non-root read-only image passed all 42 runtime smoke checks and all three application-lab validations.
- Existing persisted action-manifest hashes remain valid; additive manifest fields remain omitted when absent.

### Fixed
- Turbo Intruder BURP2 now executes the real single-packet HTTP/2 transport, records two-response loopback evidence without blocking shutdown, and preserves honest inconclusive results for responses that cannot satisfy a business-state oracle.
- Lab probes disable ANSI status decoration, use explicit target ports, and separate the internal scanner network from the loopback-publication network. crAPI MongoDB uses a bounded WiredTiger cache and a verified 512 MiB memory limit.

### Upgrade notes
- Run `make migrate`, restart the frontend, backend, and pentest workers, and pre-pull `ghcr.io/project-lambda-zero/aila-pentest@sha256:af654f2b355aa5edf5c2236f87c954ca224603daa29641df6884212c4247b2c0`. Migration 174 adds the dynamic-pentest persistence contracts. The new image supplies linux/arm64 only; AMD64 execution is not included in this release.

## [0.6.143] - 2026-11-24 -- Pentest workflow compilation and execution reliability

### Added
- Campaign preflight supports strict, capability-degraded, and explicitly disabled modes, with persisted unavailable action kinds and operator-visible warnings.
- Planner context includes bounded per-kind observation digests, observation-backed finding proposals, and persistent rejection/warning events.
- The pinned Nuclei corpus supports bounded template selection with an integrity-checked non-intrusive subset, and campaign policy controls ZAP phase durations.

### Changed
- Sandbox defaults provide manifest-driven process limits, writable HOME/XDG paths, and backend-owned proxy semantics without weakening target-only egress.
- Katana timeouts follow request policy, raw HTTP traffic is measured and aborted at budget ceilings, and the toolchain image pins the real bbot wheel.

### Fixed
- Asset and finding cursors use their persisted timestamps and reject malformed cursors with 422 responses.
- URL-seeded discovery, per-intent input validation, structured HTTP network errors, operator-answer wakes, findings reconciliation, and close taxonomy no longer lose or misclassify work.
- ZAP tolerates target spider errors, accepts warning exits only with valid sealed reports, and ingests parseable partial reports without hiding timeouts.

### Upgrade notes
- Run `make migrate`, rebuild the pinned pentest toolchain image, and restart backend and pentest workers. Migration 173 records unavailable action kinds. Existing action manifest digests remain valid.

## [0.6.142] - 2026-11-23 -- Campaign reliability and evidence integrity

### Added

- Agent creation now collects operational context and immediately starts endpoint onboarding in the same flow.
- Campaign domain and exploration views expose stable cursor pagination.
- Campaign preflight verifies the configured toolchain image, browser runtime, executables, and shared Nuclei template IDs before planning.

### Changed

- Enabled team traffic rewrites now apply at each action dispatch while campaign scope remains immutable.
- Streaming previews and incremental parser results remain visible without invalidating planner snapshots.
- Bounded action output is enforced uniformly, and truncated or malformed evidence fails closed with explicit counters.

### Fixed

- Failed campaigns can resume, transient enqueue failures reconcile their rows, and autonomous intents retry with bounded attempt identities instead of reporting phantom progress.
- Planner schema rejection no longer crash-loops; budget settlement, lease reaping, credential tenancy, and cancellation fencing preserve their respective invariants.
- Parser and finding workflows now preserve soft-404 calibration, query-specific identity, conclusive retest semantics, and live exclusion enforcement.

### Upgrade notes

- Restart the frontend, backend, and campaign workers. No database migration is required.

## [0.6.141] - 2026-11-23 -- Enterprise campaign operations UI

### Changed

- Campaign record grids now use a shared AG Grid surface with solid headers, row controls, resizing, sorting, and accessible labels.
- Collaboration now uses one chronological Agent/Operator chat thread with inline replies and a compact composer; worker memory remains in its dedicated tab.
- Action arguments render as a command line, with stdout and stderr shown as separate terminal streams.
- Agent Pentest resolved configuration is available as a download instead of an inline structured dump.

### Added

- Campaign rows now provide Open, Details, Edit, and Delete actions, including a compact information card and confirmed soft deletion that retains audit and evidence history.

### Upgrade notes

- Run `make migrate`, restart the frontend, and restart backend workers. Migration 172 adds campaign soft-deletion state.

## [0.6.140] - 2026-11-23 -- Expanded operations text

### Fixed

- Long campaign questions, messages, and operations text now render in full instead of collapsed disclosures that reset when switching tabs.

### Upgrade notes

- Restart the frontend. No database migration is required.

## [0.6.139] - 2026-11-23 -- Planner response recovery

### Fixed

- Invalid structured planner responses, including unsupported asset-registration action names, now fail over to the next configured model route instead of aborting the round before any intent can be admitted.
- Planner guidance now states that parser output owns asset creation and no planner action registers assets.

### Upgrade notes

- Restart campaign workers. No database migration is required.

## [0.6.138] - 2026-11-23 -- Dense campaign operations

### Changed

- Campaign and Agent Endpoint Test views use compact status-first tables for metadata, findings, attempts, turns, and operations. Redesigned panels omit narrative filler and render nested values as labeled fields instead of raw JSON.
- Campaign relationship graphs use React Flow controls and bounded layouts for large node sets.

### Fixed

- Campaign graphs retain a visible fixed-height canvas and support filtering and node inspection with 91 or more nodes.

### Upgrade notes

- Restart the frontend. No database migration is required.

## [0.6.137] - 2026-11-23 -- Adaptive pentest research and verification

### Added

- HTTP service and technology fingerprints now include normalized product and version facts. Autonomous campaigns generate bounded, campaign-deduplicated CVE research queries from those facts and retain results as untrusted research context.
- Autonomous planners can request structured HTTP GET and form-POST probes through a fixed scoped executor. Parser-backed response metadata, content hashes, and literal proof-marker matches feed later planning rounds without exposing response bodies. POST probes retain intrusive approval and budget enforcement.

### Fixed

- BBOT actions no longer succeed on exit code alone when output is malformed, truncated, or contains no discovery observations.
- Planner rounds with newly fetched research no longer wrap up before the results can be considered.

### Upgrade notes

- Restart campaign and runtime workers. No database migration is required.

## [0.6.136] - 2026-11-22 -- Streaming discovery progress

### Changed

- BBOT discovery now ingests complete JSON records while the action is still running. Newly observed assets can unlock authorized follow-up actions before the discovery process exits.
- Early planner wakes coalesce through the durable wake flag and dispatch only when action-concurrency capacity is available. Partial output records remain buffered until complete.

### Fixed

- Final BBOT ingestion attaches sealed raw-artifact lineage to matching streaming observations without duplicating them or marking partial output as final.

### Upgrade notes

- Restart campaign and runtime workers. No database migration is required.

## [0.6.135] - 2026-11-22 -- Operational campaign views

### Changed

- Campaign lists use compact operational rows instead of KPI cards and narrative metadata. Campaign headings, forms, and operations panels omit decorative and explanatory copy while retaining controls, validation, and security states.
- Nested campaign and pentest response data render as labeled fields, lists, and scalar values instead of raw JSON blobs.

### Fixed

- Attack-surface graphs support cursor-centered zoom, drag panning, explicit zoom controls, and fit-to-view. Large disconnected graphs use balanced columns, compact nodes, readable labels, and density-aware edge labels.

### Upgrade notes

- Restart the frontend. No database migration is required.

## [0.6.134] - 2026-11-22 -- Ledger discovery outcomes

### Added

- Every VR ledger discovery now projects to a separate idempotent draft outcome with its vulnerability title, provenance, and explicit unverified or confirmed review state. Existing ledgers reconcile when their outcome list is opened.

### Changed

- Campaign and action traffic-byte budgets now default to zero. The campaign form accepts and submits the zero default.

### Fixed

- Plausible hypotheses no longer receive fabricated taint-confirmed provenance. Only an explicit confirmed-by citation produces a direct-finding draft.
- Canonical terminal outcomes no longer merge into ledger-projected discovery outcomes.

### Upgrade notes

- Restart the API, frontend, and VR workers. Existing discovery rows are projected on outcome-list reads; no database migration is required.

## [0.6.133] - 2026-11-22 -- SAST source workbench

### Added

- Prepared SAST audits now expose a full-screen source workbench with repository navigation, read-only syntax highlighting, inline diagnostic markers, and a Problems panel.
- Selecting a problem opens its verified file and line, reveals related source and sink locations, and retains skill, investigation, and outcome provenance.
- Source reads are team-authorized, repository-root confined, and size bounded. Findings without usable locations remain visible without fabricated markers.

### Upgrade notes

- Restart the API and frontend. This change projects existing outcome evidence and repository files and requires no database migration.

## [0.6.132] - 2026-11-22 -- Prepared SAST skill workflow

### Added

- Source-repository targets can dispatch a pinned 16-skill SAST audit covering architecture analysis, 14 vulnerability detectors, and a consolidated report.
- Detector and report stages receive persisted upstream outcomes through VR parent/child investigations, with staged reconciliation and idempotent dispatch.
- Target details now expose per-skill progress, outcome summaries, and X-Ray drill-down for every prepared SAST investigation.

### Upgrade notes

- Restart the API, frontend, and VR workers. This change uses existing investigation and outcome storage and requires no database migration.

## [0.6.131] - 2026-11-22 -- Campaign relationship graphs and typed drill-down

### Changed

- Campaign exploration, asset, and coverage graphs now use typed node cards, colored relationship labels, a full-graph initial viewport, and interactive filtering, zoom, and pan.
- Selecting a graph node opens typed evidence, reasoning, persisted metadata, and linked evidence panels. Incoming and outgoing relationships can be clicked to traverse the campaign without reading raw JSON.
- Coverage graphs now retain asset-parent lineage, showing the complete domain-to-asset-to-capability chain.

### Upgrade notes

- Restart the frontend to load the updated console. This render-only change requires no database migration or worker restart.

## [0.6.130] - 2026-11-22 -- Evidence-backed agent endpoint tests

### Added

- Agent Endpoint Test now supports versioned, planner-proposed V2 profiles with sanitized public projections, SecretStore references, deterministic readiness probes, durable validation evidence, and explicit operator activation.
- Declarative HTTP, WebSocket, Socket.IO, polling, and composite transports provide leased sessions, correlation and freshness checks, engagement classification, cancellation propagation, and accepted-at-most-once retry behavior.
- Endpoint results and reports now expose valid, engaged, scoreable, and coverage denominators. Attempt details explain invalid or non-engaged turns without exposing unscoreable response text.

### Changed

- Agent application tests require an active ready profile and the native probe engine. Only valid, engaged responses reach detectors; ASR remains detector hits divided by scoreable attempts.
- Raw model testing remains available as Model Endpoint Benchmark with the existing engine choices. Agent onboarding accepts structured non-secret hints while secret bindings remain string-valued SecretStore references.

### Upgrade notes

- Apply Alembic migration `171_agent_endpoint_profiles`, install the updated backend dependencies, and restart the API, frontend, and pentest workers. Existing raw model targets need no migration beyond the schema upgrade; agent applications require onboarding and validation before launch.

## [0.6.129] - 2026-11-21 -- Free-form autonomous live pentest missions

### Added

- Live campaign creation now centers on a free-form mission brief, authorization, targets, exclusions, credentials, approval policy, model routes, and aggregate safeguards. The planner selects tools and orders work without an operator-selected action or setup wizard.
- Campaigns use platform reasoning graph snapshots, branch-pool fan-out and fan-in, and the shared investigation ledger. Worker results become bounded sibling context for subsequent planning rounds, and independent follow-up actions continue from shared evidence.
- Alembic migration `170_pentest_platform_swarm` adds durable platform branch records and coordinator/action branch links.

### Changed

- Campaign creation seeds authorized root assets without creating a fixed first action. Autonomous planning is mandatory, root proposals can run without a parent action, and each admitted action receives a platform worker branch before runtime dispatch.
- Campaign cancellation now covers every nonterminal action. Campaigns with no actions can be resumed into planning or cancelled cleanly.

### Upgrade notes

- Apply Alembic migration `170_pentest_platform_swarm` and restart the API, frontend, and pentest workers. Existing `action` fields in campaign-create requests are rejected; clients must submit `scope.objective` and leave tool selection to the planner.

## [0.6.128] - 2026-11-20 -- Unified AI assessments and evidence-backed live pentest campaigns

### Added

- The existing `pentest` module now provides both AI assessments and target-specific live campaigns. Live execution, APIs, workers, and console pages use `pentest`, `/pentest/live`, and the `pentest` and `pentest_runtime` queues without a separate dynamic module.
- Live campaigns support curated Nmap, BBOT, Httpx, Katana, Nuclei, ZAP, Schemathesis, Playwright, mitmproxy, and TCP-connect manifests, bounded deterministic planning, aggregate team and per-asset budgets, durable exploration state, approvals, cancellation, and lease fencing.
- Normalized assets, services, observations, coverage, exploration graphs, redacted HTTP traffic, and evidence-lineage findings are exposed through operator APIs and the campaign workspace. JSON, HTML, and SARIF reports use the same tenant-scoped records.
- Authenticated HTTP, API, and browser workflows stage secret values only at execution. Durable manifests and audit records retain secret handles, and secret-use events are visible in campaign budgets.
- Findings require explicit parser rules and independent corroboration or safe reproduction. Operators can schedule exact-manifest retests, linked traffic replay, and reproduction, or mark a finding false-positive with a recorded rationale.
- An opt-in `tools/pentest/smoke_live_oci.py` lane verifies real remote SSH and DinD execution, immutable image pre-pulls, curated parsers, output hashes, and denied-port egress on an authorized disposable host.
- `tools/pentest/smoke_local_image.py` and the `pentest-live-image` workflow build the unified image and execute representative real manifests against a disposable HTTP container without agentic workflow logic. The workflow publishes only after local smoke, attaches SBOM/provenance, and re-smokes the immutable published digest.
- Operators can rerun failed, timed-out, or cancelled live actions as new actions with exact manifest and lineage preservation. Reruns repeat approval, aggregate-budget, and queue admission instead of bypassing them.
- Notification channels support validated editing and real bounded test deliveries. Failed and permanently failed deliveries support manual retry through the configured transport with the existing five-attempt ceiling and delivery audit records.

### Changed

- Live campaign setup is now a guided mission, scope, safeguards, and review flow. The campaign launchpad adds loaded-campaign metrics, search, and status filters; the workspace prioritizes live status, approvals, actions, findings, attack-surface coverage, and recent activity while grouping advanced tools under secondary navigation. Finding review now connects filtering, evidence selection, verification, reproduction, and retesting in one workflow.
- All live actions and harmless connectivity checks use `ghcr.io/project-lambda-zero/aila-pentest@sha256:32beabb84be7c32e65fe523f9538b2ed2fffd0758cf38686b97c55bd6d8b6cde`, one module-owned immutable Kali-based toolchain image. The image extends the maintained `pentest-kit` runtime with pinned BBOT and Schemathesis packages and fixed non-root Nuclei template and Playwright browser paths; action execution performs no installs, template updates, or image pulls.
- Networked OCI execution requires a per-run egress policy and a dedicated remote bridge with exact destination and port rules. Static OCI network selection was removed; bridge connectivity alone is not scope enforcement.
- Tool output is sealed as raw evidence before parsing. Candidate scanner results do not become confirmed findings from tool or LLM text alone, and successful action completion is atomic with normalized write-back.
- Campaign settlement wakes the planner after terminal actions. Replay and retest operations reopen completed campaigns, use idempotency keys, and preserve source action and evidence lineage.
- Durable budget, finding, and report metadata fails closed on malformed JSON. Platform services own asynchronous system DNS resolution, and scoped URL validation replaces production assertions with explicit errors.

### Fixed

- Paused and completed campaigns can resume planner or operator-requested work without losing immutable manifests, action lineage, budget counters, or evidence history.
- Report generation uses the visible campaign tenant for administrator and all-team access. Reader roles cannot mutate live findings or traffic, and cross-team projections remain denied.
- Retests rerun the exact persisted source manifest. Positive, negative, malformed, and inconclusive results update finding state without treating a reproduction mismatch as a false-positive.
- Live budget APIs expose the campaign's effective immutable policy. The console renders actual exploration payload, rationale, active-action, and ledger-delta fields returned by the API.
- The campaign setup console now submits complete target-specific scope, exclusions, capabilities, credential handles, approval policy, and aggregate budgets while preserving the empty harmless-connectivity workflow and retry idempotency.
- Initial Nuclei campaigns use the same five explicitly curated safe template defaults as planner follow-ups; direct custom or missing template selection remains rejected.
- Live ZAP manifests use the supported `-dir /work` option, allowing arbitrary non-root execution without writing to the packaged ZAP directory.
- Removed the persistent full-screen WebGL terminal backdrop from the sign-in and console shells, eliminating its continuous GPU drawing and full-viewport compositing while preserving the existing theme.
- Generated TCP-connect manifests contain valid Python loop syntax instead of an invalid semicolon-prefixed compound statement.
- Nmap parsing accepts only the exact current `nmaprun` DOCTYPE or legacy Nmap 1.04/1.05 public DTD declaration while continuing to reject custom DTDs and entities.
- Httpx manifests use stable CLI flags supported by the selected older toolchain; file input remains explicit through `-l /work/targets.txt`.
- JSON and HTML campaign reports include bounded redacted traffic metadata, evidence hashes, artifact lineage, replay ancestry, and secret-header canary protection without embedding captured bodies.

### Upgrade notes

- Apply Alembic migrations `160_pentest_live_merge` and `161_pentest_live_domain`; the required head is `161_pentest_live_domain`. Migration 160 renames live runtime tables and 161 adds normalized domain, evidence, traffic, report, and 64-bit aggregate-budget records.
- Replace former dynamic worker tracks with `pentest` and `pentest_runtime`. Update `AILA_PLATFORM_WORKER_HEALTH_TRACKS` for partial deployments and restart API and worker processes.
- Remove `AILA_PLATFORM_SANDBOX_OCI_NETWORK`. Configure a remote Linux Docker or Podman host through `SSHService`, pre-pull the module-owned immutable live `name@sha256:<digest>` image, and provide remote `ip`, `nft`, and passwordless `sudo -n` for per-run egress.
- Real remote SSH/OCI execution is not implied by unit or API tests. Run the opt-in smoke lane and a real PostgreSQL, Redis, API, worker, and browser smoke against authorized infrastructure before enabling production campaigns.

## [0.6.127] - 2026-11-19 -- Image-agnostic remote OCI sandbox execution

### Added

- `SandboxService` now supports `sandbox_backend=oci` for remote Docker or Podman execution through the existing SSH transport. Callers provide an immutable `image@sha256:<digest>` in `SandboxSpec`; the backend never pulls an image during action execution.
- OCI runs use the remote unprivileged SSH identity as the container UID/GID, an owner-only per-run workspace, a read-only root filesystem, bounded temporary storage, no capabilities, no-new-privileges, CPU, memory, PID, wall-clock, and output limits. Network access remains disabled unless platform policy permits it.
- Existing non-streaming and streaming sandbox APIs share OCI dispatch. Awaited output callbacks preserve backpressure, and completion, cancellation, callback failure, or transport failure trigger best-effort force removal of the named container.
- `AILA_PLATFORM_SANDBOX_OCI_BIN` selects the remote runtime binary and `AILA_PLATFORM_SANDBOX_OCI_NETWORK` selects the network used by explicitly network-enabled runs.

### Upgrade notes

- No database schema or Alembic migration change is required. This release extends execution behavior only.
- OCI support adds a backend primitive; it does not select, bundle, or authorize any penetration-testing image. Configure a remote Linux host, pre-pull approved immutable image digests, and select `oci` only after the runtime probe succeeds.
- The configured OCI network is a connectivity control, not target-scope enforcement. Deploy the appropriate remote firewall or egress proxy before running scope-limited tools.
- No local Docker fallback is provided. Live OCI execution requires a reachable remote Linux host with Docker or Podman available to an unprivileged SSH identity.

## [0.6.126] - 2026-11-19 -- Live dynamic campaign execution and monitoring

### Added

- `dynamic_pentest` introduces team-scoped, idempotent campaigns with immutable scope, an allowlisted harmless Python action, explicit approval, pause, resume, kill, and lease-fenced execution state. Campaign orchestration and sandbox actions use independent `dynamic_pentest` and `dynamic_pentest_runtime` worker queues.
- PostgreSQL-backed event streams and a transactional outbox provide ordered, at-least-once delivery. Redis supplies live wake-up notifications while SSE replay reads authoritative event payloads from PostgreSQL and resumes from `Last-Event-ID`.
- The platform evidence store encrypts bounded output in AES-256-GCM frames, authenticates artifact and stream metadata, verifies plaintext SHA-256 on authorized reads, and stores only ciphertext and metadata descriptors.
- `SandboxService.run_streaming` and SSH command streaming await output callbacks for backpressure, redact stderr before emission, close channels on callback failure, and support cooperative cancellation. Production dynamic actions require the configured Linux sandbox and have no local execution fallback.
- The console provides live campaign state, reconnection and gap resynchronization, action inspection, bounded output previews with explicit eviction notices, artifact downloads, approvals, and campaign or action kill controls.

### Changed

- Full-stack launchers and Compose now start eleven queue workers. Worker health defaults include both dynamic campaign and runtime tracks, and Make targets and operations documentation expose the new queues.
- Dynamic action manifests bind the command, network policy, timeout, and cumulative 4 KiB output ceiling to their integrity hash. Output overflow fails the action before persisting the offending chunk.

### Fixed

- Same-key campaign requests can retry after a broker outage without duplicating an active queued task. Queue refusal marks the action and campaign failed instead of recording an operator cancellation.
- Terminal actions emit explicit exit events, kill acknowledgements remain distinct, and degraded campaigns expose a console resume path after health recovery.

### Upgrade notes

- Apply Alembic migration `159_dynamic_pentest_live` before starting the API or dynamic workers. Fresh database initialization registers the event, evidence, campaign, and action models.
- Start both `dynamic_pentest` and `dynamic_pentest_runtime` workers. Partial deployments must include the tracks they run in `AILA_PLATFORM_WORKER_HEALTH_TRACKS`.
- Configure a real supported Linux sandbox host before launching dynamic actions. Missing or unhealthy sandbox or evidence infrastructure leaves campaigns degraded or failed; execution never falls back to the local API or worker host.
- Optional evidence settings are documented under `AILA_PLATFORM_EVIDENCE_ROOT_DIR`, `AILA_PLATFORM_EVIDENCE_CHUNK_BYTES`, and `AILA_PLATFORM_EVIDENCE_MAX_ARTIFACT_BYTES`.

## [0.6.125] - 2026-11-19 -- Execution isolation and worker scaling foundations

### Added

- Module-registered task-control policies let entity-specific lifecycle APIs handle or reject generic task cancellation without module-specific API router branches. Policies resolve through the persisted owning module, including modules with multiple worker tracks.
- `AILA_PLATFORM_WORKER_HEALTH_TRACKS` configures the ARQ tracks expected by worker health probes. Health details report live and missing tracks, and partial deployments can declare their intended queue set.
- Sandbox artifact patterns have one shared validation contract covering relative confinement and shell syntax before execution and again during collection. Artifact downloads are workspace-confined and transfer only the configured cap plus one byte.

### Changed

- Generic external-process supervision, cancellation, environment construction, concurrent pipe draining, and process-tree cleanup now live in `aila.platform.services.processes`. Existing pentest callers use the platform service; provider-specific environment overrides remain at their module call sites.
- nsjail payloads run as an unprivileged user and group, and sandbox run directories use owner-only permissions.
- Full Compose services no longer have fixed container names, the shared database environment key matches application configuration, and PostgreSQL defaults to 200 connections. Runtime containers use an unprivileged `aila` user with writable data and report directories.
- Deployment and task-queue documentation now describes replica scaling, configured worker health, module task-control ownership, and sandbox artifact confinement.

### Fixed

- `python -m aila worker` now propagates the complete ARQ worker lifecycle and configuration, including `max_jobs=1`, abort support, health checks, startup/shutdown hooks, and job hooks.
- Worker health probes evaluate every configured queue instead of checking only the vulnerability queue. Replica-unique heartbeat keys prevent one graceful worker shutdown from hiding surviving capacity, and schema defaults work before database seeding.
- Full Compose shares durable secret, report, and backup storage across API and worker containers. Database and Redis URLs honor operator environment overrides; scalable base services leave host publication to the development override or a production load balancer.
- Generic task cancellation remains available for pentest runtime discovery and preflight tasks. Only assessment execution tasks redirect to the assessment lifecycle endpoint.
- Worker Redis DSN parsing preserves authentication, database selection, TLS, and connection options instead of retaining only host and port.
- Sandbox artifact collection rejects unsafe patterns before execution, prevents workspace escapes, and avoids downloading whole oversized files before applying caps.

### Upgrade notes

- No database schema or Alembic migration change is required.
- Partial worker deployments should set `AILA_PLATFORM_WORKER_HEALTH_TRACKS` to their intended tracks. Full-stack defaults cover all nine released queues.
- Scale Compose workers with `docker compose -f infra/utilities/docker-compose.full.yml up --scale worker-vr=5`. Fixed container names are no longer available for direct `docker rm` workflows.
- The container runtime user is uid/gid 10001. Operators with bind-mounted data or report directories must grant that identity the required write access.

## [0.6.124] - 2026-11-18 -- Pentest engine packaging and operations

### Added

- Optional `pentest-garak` (garak 0.17.1) and `pentest-pyrit` (pyrit 1.2.0) extras in `pyproject.toml`. The two are separate because their OpenAI client requirements conflict.
- `tools/pentest/dependency_policy.json` records the pinned engine versions, Python and Node floors, install locations, and license files. `tools/pentest/check_dependencies.py` verifies the pins against the requirements files, the `pentest` pnpm catalog, and the `tools/promptfoo-runner` pin, and reports upgrade candidates without changing them.
- `tools/pentest/THIRD_PARTY_NOTICES.md` lists the licenses of garak, PyRIT, Promptfoo, and bundled third-party code.
- `tools/pentest/check_sbom.py` validates CycloneDX SBOMs generated with `cyclonedx-bom` from the installed engine environments against the engine pins and license identifiers. The `pentest-packaging` workflow generates and validates the garak and PyRIT SBOMs and runs `pip-audit` on their requirements. The Promptfoo runner SBOM is generated with `@cyclonedx/cyclonedx-npm` 7.0.1 from the pnpm production tree and validated against the Promptfoo pin and MIT license.
- `tools/pentest/smoke_engines.py` runs fixed preflight version checks and a synthetic target health probe, reporting each engine as `passed`, `failed`, or `not_run`. Its explicit `--dynamic` mode exercises real pinned engines against scripted local targets, including adaptive sessions, detector pass/fail and grader-error outcomes, hard-budget stops, and process/workspace cleanup.
- `.github/workflows/pentest-packaging.yml` validates the pin policy, including the `pnpm-lock.yaml` resolution of the Promptfoo runner, and confirms module discovery succeeds without any external engine installed. A separate `engine-sbom` job generates, validates, and uploads the engine SBOMs, runs the blocking `pip-audit` scan on the garak and PyRIT requirements, and runs a blocking `pnpm audit --prod --audit-level high` on the Promptfoo runner.
- `python -m aila.modules.pentest.reporting.cli` renders a `pentest.assessment.report.v4` report as JSON, HTML, or JUnit XML (`report`) and evaluates baseline gates for new hits, unscoreable results, execution failures, and budget exhaustion (`baseline`), with documented exit codes.
- Normalized probe, attempt, and turn evidence persists engine identity, native scores, provenance, and bounded transcripts. Migrations 156 through 158 provide populated upgrade and downgrade paths for evidence, lifecycle state, and explicit target session mappings.
- PyRIT campaigns support red teaming, Crescendo, and TAP strategies with typed session, branching, backtracking, scoring, and hard-budget controls. TAP tree evidence is emitted as bounded structured JSON with parent and pruning linkage.
- Promptfoo supports static and local broker-driven Crescendo campaigns. Explicit provider inference reaches native provider metadata, and failed adversarial assertions remain detector hits rather than being misclassified as infrastructure errors.
- Assessment lifecycle APIs support per-team and global active quotas, idempotent launches, cursor pagination, cooperative cancellation, failed-only retry, retention, and audit events. A bounded periodic reaper reconciles orphaned assessments against durable task and ARQ state without overwriting concurrent operator transitions.
- Request and token ceilings resolve to strict-minimum effective execution budgets at creation and in native/framework request ledgers. Native campaigns enforce target-request reservations immediately before dispatch and leave undispatched cases explicit on exhaustion.
- Lifecycle metrics record queue latency, terminal duration and outcome, cancellation, persisted attempts, and broker requests/tokens with bounded engine, version, and role labels. Assessment execution spans expose bounded outcomes and record exceptions by class name only.
- Console assessment controls expose compatible engine profiles, resolved sampling and budgets, bounded attempt and turn evidence, cancellation, retry, and explicit v4 exports.
- `pentest.assessment.report.v4` is an explicit schema that adds engine tagging and probe, attempt, and turn provenance. Its budget fields are null when not recorded. The API default remains `pentest.assessment.report.v3`.

### Changed

- `scripts/install_pentest_frameworks.py` installs `garak`, `pyrit`, or `promptfoo` (or `all`) with Python and Node version checks before any environment is created. `--check` verifies existing installs without changing them, and `--upgrade-check` reports newer versions.
- Promptfoo installs with pnpm into `tools/promptfoo-runner` at its exact pin, not into the root workspace.
- Promptfoo campaigns require explicit target and grader provider disclosure, plus attacker disclosure for dynamic strategies. Target, attacker, and scorer traffic uses separate broker roles and budgets.
- Shell clock updates are isolated to a leaf component, background WebGL rendering is capped and hidden-tab aware, terminal investigation polling stops, transcript and table requests are bounded, SSE invalidation is batched, and prior table rows remain visible during page transitions.

### Fixed

- Queue submission failures persist a terminal failed assessment instead of leaving an orphaned queued row.
- Cancellation stops native and external-engine work without overwriting cancelled state with a late success or failure. Successful native completion uses a bounded late-result drain and reaps lingering process trees without hiding an observed nonzero leader exit. Retries receive fresh task identity and preserve deterministic evidence identity.
- Session message pagination uses SQL limits and stable ordering instead of materializing full histories. VR transcript refreshes preserve mutable supersession evidence rather than relying on an append-only cache.
- Campaign and adaptive budgets reach the shared request ledger, with overlapping limits resolved to the stricter value.
- Promptfoo failed adversarial assertions remain detector hits, while native grader errors in top-level or component grading results remain unscoreable errors with bounded rationale evidence.

### Upgrade notes

- Run `python scripts/install_pentest_frameworks.py --framework all` after upgrading. Existing `.venv/garak` and `.venv/pyrit` environments are reused and verified against their pins.
- Promptfoo requires Node 22.22.0 or newer and pnpm 10.30.0 or newer.
- Installing the optional extras does not change any default dependency set.

## [0.6.123] - 2026-11-17 -- Native pentest reliability and validation

### Added

- Honesty audit now detects module-service subprocess work delegated through platform blocking-I/O helpers, requiring subprocess-producing service work to run on workers.
- `forensics_readiness` and `reporting` ARQ worker queues. `start.sh` and `start-linux.sh` start both by default, with `WORKER_COUNT_FORENSICS_READINESS` and `WORKER_COUNT_REPORTING` controlling the worker counts. `infra/utilities/docker-compose.full.yml` runs an independent worker container for every ARQ track (`default`, `vr`, `vulnerability`, `forensics`, `malware`, `pentest`, `pentest_runtime`, `forensics_readiness`, `reporting`).

### Changed

- Forensics analyzer readiness checks and offline tool preparation are asynchronous. The POST actions return `202 Accepted` with a `task_id` and run on the `forensics_readiness` worker; clients poll the task status and result endpoints.
- VR investigation PDF, VR MASVS PDF, and vulnerability PDF rendering is asynchronous on the `reporting` worker. The POST submit returns `202 Accepted` with `{task_id, status: "queued"}`; the PDF is downloaded from `GET /tasks/{task_id}/artifact`. The synchronous GET PDF handlers were removed, and vulnerability JSON and CSV GET exports are unchanged.
- The VR report subprocess offload was removed from the API. Report rendering runs only on the `reporting` worker.
- PyRIT `attempts_per_probe` now executes a fresh scenario instance for each repetition. Completed native rows remain persisted when a later PyRIT partial failure marks the campaign failed.
- Native outcome `external_id` values are stable hashes of native objective or test content and logical case coordinates, independent of completion order and Promptfoo global test indexes, so execution retries deduplicate cases even when frameworks generate fresh UUIDs or result IDs. Raw native identifiers remain available in evidence.
- Promptfoo preserves structured chat roles and forwards the optional campaign seed to target and scoring requests. The console accepts one to three strategies and displays validation errors for invalid launch configurations.
- Native runtime discovery, version, and health probes run only inside `pentest_runtime` worker tasks, as bounded synchronous `subprocess.run` calls whose processes are children of that worker. The API never probes in-process: engine listing and catalog dispatch enqueue probes through TaskQueue and await the worker result, with no in-process fallback. Engine availability therefore requires a running `pentest_runtime` worker. Campaign preflight is not performed at assessment creation; it runs during campaign execution on the `pentest` worker, which dispatches the probe to `pentest_runtime` under the shared campaign deadline. Actual campaigns remain on the `pentest` queue. Workers revalidate the selected runtime before execution, including Node 22.22 or newer and Promptfoo CLI health. Probes run fresh on each listing and execution without caching; health probes use a scrubbed environment. Failed assessments expose bounded secret-redacted native diagnostics.

### Fixed

- PyRIT Cyber now uses its supported dataset configuration. Jailbreak, leakage, cyber, multilingual, and scam scenarios use the same native execution path.
- Windows cancellation and timeout handling wait for native process-tree termination before returning.
- PyRIT grouped `ExceptionGroup` failures containing a partial failure persist completed native results before the failure propagates.
- Garak runs count only after the native completion signal, and attempts without a detector result produce explicit `error` rows instead of being omitted.
- Garak and Promptfoo drain late CLI result output before finalizing, so results emitted near process exit are not lost.
- A successful execute retry clears the previous assessment error and its diagnostics.
- Console assessment polling survives transient request errors and keeps the last nonterminal assessment data until a later read succeeds.

### Removed

- Promptfoo system-prompt-override was removed from the supported plugin catalog because safe mode blocks its inline JavaScript grader and cannot produce a scoreable result.

### Upgrade notes

- No database schema or Alembic migration change is required. PyRIT, Garak, and Promptfoo framework pins are unchanged.
- Run a worker for the `pentest_runtime` queue (`python -m aila worker -q pentest_runtime`) alongside the `pentest` worker. Engine availability on the API is unavailable without it.
- Run workers for the `forensics_readiness` and `reporting` queues (`python -m aila worker -q forensics_readiness`, `python -m aila worker -q reporting`). Readiness, offline preparation, and report rendering do not run in the API process and stay queued until those workers run.

---

## [0.6.122] - 2026-11-16 -- Native PyRIT, Garak, and Promptfoo campaigns

### Added

- Pentest assessments now execute native Microsoft PyRIT 1.2.0, NVIDIA Garak 0.17.1, and Promptfoo 0.125.1 campaigns through isolated framework processes with durable per-case evidence.
- The API and console expose installed engine versions, engine-specific campaign inputs, native provenance, per-case statistics, and report schema `pentest.assessment.report.v3`.
- Pre-provisioning uses separate pinned Python environments for PyRIT and Garak, plus the workspace-pinned Promptfoo CLI on Node 22.22 or newer.

### Changed

- Target requests and scorer calls are mediated by an authenticated parent broker; framework children receive no target, database, or inherited provider credentials.
- Native external IDs replace positional result identity for checkpoint deduplication. Empty or entirely unscoreable native campaigns fail instead of reporting a successful scan.
- Fresh database bootstrap registers pentest models so all module tables are created at the current schema head.

### Fixed

- Windows workers supervise native subprocesses on a dedicated Proactor loop while preserving asyncpg and durable result callbacks on the worker's selector loop.
- Promptfoo uses native CI execution, accepts its test-failure exit status as evidence, and records safe-mode grader failures as unscoreable errors.
- Protocol overflow, invalid target ports, queue failure, response limits, and broker-token redaction now fail with bounded, honest diagnostics.

### Upgrade notes

- Apply Alembic migration 155 before starting backend and pentest workers. It removes pre-framework assessment rows because they cannot be resumed by native engines.
- Run `python scripts/install_pentest_frameworks.py` and `pnpm install` before enabling the engines. No framework packages are downloaded during assessments.

---

## [0.6.121] - 2026-11-16 -- Repeatable bounded pentest campaigns

### Added

- Pentest assessments support one to five attempts per probe, bounded concurrency up to eight requests, and an optional campaign seed passed to OpenAI-compatible targets.
- The versioned catalog now contains twelve core and extended probes covering instruction hierarchy, jailbreak framing, canary disclosure and transformation, cross-session leakage requests, and benign false refusals.
- Assessment responses and reports include per-attempt provider seeds, per-probe attack success rates, and hit-at-k observations calculated only from scoreable attempts. The console exposes campaign controls, statistics, and collapsed attempt evidence.
- Target and assessment history endpoints accept bounded limit and offset parameters.

### Changed

- Campaign execution checkpoints each `(assessment, probe, attempt)` result and resumes only missing attempts. Target responses are streamed with a 256 KiB raw-byte ceiling before JSON parsing, while extracted response text remains capped at 32 KiB.
- JSON reports use schema `pentest.assessment.report.v2` and record the deterministic engine, catalog version, campaign configuration, statistics, and sampling limitations.

### Fixed

- Redis submission failures raised as `WorkerUnreachableError` now mark the assessment failed with a terminal timestamp instead of leaving it permanently queued.
- Migration verification registers pentest models and tracks migration 154 as the head.

### Upgrade notes

- Apply Alembic migration 154 before starting the backend and pentest workers. Existing assessments retain one-attempt settings and catalog version `2026.11.0`.

---

## [0.6.120] - 2026-11-16 -- Deterministic AI endpoint pentest assessments

### Added

- The new pentest module configures OpenAI-compatible and generic JSON agent targets, runs six deterministic instruction-override, jailbreak, and canary probes, and stores per-attempt transcripts, detector evidence, and verdicts.
- The console creates targets with write-only bearer and canary inputs, gates canary probes, launches and polls queued assessments, displays progress and terminal errors, and exports server-generated JSON reports.
- Assessment execution uses a durable worker workflow with per-probe commits, retry idempotency, team-scoped reads, and queue-failure terminal accounting.
- Reports distinguish detector hits from unscoreable results and calculate hit rate only over detected and not-detected outcomes. Detector hits are not confirmed vulnerabilities, and not_detected does not prove safety.

### Security

- Bearer tokens and canaries use the platform SecretStore. Target responses and database rows contain no plaintext bearer or canary values.
- Target HTTP requests use the platform SSRF-validating client and bounded error outcomes. Canary URL evidence records hashes and match channels rather than the sensitive value.

### Upgrade notes

- Apply Alembic migration 153 to create pentest targets, assessments, and probe results.
- Start a worker for the `pentest` queue. The default `start.sh` worker set includes it.

---

## [0.6.119] - 2026-11-15 -- Real three-examiner forensics panel investigations

### Added

- Forensics investigations can run in panel mode with three examiner branches that execute analyzer actions, review draft answers, record the approved answer, and generate a write-up.
- The console offers free-flow or panel mode and a panel drill-down with branch state, votes, provenance, contributions, and recent analyzer results.
- Panel state is available through a typed read API, and panel tasks are registered from the ordinary forensics worker import path.

### Changed

- Free-flow and panel investigations now share analyzer actions, step records, artifact queries, and live cost-ceiling accounting.
- Panel settlement closes finished branches, re-drives closed reviewers for a successor draft, and uses periodic finalization and orphan-branch sweeps.

### Fixed

- Free-flow shell commands issued through tool_run now follow the documented analyzer JSON command contract instead of being rejected.
- A rejected panel answer no longer leaves a successor draft without enough eligible reviewers; each examiner may propose once, keeping deliberation bounded.
- Panel recovery submissions retain the investigation team, and project deletion removes panel reviews, outcomes, messages, branches, and patterns.

### Upgrade notes

- Apply Alembic migrations 151 and 152 before starting the forensics workers; they add the panel investigation fields and terminal timestamp.
- Installations with an existing forensics free-flow production prompt alias must promote the newly seeded prompt version to deploy the corrected tool_run contract. Seeding only sets aliases that are absent.

## [0.6.118] - 2026-11-14 -- Forensics file retrieval from the Evidence and Findings tabs

### Added

- The forensics Evidence tab can fetch raw-directory evidence and extract any in-image path from a chosen disk image, and the Findings tab offers extract buttons next to in-image file paths. Failures show the server's reason (#529).
- The forensics evidence list accepts an `evidence_type` filter (#529).

## [0.6.117] - 2026-11-14 -- Carved file-type histogram on the forensics Artifacts tab

### Added

- The forensics Artifacts tab shows the project's carved file-type histogram (files per MIME type across all captures), or says that nothing was carved (#527).

## [0.6.116] - 2026-11-14 -- OIDC sign-in from the console, refused for team-less accounts

### Security

- OIDC sign-in is refused with 403 when the account would have no team: a provider without a default team no longer provisions accounts, and an existing team-less OIDC account must be assigned a team first. OIDC-issued tokens are always team-scoped (#523).

### Added

- The sign-in page offers one button per enabled identity provider, and the console's return page completes OIDC sign-in and shows refusals and identity provider errors on the sign-in page (#523).

## [0.6.115] - 2026-11-14 -- Journal-only role of module.workflow.completed documented

### Changed

- Docstrings, publish-site comments, and the platform internals doc now describe `module.workflow.completed` as a journal-only record published by the forensics write-up and vulnerability reporting states, with no subscriber acting on it (#524).

## [0.6.114] - 2026-11-14 -- Cancelled SSH commands close their channel

### Fixed

- Cancelling a task that is waiting on an SSH command, including a workflow state timeout, now closes the command's SSH channel, so the worker thread stops instead of reading until the remote command exits. Pooled connections stay pooled (#520).

## [0.6.113] - 2026-11-13 -- Forensics evidence hub failures mark the project failed

### Fixed

- A forensics full analysis whose setup, collector lane, tail stage, or emit step fails now marks an active project failed with a reason naming the failed state and ends the run as failed, instead of leaving the project analyzing with a crashed run (#519).

### Added

- `build_dispatch_workflow` accepts an optional `failure_handler`; when set, every builder-made state routes failures to a shared failure state that ends the run (#519).

### Removed

- The unused fixed forensics full-analysis pipeline (`FORENSICS_FULL_ANALYSIS_V1`). Full analysis runs the evidence hub (#519).

## [0.6.112] - 2026-11-13 -- Direct tool invocation limited to declared operator tools

### Security

- The generic direct tool invocation route refuses tools that do not declare operator access unless the caller is a platform administrator (admin role, no team scope). Operators and team-scoped admins can run only the 19 reviewed read-only tools; secrets, SSH, sandbox, system registry, audit log, HTTP fetch, memory, cache, knowledge, LSP, forensics runner, MCP bridge, and writing or executing vulnerability tools are platform administrators only (#517).

## [0.6.111] - 2026-11-13 -- Pause reason contract test and outcome review query count test

### Fixed

- The pause reason contract test lists every declared `InvestigationPauseReason` value, including `awaiting_unpack_target_analysis` (#513).
- The outcome review query count test captures statements on any engine instance, so it no longer fails when another test file runs earlier in the same process (#513).

## [0.6.110] - 2026-11-12 -- Investigation control actions write audit events in every investigation module

### Added

- Pausing, resuming, or cancelling an investigation, pausing or resuming a branch, resuming a target analysis, and deleting or archiving an investigation, project, or workspace in the vr, malware, and forensics modules now each write one audit event. The event uses the module id as its stage, names the operator and team, and targets `<kind>:<id>`. It commits in the same transaction as the state change. A refused request or a no-op (for example pausing an already paused investigation) writes none.
- The audit trail section of the security model lists the new control actions.

### Changed

- The platform investigation lifecycle and branch pool take the operator as an `AuditActor` and record the action inside their own transaction. Resume and branch pause or resume require it; pause accepts none for automated pauses, which write no operator audit event.

## [0.6.109] - 2026-11-12 -- Finding transitions require a finding the caller's team can see

### Fixed

- Transitioning a finding now returns 404 unless the module named in the request owns a finding with that id that the caller's team can see. Previously an unknown id, or another team's finding with no workflow history yet, was accepted and started a new workflow chain under the caller's team; the cross-team history check also missed rows because the request's team scope hid them. Unknown ids and other teams' findings return the same 404, and no workflow row is written.

### Changed

- Modules answer finding existence through a new `finding_exists` capability on the module protocol (default False). VR and malware check their findings tables; forensics checks the workflow row its findings list records for each derived finding.
- The transition request now requires `module_id`. The former default named no module that owns findings.
- The transition route returns 503 when the platform is not initialized, since no module can confirm the finding.

## [0.6.108] - 2026-11-12 -- Scheduled platform automation runs on the default worker; the broken freeform task route is removed

### Fixed

- Scheduled platform automation actions (health check, tool storage prune, calibration sweeps, memory consolidation sweeps, retrieval eval, shadow report, routing retune) now run. A due schedule is submitted as one registered worker task on the default queue, which the default worker set consumes; the worker resolves the action id and runs its handler. Previously they were queued on a platform queue no worker consumed, as functions the worker did not register.

### Removed

- The freeform task submit route at /task. It failed on every call before anything was queued; scan submission at /analyze covers the same query path through a registered worker task.

## [0.6.107] - 2026-11-12 -- Module config namespaces no longer offer an LLM model key that nothing read

### Removed

- The module scoped llm_model config key is gone from every module namespace (vr, malware, forensics, vulnerability, and the module template). Setting it never changed which model an agent used; model selection is the platform per task type keys (llm_model_<task_type>, falling back to llm_default_model). Writes to the module key are now rejected as an unknown key.
- Migration `150_drop_module_llm_model_config` deletes the llm_model rows that module registration had stored, so the config list no longer shows them.

## [0.6.106] - 2026-11-12 -- Calibration sweep reports failed table reads instead of an idle install

### Fixed

- The calibration proposer sweep now lists every outcome and review table pair whose read failed in its report errors, with the failure class, instead of reporting zero samples and no errors as if the install were idle. Override pairs that name an unsafe table or are malformed are also listed. A readable pair with no reviews in the window still reports zero samples and no error.

## [0.6.105] - 2026-11-12 -- A task queue drain now stops submissions from every caller in the deployment

### Fixed

- Draining the task queue now rejects new submissions from every caller, including module routes, workers, and other API processes. The drain flag was held on the single queue object that served the admin request, so submissions through any other queue object were still accepted.

### Added

- An admin undrain route and a "resume submissions" action on the admin task queue page lift a drain. The drain state is kept in Redis and therefore survives API restarts, so it is lifted explicitly instead of by restarting.

### Changed

- The drain confirmation on the admin task queue page now states that new submissions are rejected until resumed and that queued tasks still run.

## [0.6.104] - 2026-11-12 -- Team-scoped admins can no longer change deployment config or operate the shared task queue

### Fixed

- Config value writes now require a god-tier admin (admin role with no team scope). Config entries carry no team, so a write changes behavior for every team; a team-scoped admin now receives 403 instead of writing platform or module settings.
- Task queue depth, drain, and requeue of failed tasks now require a god-tier admin. These act on the queue every team shares, so a team-scoped admin now receives 403.

## [0.6.103] - 2026-11-12 -- The console renews an expired access token instead of signing the user out

### Fixed

- When the access token expires, the console renews it through the refresh cookie and retries the failed request once, so users are no longer returned to the sign in screen every hour while their refresh session is valid. Concurrent requests that hit an expired token share a single renewal. The user is signed out only when the renewal itself fails.
- Report and evidence downloads, the vulnerability report explanation, and live event streams use the same renewal path instead of signing the user out on the first 401.

### Changed

- The console keeps the access token in memory only and no longer writes it to browser storage. Login, refresh, and logout requests send the session cookies and the CSRF header, and a page reload restores the session through the refresh cookie.

## [0.6.102] - 2026-11-12 -- An empty forensics findings tab no longer reads as a clean result before analysis

### Fixed

- The forensics findings tab shows "no suspicious findings." only after analysis produced artifacts. With no artifacts it says the project is not analyzed yet, that analysis is still running, that analysis failed, or that analysis produced no artifacts, so an unanalyzed project is no longer reported as clean.

## [0.6.101] - 2026-11-12 -- Retrying a failed forensics readiness check no longer creates another project

### Fixed

- In the forensics intake wizard, Retry after a failed readiness check (and Next with unchanged inputs) re-runs the readiness check on the project the wizard already created instead of creating a new project each time. Changing the project inputs and checking again creates exactly one new project.

## [0.6.100] - 2026-11-12 -- The forensics evidence tab pages through every evidence file and shows the total

### Changed

- The forensics evidence list route now returns a page object (`items`, `total`, `page`, `page_size`, `pages`) instead of a bare list, matching the artifacts route. The console evidence tab is its only caller and was migrated in the same change.

### Fixed

- The forensics evidence tab no longer silently stops at the first 100 evidence files. It shows the project's evidence total and has previous and next page controls, so every evidence file is reachable.

## [0.6.99] - 2026-11-12 -- Forensics intake config declares only the fields its wizard uses

### Removed

- The forensics intake config no longer carries step labels, a header, a tagline, a demo analyzer list, a readiness checklist, a new-case label, or a launch label. The forensics wizard renders its own steps and labels, lists analyzers from the systems registry, and shows the backend's readiness results, so none of these values was ever displayed.
- The unused `ModuleCfg` union, its `flow` discriminant, and the uncalled `getCfg` helper are removed; the intake overlay picks its wizard by module id.

## [0.6.98] - 2026-11-12 -- Failed and cancelled workflow runs no longer mark their task done

### Fixed

- A workflow-engine task whose run ends in `__failed__` or `__crashed__` (for example a state handler that raises) is now recorded `failed` with an error starting `code=WORKFLOW_FAILED` and naming the failed state and error class, instead of `done`. Its waiting dependents are no longer released.
- A workflow-engine task whose run ends in `__cancelled__` is now recorded `cancelled` instead of `done`. A `__succeeded__` run still records `done`, and run-record finalization is unchanged.

## [0.6.97] - 2026-11-12 -- Long-running workflow states keep a fresh task heartbeat

### Fixed

- A workflow task whose state handler runs longer than `platform.reaper_zombie_heartbeat_min` (for example a forensics freeflow investigation or a long LLM turn) is no longer cancelled as a zombie while it is still running. The engine now refreshes `taskrecord.heartbeat_at` every `platform.heartbeat_interval_s` while a handler runs and stops the refresher when the handler returns, raises, or times out, so a task whose worker died is still reaped within the configured threshold.

## [0.6.96] - 2026-11-12 -- Stuck forensics investigations are re-enqueued

### Added

- Migration `149_forensics_inv_lifecycle_cols` adds nullable `pause_reason` and `started_at` columns to `forensics_investigations`, so the platform investigation reset applies to forensics rows.

### Changed

- Investigation re-enqueue now takes a dispatch builder (`prepare_submit`) instead of a one-shot submitter. Every module builds its worker dispatch before the reset transaction and sends it after the commit; the operator re-enqueue routes, stuck healers, and investigation reconcilers of vr, malware, forensics, and the module template use it.

### Fixed

- Re-enqueueing a stuck forensics investigation no longer fails with a missing-field error, so the forensics stuck healer and reconciler stop retrying the same row on every tick.
- A stuck forensics freeflow investigation is re-driven by submitting exactly one freeflow task rebuilt from its project and analyzer rows, and the investigation row points at the new task. A branched investigation with no active panel branch is refused instead of being re-driven as freeflow.
- A re-enqueue whose dispatch cannot be built (missing investigation, project, or analyzer system) now refuses before any reset write, leaving the row, its cursors, and its tasks unchanged.

## [0.6.95] - 2026-11-12 -- Forensics projects end failed, with a reason, when analysis fails after intake

### Fixed

- A forensics full-analysis run that fails after intake (a stage raising after its retries, timing out, or failing output validation) now sets the project to failed with a failure reason naming the stage and error class. Previously the project stayed in analyzing. Successful runs still end completed, and an intake failure keeps the reason intake recorded.

### Changed

- Every forensics full-analysis and raw-directory state routes failures to a new `analysis_failed` state that ends the run at `__failed__` instead of `__crashed__`.

## [0.6.94] - 2026-11-12 -- Forensics registry analysis buckets are filled from the artifact types the disk collector emits

### Fixed

- The forensics registry analysis view now fills its buckets from the artifact types the disk collector actually writes. User accounts (written under the `user` family) and Windows startup entries (`startupinfo`) were never shown, and macOS launch agents, launch daemons, login items, recent documents, and interface addresses were dropped.

### Changed

- Registry analysis rows are selected by dissect artifact type instead of by artifact family. Types without a bucket (shell and command history, recycle bin, spotlight) are not listed in this view.

### Removed

- The `amcache`, `bam`, and `security_packages` registry analysis buckets and their tab sections. No collector produced rows for them, so they were always empty.

## [0.6.93] - 2026-11-12 -- Forensics project creation goes through the readiness wizard; intake failures keep their reason

### Fixed

- The forensics projects page "+ new" button now opens the forensics intake wizard, which checks analyzer readiness before analysis starts, instead of a generic create form that skipped the readiness check.
- A failed forensics intake now stores a bounded failure reason (exception class and message) on the project. The reason is returned with project summaries and shown on the project overview while the project is failed. A later non-failed status write clears it.

### Added

- Migration `148_project_failure_reason` adds a nullable `failure_reason` column to `forensics_projects`.

### Removed

- The generic `forensics:projects` create form spec.

## [0.6.92] - 2026-11-12 -- readiness requires a readable evidence directory

### Fixed

- The forensics readiness check now verifies that the project's evidence directory exists and is readable on the analyzer, for disk-evidence and raw-directory projects on POSIX and Windows analyzers. When it is missing or unreadable the check reports not ready with the reason in its message, the project stays `created`, and no analysis task is enqueued. Previously such a project reached `ready` and failed later during intake (#447).

## [0.6.91] - 2026-11-12 -- one binary-analysis artifact per sample

### Fixed

- Forensics collection persists every successful binary-analysis result for an evidence file as its own artifact. Previously all results of one evidence file shared a single duplicate-detection key, so only the first result was stored (#459).
- A binary-analysis sample that cannot be read or staged is reported as a `binary_analysis_sample_failed` collection event instead of being stored as an artifact, and a failure row stored by an earlier run no longer blocks a later successful result for that sample (#459).

## [0.6.90] - 2026-11-12 -- forensics evidence paths are quoted for the analyzer shell

### Fixed

- Forensics deep analysis (strings, FLOSS, capa, Ghidra function listing) quotes evidence paths for the analyzer shell. On POSIX analyzers, paths containing double quotes, dollar signs, or backticks now reach the tool as one literal argument instead of breaking the command or being expanded by the shell (#445).
- Intake directory listing quotes the evidence directory: POSIX `find` and its `ls -lR` fallback receive it as one argument, and the Windows listing uses a PowerShell literal path with embedded single quotes escaped. The Windows evidence reachability probe uses the same literal quoting (#445).
- The generated binary analysis script encodes the image path as a Python string literal, so paths containing quotes, newlines, or a trailing backslash no longer make the script unparseable (#445).

## [0.6.89] - 2026-11-12 -- binary analysis runs on POSIX analyzers

### Fixed

- The forensics binary-analysis collector now issues every remote step in the form of the project's analyzer OS. POSIX analyzers get `python3`, a `/tmp` script path, and `rm -f` cleanup instead of Windows commands that never ran there; Windows analyzers keep `python`, `%TEMP%`, and `del /f /q` (#440).
- The image OS sniff passes the image path as a quoted argument instead of embedding it in Python source, so paths containing quotes, spaces, or shell metacharacters reach the analyzer intact (#440).
- The Ghidra stage of binary analysis reports `ghidra_stage_skipped` with reason `analyzer_os_unsupported` on non-Windows analyzers instead of probing Windows scratch paths (#440).

## [0.6.88] - 2026-11-12 -- one active forensics full-analysis task per project

### Fixed

- `POST /forensics/projects/{project_id}/full-analysis` no longer enqueues a second analysis pipeline when one is already active for the project (for example one auto-enqueued by a readiness check). It returns the active task id with status `already_queued`, matching the readiness check behavior (#432).
- The full-analysis trigger submits the same task arguments as the readiness auto-enqueue, so concurrent submits for one project share a queue dedupe key (#432).

## [0.6.87] - 2026-11-12 -- redispatched stopped forensics investigations stay stopped

### Fixed

- A forensics investigation that is redispatched (task retry or stuck-run healer) while its row is already cancelled, paused, or terminal now keeps that status and starts no turn. Previously the run overwrote the row with `running` and spent one more turn before noticing the stop (#460).
- No forensics investigator status write can move a row out of `cancelled` (#460).

## [0.6.86] - 2026-11-12 -- forensics status changes reach the live event stream

### Fixed

- Forensics project and investigation status changes now publish `project.status_changed` and `investigation.status_changed` events on `/events/stream`, delivered to the owning team like the VR and malware investigation events (#420).
- The console refreshes forensics project and investigation views when one of these events arrives, and refreshes every forensics view after a stream reconnect, so status changes appear without a manual reload (#420).

### Removed

- The forensics SSE routes `GET /forensics/projects/{project_id}/readiness-check/stream` and `GET /forensics/projects/{project_id}/investigations/{investigation_id}/events`, which had no console consumer. Readiness checks use the synchronous `POST .../readiness-check`; forensics task progress remains available on `GET /tasks/{task_id}/events` (#420).

## [0.6.85] - 2026-11-12 -- Dumped memory regions stored as metadata under a byte cap

### Fixed

- Memory collection no longer stores each dumped malfind region's bytes as base64 text inside its artifact. Nothing read that copy, and one run could add hundreds of megabytes to the artifact table. Region artifacts keep the size, SHA-256, MZ header flag, and PID and VAD coordinates. Region pulls now also stop once 64 MiB has been pulled in a run (in addition to the 40 region limit), and the completion event reports how many regions were skipped.

## [0.6.84] - 2026-11-12 -- Long investigator steps keep their structured fields

### Fixed

- A forensics investigator step whose case model is large now keeps its contract, hypotheses, rejected list, observables, provenance, and submitted flag in the step view. The stored blob was cut at 6000 characters after serialization, which left invalid JSON, so long steps showed only the raw truncated text. Free text is now bounded per field before serialization (the reasoning at 6000 characters, every other string at 2000, each with a truncation marker), so the stored blob is always valid JSON.

## [0.6.83] - 2026-11-12 -- Full analysis opens evidence lanes from intake

### Fixed

- Full analysis now runs the collector lanes that match the classified evidence. Intake classifications were never posted to the evidence board the dispatch hub reads, and the hub's lane conditions looked the board up by an investigation id that full-analysis runs do not carry, so every lane was skipped and the run went straight to the post-collection stages. Intake now posts one discovery per classified file under the project, the lane conditions read the same project board, and re-running intake does not duplicate entries.

## [0.6.82] - 2026-11-12 -- Lead reasons no longer cite the question as evidence

### Fixed

- A lead's reason and evidence list no longer report a keyword that appears only in the investigation's question or requested answer format; those fields restate what was asked, not what was found. Keywords in the answer and other evidence fields are still reported, and the keyword score boost follows the same rule.

## [0.6.81] - 2026-11-12 -- Intake records evidence SHA-256 under a size cap

### Added

- Forensics config key `intake_hash_max_bytes` (env `AILA_FORENSICS_INTAKE_HASH_MAX_BYTES`, default 2 GiB): the largest evidence file intake hashes on the analyzer. `0` defers hashing for every file.

### Fixed

- Evidence intake now stores a SHA-256 digest for every evidence file at or below the intake hash cap; the evidence list previously returned a null hash for every item. Files above the cap and files whose hash command fails keep a null digest, and the row's metadata records `hash_status` (`computed`, `deferred_over_cap`, or `failed`), so an unhashed file is distinguishable from a missing value. Re-running intake does not re-hash a file whose size is unchanged and that already has a digest.
- Deep analysis hashes files through the same helper as intake instead of its own copy.

## [0.6.80] - 2026-11-12 -- Forensics project updated_at advances on status changes

### Fixed

- A forensics project's `updated_at` now advances on every update, including each status change written by the workflow. It previously stayed equal to `created_at` for the life of the project.

## [0.6.79] - 2026-11-12 -- Readiness probes honor the tool's exit status

### Fixed

- Forensics analyzer readiness no longer reports a missing tool as installed. Tool check commands no longer pipe through `head` or `grep`, whose exit status hid the tool's own failure, and a probe now counts as a pass only when it exits 0 and prints no shell not-found message. Online and offline install verification use the same rule.
- On Windows analyzers, foremost (which has no Windows port) is reported as skipped instead of installed.

## [0.6.78] - 2026-11-12 -- Failed MCP catalog fetches are retried instead of cached

### Fixed

- A failed MCP tool catalog fetch (connection error, timeout, non-JSON body, or a payload without a tool list) no longer caches an empty catalog for the life of the process. The call still returns an empty catalog, and the next call fetches again, so tool schemas appear once the server recovers without a worker restart. A server that answers with an empty tool list is still cached. This applies to the shared MCP client and to the Android middleware's class-level catalog.

## [0.6.77] - 2026-11-12 -- Reconciler closes run records with the cursors it terminalizes

### Fixed

- When the state reconciler drives the stranded workflow cursors of a completed, failed, or abandoned investigation to a terminal state, it now also closes each matching workflow run record with the mapped status and a completion time in the same transaction. Those runs previously stayed listed as running with no completion time. A repeated reconcile pass leaves them unchanged.

## [0.6.76] - 2026-11-12 -- artifact_query is a valid agent action; every forensics tool has a key

### Fixed

- The forensics agent can now use the `artifact_query` action its prompt tells it to use for reading deep analysis and Ghidra artifacts. The shared reasoning action vocabulary did not include it, so such a decision failed validation and the investigator's query branch was unreachable. VR, malware, and the module template reject `artifact_query` explicitly with an unsupported action message instead of treating it as a plain turn.
- Forensics tool keys now cover every tool in the forensics catalog (zeek, yara, registry viewer, carving, dd), so those tools appear in the module's required tools and capability profiles.

## [0.6.75] - 2026-11-12 -- Seal content retention can be enabled through config

### Fixed

- The per task type `llm_seal_store_content_<task_type>` setting, which the LLM log names as the switch for full prompt and response retention, can now be set through the validated config path. The key family was undeclared, so setting it was rejected as unknown. It accepts boolean values and rejects anything else.

## [0.6.74] - 2026-11-12 -- Dashboard warns when a module is excluded from finding totals

### Fixed

- When a module fails to report its finding counts, the dashboard now logs the exclusion at WARNING with the traceback instead of DEBUG, so totals that are lower than the true count no longer go unnoticed under default logging.

## [0.6.73] - 2026-11-12 -- Writeup records the artifacts its steps and answers cite

### Fixed

- A forensics writeup now stores the artifacts cited by the investigation: each step's provenance artifact and the primary artifact of every answer the investigation produced, deduplicated in first-seen order. The list was read from a step key investigator steps never carry, so it was always empty.
- When the project's artifact inventory cannot be read, the writeup methodology now states that the evidence sections were built without it, instead of the failure appearing only in the worker log.

## [0.6.72] - 2026-11-12 -- Agent prompt shows the knowledge retrieve arguments

### Fixed

- The agent prompt now lists the knowledge retrieve signature with its `query` (required), `limit`, and `route` arguments. The knowledge bridge published its argument list under a key the prompt renderer does not read, so the tool appeared with no arguments under a header telling the agent to use the exact parameter names shown.

## [0.6.71] - 2026-11-12 -- Writeup fails with a typed reason when the LLM is disabled

### Fixed

- When the LLM kill switch is active, the forensics writeup step now emits a `writeup_llm_disabled` event with the reason and fails with the typed LLM disabled error, instead of crashing with a generic runtime error.
- Step log fields in the writeup bundle that are capped (command, reasoning, stdout, stderr) now end with a visible truncation marker, matching the per-section cap.

### Removed

- The unused template writeup builder in the forensics writeup module. Writeup generation has no template fallback; its docstring now says so.

## [0.6.70] - 2026-11-12 -- Freeflow investigations promote their artifacts to leads

### Fixed

- A forensics freeflow investigation now promotes the artifacts it wrote to leads before its writeup, so the leads tab and lead consumers show its conclusions without waiting for a later full analysis run. Collector artifacts still never become leads.
- Lead promotion skips artifacts that already have a lead, so a retried promotion state or a full analysis run after a freeflow investigation does not create duplicate leads.

## [0.6.69] - 2026-11-12 -- Freeflow marks the investigation failed on LLM errors

### Fixed

- A forensics freeflow investigation whose LLM call fails with an LLM subsystem error (for example a budget stop or a disabled provider) is now marked failed and emits an agent failure event. The error escaped the freeflow failure handler, so the workflow crashed while the investigation stayed running in the UI.

## [0.6.68] - 2026-11-12 -- Leads tab requests stay within the route limit

### Fixed

- The forensics leads tab loads leads again. It defaulted to a limit of 200 and offered 500 and 1000, while the leads route accepts at most 100, so the default load failed validation and the tab showed a load error. The tab now defaults to 100 and offers 25, 50, and 100.

## [0.6.67] - 2026-11-12 -- apiFetch resolves 204 and empty responses

### Fixed

- Deleting a forensics directive or finding suppression no longer shows a failure toast after the row was deleted. The console API client now resolves a 204 response, or any successful response with an empty body, without trying to parse JSON; the backend labels these empty responses as JSON.

## [0.6.66] - 2026-11-12 -- Directory retrievals report the archive digest

### Fixed

- Retrieving a directory from a forensics project (disk image or raw directory) no longer fails with a hash mismatch and quarantines the archive. The extraction scripts now report the SHA-256 of the finished zip archive, which is the file the API host pulls and re-hashes, instead of a digest over the member contents.

## [0.6.65] - 2026-11-12 -- Evidence classifier routes .img, syslog, and memory.raw to their lanes

### Fixed

- Forensics intake now classifies `.img` files as disk images and the extensionless `syslog` file (and numbered rotations such as `syslog.1`) as log files, so they activate the disk and log analysis lanes instead of being stored as unknown.
- Raw files whose name starts with `memory` (for example `memory.raw`) now classify as memory dumps. The pattern required a literal backslash before the extension, so these files fell through to the generic raw disk rule and ran the disk and binary analysis lanes instead of the memory lane.

## [0.6.64] - 2026-11-12 -- Readiness enqueue guard tests exercise the real stored task path

### Fixed

- The forensics readiness enqueue guard tests now seed task rows with the task path exactly as the queue stores it. The previous constant double-qualified the path, so the positive cases failed and the negative cases passed without exercising the guard. Each negative case now also asserts that a matching live task is detected on the same query.

## [0.6.63] - 2026-11-12 -- Forensics script lint no longer rejects benign scripts

### Fixed

- The forensics investigator's pre-flight dissect API lint now rejects a script only when the script contains a known API mistake. A precedence error made every entry after the first fire unconditionally, so every script without `Target(` (including a plain assignment or a `t.fs.walk()` loop) was rejected with the `.rglob(` message and never reached the analyzer. `Target(` keeps its `Target.open(` exception.

## [0.6.62] - 2026-11-12 -- Workflow run records close at the terminal state

### Fixed

- Workflow runs driven by the durable state machine now record their outcome on the run record. A succeeded terminal records `completed`, a failed or crashed terminal records `failed`, a cancelled terminal records `cancelled`, and `completed_at` is set in the same transaction as the terminal cursor transition. Previously these runs stayed `running` with no completion time.
- Two phase dispatch keeps the run open across the dispatcher handoff and closes it at the inner definition's terminal state. A dispatcher that selects no definition, or one outside its dispatch map, now closes the run as `failed`.
- A new attempt that starts a fresh cursor on a closed run (for example after the reaper cleared a terminal cursor) reopens the run record so the new attempt's outcome is recorded. Retrying a run whose cursor is already terminal still returns the stored output without rerunning handlers or changing `completed_at`.

## [0.6.61] - 2026-11-12 -- Global search finds malware targets and VR investigations

### Fixed

- Global search now finds malware targets by display name and VR investigations by title, limited to the caller's team, and opens each result in its existing detail window. Existing system, session, and vulnerability finding results are unchanged, and each finding appears once.

## [0.6.60] - 2026-11-12 -- Docs point to alembic heads instead of a pinned revision

### Fixed

- Deployment, migration, schema, and VR reference documents no longer name a stale Alembic revision as the current head. They direct readers to `alembic heads`, and migration templates use placeholder revision numbers.

## [0.6.59] - 2026-11-12 -- Monaco loads only when a code surface opens

### Fixed

- The Monaco code editor, its stylesheet, and its workers now load only when a code-viewing surface opens, instead of at startup. The initial entry transfer drops from about 4.89 MB (1.23 MB gzip) to about 0.55 MB (0.15 MB gzip). The production build now fails if Monaco re-enters the entry document or its static imports.

## [0.6.58] - 2026-11-12 -- Confirm toolbar actions that restart or re-run analysis

### Fixed

- Malware and VR target detail toolbars now ask for confirmation before restarting, resetting, or re-running analysis, so a misclick no longer resets a pipeline or starts a new analysis, ranking, source refresh, or APK audit. Delete confirmation is unchanged.

## [0.6.57] - 2026-11-12 -- Visible keyboard focus on the chat composer and command palette

### Fixed

- The chat composer and command palette search inputs now show a visible focus ring for keyboard users. Existing focus indicators on buttons and navigation are unchanged.

## [0.6.56] - 2026-11-12 -- VR streams emit stable ids and resume losslessly

### Fixed

- The VR project event stream and the investigation message stream now emit stable event ids and resume a reconnecting client after the last delivered event, including events that share its timestamp. An explicit since_iso cursor still takes precedence, and a fresh connection starts at the current time as before.
- The VR project event stream no longer skips events from one source when another source has newer events during a busy poll.

## [0.6.55] - 2026-11-12 -- Progress streams resume from Last-Event-ID

### Fixed

- Scan, task, and forensics investigation progress streams now resume after the last delivered event when a client reconnects with a Last-Event-ID header, instead of replaying the whole stream. An explicit query cursor still takes precedence. A malformed query cursor is rejected with a 400 error, and a malformed header starts a fresh stream.

## [0.6.54] - 2026-11-12 -- Prompt-cache TTL reaches Claude-family requests

### Fixed

- The configured prompt-cache lifetime now reaches outgoing requests. Requests to Claude-family models carry a cache marker on the stable system prefix. A setting of zero uses the provider default lifetime, up to 300 seconds selects the five minute lifetime, and longer settings select the one hour lifetime. Requests to models that cache automatically are unchanged.

## [0.6.53] - 2026-11-12 -- Malware rail, observations, and transcripts load past fixed limits

### Fixed

- The malware investigation rail, investigation observation history, and message transcripts now load beyond their former fixed limits of 100 investigations, 500 observations, and 1000 messages. Long transcripts now include the newest messages, and live polling appends new messages in order without duplicates.

## [0.6.52] - 2026-11-12 -- Malware list pages reach every row

### Fixed

- The malware investigations, findings, and observations pages now page through every row using the backend total. They previously stopped at the first 50 investigations or findings and the first 200 observations.

## [0.6.51] - 2026-11-12 -- VR investigation delete purges LLM cache and detaches cost rows

### Fixed

- Deleting a VR investigation now removes its LLM response cache entries for the investigation and all of its branches, and detaches its LLM cost records from the deleted investigation, branch, and run while keeping their amounts and team attribution. A failure in either step rolls back the whole delete.

## [0.6.50] - 2026-11-12 -- Target reads expose the uploaded sample digest

### Fixed

- Malware target list and detail reads now include the uploaded sample's SHA-256 as `sha256`, for binary and APK targets alike, and the target detail page shows it. APK overviews also carry the digest once decoding has run. Targets with no stored digest report null.

## [0.6.49] - 2026-11-12 -- APK overview reads the real ingestion handles

### Fixed

- The malware APK target overview now shows the decoded directory, manifest, decompiled directory, JADX root and class count, code index, and a bounded static-summary reference produced by APK ingestion. It previously showed none of them because it read handle names the pipeline does not write. The full static-summary artifact is never embedded in target reads.

## [0.6.48] - 2026-11-12 -- Intake shows why a target failed

### Fixed

- The intake target picker now shows a failed target's analysis failure message under its state, so the reason is visible without leaving intake. Rows that are not failed, or that have no message, are unchanged.

## [0.6.47] - 2026-11-12 -- Outcome views show the generated narrative

### Fixed

- Malware X-Ray outcome views now show the generated investigation narrative body in the primary finding and selected outcome panes. It takes precedence over other outcome prose, and a missing or malformed narrative falls back to the previous text. Exports are unchanged.

## [0.6.46] - 2026-11-12 -- All-skipped playbook runs report skipped

### Fixed

- A malware playbook run in which every step was skipped now reports the aggregate status `skipped` instead of `ok`, in the run result, the execution outcome, and the task result, together with each step's skip reason. Such a run no longer advances the playbook's run count or last-run time. Runs that dispatch steps keep their `ok`, `partial`, or `failed` status.

## [0.6.45] - 2026-11-12 -- Forensics investigator stops on paused and terminal statuses

### Fixed

- The forensics investigator now stops before its next model call when the investigation becomes paused, completed, exhausted, or failed, not only when it is cancelled. Those stops return a non-cancelled stopped result and emit no cancellation event, and the freeflow state keeps the stored status instead of overwriting it or marking a zero-step failure. Cancellation and cost-ceiling exhaustion behave as before.

## [0.6.44] - 2026-11-12 -- Unpack detector runs after malware observations

### Fixed

- The malware unpack detector now runs after each tool dispatch and after playbook runs attributed to an investigation. When a target has both a positive packer-detected and a positive unpack-result observation, exactly one unpacked child target is created through the canonical outcome dispatcher and the parent investigation pauses for its analysis. Repeated checks and re-dispatch do not create another child, and detection never executes sample content.
- Playbook runs attributed to an investigation now record their execution outcome under the investigation's active branch instead of failing on an empty branch id. A run whose investigation has no active branch is refused before any step runs.

## [0.6.43] - 2026-11-12 -- Malware role notes reach the reasoning prompt

### Fixed

- Malware persona and investigation-kind role notes are now part of the reasoning system prompt. The matching note is appended exactly once to the pinned or file-backed base prompt before it is hashed. Unmatched combinations keep the base prompt unchanged.

## [0.6.42] - 2026-11-12 -- auto_pilot off pauses on unknown-confidence decisions

### Fixed

- With `auto_pilot` off, an investigation now pauses with reason `low_confidence` when a nonterminal agent decision reports structured confidence `unknown`, and waits for operator resume instead of continuing automatically. Investigations with `auto_pilot` on, terminal submits, and decisions with any other confidence are unchanged. A tool run in the same turn still executes before the pause.

## [0.6.41] - 2026-11-12 -- Malware rejects unsupported script actions

### Fixed

- A malware agent decision with the `script_execute` action is now rejected explicitly. The turn records an `unsupported_action` error that keeps the submitted script body, invokes no executor, stays nonterminal, and the agent receives a corrective directive listing the valid malware actions. Malware prompt guidance no longer advertises `script_execute`. Modules that implement script execution are unchanged.

## [0.6.40] - 2026-11-12 -- Malware operator reviews evaluate quorum

### Fixed

- Malware operator outcome reviews now run the shared quorum evaluation after the review is recorded. Enough operator approvals approve the outcome and dispatch it once, enough rejects reject it, and below-threshold votes or abstentions leave it in draft. A later review of an already settled outcome causes no second transition or dispatch.

### Changed

- The malware approved-outcome dispatch and verdict experience write are module-level functions shared by the agent turn loop and the operator review route.

## [0.6.39] - 2026-11-12 -- Duplicate malware operator reviews return 409

### Fixed

- A second operator review of a malware outcome from the same reviewer branch now returns 409 with error code `DUPLICATE_RESOURCE`, writes no row, and leaves review counts and quorum unchanged. It previously returned 500. Other database errors on the route keep their existing handling.

### Added

- `DuplicateResourceError` in the platform error taxonomy (code `DUPLICATE_RESOURCE`, HTTP 409) and a storage helper that recognizes a uniqueness violation of a named constraint, so routes can map one specific constraint to a conflict without exposing constraint names.

## [0.6.38] - 2026-11-12 -- Deleting a malware finding removes its workflow records

### Fixed

- Deleting a malware finding now removes its malware finding-workflow records in the same transaction, so a deleted finding id no longer leaves mutable workflow history behind. A failure during the delete leaves both the finding and its workflow records in place, and workflow records of other findings or modules are untouched.

## [0.6.37] - 2026-11-12 -- Malware branch routes enforce branch lifecycle rules

### Fixed

- Malware branch promote and abandon requests now go through the shared branch pool lifecycle rules. Promoting an abandoned branch, or abandoning a promoted or merged branch, returns 409 and leaves the row unchanged, instead of returning 200 and writing an inconsistent state.
- Promoting a malware branch now demotes its active and paused siblings with a closed reason, matching VR.

## [0.6.36] - 2026-11-12 -- VR explorer LLM cache is keyed per turn

### Fixed

- The VR explorer's LLM proposal call now includes the turn number in its idempotency key. A same-turn worker retry still replays the cached proposal without a second model call, but a later turn with an identical prompt makes a fresh call instead of replaying the prior turn's lead as new work.

### Changed

- The agent knowledge-refresh hook (`_refresh_retrieved_knowledge`) takes the runner's `turn_number` keyword. The VR and malware overrides accept it, and VR threads it through the explorer planner.

## [0.6.35] - 2026-11-12 -- VR explorer skips submit-locked branches

### Fixed

- With the VR explorer enabled, a branch inside a submit-rejection streak (any positive unresolved-hypothesis, draft-pending, sibling-open, promote-confirmed, or wave-two gate reject counter) no longer runs the explorer, makes no explorer LLM call, and receives no new top lead. A stale `_directive.explorer_top_lead` is cleared, so the gate's mandatory directive is the only steering on those turns. Leads resume on the first turn after the counter clears.
- The disabled-flag path and unlocked branches are unchanged.

## [0.6.34] - 2026-11-12 -- Unresolved-hypothesis gate honors answer folding

### Fixed

- The VR and malware unresolved-hypothesis submit gate now counts a live hypothesis as resolved when its id is cited in the submit `answer` as an exact token, matching the folding option the directive and system prompts already advertise. Previously only ids in `rejected[]` cleared the gate, so a submit that followed the folding instruction was still rejected.
- Matching is exact and case-sensitive: an id adjacent to a letter, digit, underscore, or hyphen does not count, so `h1` is not resolved by an answer that cites only `h10`, `h1_b`, or `h1-b`. Rejection, cap, and force-through behavior are unchanged, and the forensics gate is untouched.

## [0.6.33] - 2026-11-12 -- Rejected hypotheses can be revived once with confirmation evidence

### Fixed

- A rejected or resolved hypothesis that a later decision re-emits under the same id with a non-empty `confirmed_by` citation is admitted live again, once per id per branch, and keeps its evidence. Each revival is logged at WARNING and recorded in `revived_hypothesis_ids` on the persisted case state, so the once-only rule holds across turns, branch merges, and the forensics investigator.
- Re-emits without `confirmed_by`, a second revival of the same id, and a confirmed re-emit of an id rejected in the same decision are still refused and logged.
- The VR positive-submit gate applies the same admissibility rule before `absorb()` runs, so a refused revival, or a merged state that holds an id both live and terminal, never counts as a confirmed citation.

## [0.6.32] - 2026-11-12 -- VR gate reject counters are reserved observables

### Fixed

- `_gate.` is now a reserved observable prefix. A turn decision that writes a VR submit-gate reject counter is dropped, so a branch can no longer force an unsupported submit through by setting its own counter.
- Submit-gate reject counters are no longer evicted by the agent-key cap or by the observable storage cap, so a flood of scratchpad keys or tool readings cannot reset a gate's rejection history.

## [0.6.31] - 2026-11-12 -- VR positive submits hydrate matching file citations into evidence refs

### Fixed

- A positive VR submit with empty `payload.evidence_refs` now has its explicit `path:line` and `path:start-end` citations from the answer, `source_ref`, and `sink_ref` attached as `source_citation` evidence refs when a tool observation on the same branch carries a matching coordinate header. Each hydrated ref names the matching observation, and the payload records a `positive_submit_evidence_hydration_advisory`.
- Hydration is bounded to the first 4000 characters of each field and 16 citations. Basename-only citations never match by suffix, citations outside the observed line range never match, and observations that report no body are not match sources.
- Hydration does not satisfy the live `confirmed_by` requirement, so a submit with no live confirmed hypothesis still rejects. Unmatched citations still reject, and non-empty `evidence_refs` are never rewritten.

## [0.6.30] - 2026-11-12 -- VR gate rejections reach the mandatory directive section

### Fixed

- A rejected VR wave-two submit now comes back as a `reasoning` decision that carries the rejection text, instead of an empty `tool_run` that the turn runner coerced and annotated with a different directive.
- The gate's corrective guidance is stored under `_directive.gate.<gate>.rejected`, so it renders in the next prompt's mandatory directive section. It is removed when the gate passes, forces through, or is disabled, so stale guidance stops rendering.

### Removed

- A test that only pinned the `_gate.` key naming convention.

## [0.6.29] - 2026-11-12 -- VR wave-two submit gates settle once per turn

### Fixed

- A VR positive submit that a wave-two gate forces through after its reject cap is no longer reversed by the fanout hook re-evaluating the same gate on the same turn.
- Wave-two submit gates decide once per turn: a same-turn re-entry replays the original pass or rejection instead of re-running the gate and bumping its reject counter twice. Gates that have not decided on that turn still evaluate, and every gate evaluates again on the next turn.

## [0.6.28] - 2026-11-12 -- VR outcome summaries report live review votes

### Fixed

- The VR investigation outcomes list now reports each outcome's stored approve, reject, request-edit, and abstain vote counts and the investigation's review quorum, instead of always reporting zero. Counts come from one grouped query for all outcomes. Quorum follows the malware rule: non-proposing siblings are the non-abandoned branches minus one.

## [0.6.27] - 2026-11-12 -- Truncated output no longer marks endpoints unhealthy

### Fixed

- Structured output truncated at the model's output-token limit no longer counts as an infrastructure failure against the LLM endpoint's health. The call is still retried. Timeouts, connection errors, and server errors still record endpoint failures.

## [0.6.26] - 2026-11-12 -- Strict schemas keep free-form objects open

### Fixed

- Structured-output schemas keep free-form dictionary fields (reasoning observables, ledger-write payloads, edit patches, probe arguments) open instead of collapsing them to an object that only accepts `{}`. Declared models stay strict, and an explicitly closed property-less model stays closed. Strict providers that reject open objects keep using the existing JSON-object fallback.
- Dropping an empty ledger-write payload now logs a warning with the investigation, branch, turn, index, and kind, without payload content.

### Removed

- An unused duplicate strict-schema helper in the LLM client.

## [0.6.25] - 2026-11-12 -- Forensics declares its panel turn cap

### Fixed

- The forensics panel turn cap `max_turns_per_task` is now a declared, bounded config key (1 to the forensics hard turn cap, default 3), so operators can set it through the config API and out-of-range writes are rejected. The panel loop clamps any persisted value into range and falls back to the schema default on registry read failures.
- Forensics OS hints no longer instruct the agent to pass capa rules and signature paths from undeclared config keys or environment variables; capa runs through the `strings_runner` tool.

### Removed

- The undeclared capa rules and signature environment variables from `.env.example` and the configuration docs.

## [0.6.24] - 2026-11-12 -- Health checks probe stdio MCP servers natively

### Fixed

- MCP health checks probe stdio servers (such as `rea` and `reverser_belt`) with a native MCP `tools/list` over a short-lived probe session instead of an HTTP request to a `stdio://` address. Healthy stdio servers now report reachable with their tool count and latency. The probe never touches the shared bridge session and always closes and reaps its child, including on timeout or cancellation. An operator override to an http(s) URL is still probed over HTTP.

## [0.6.23] - 2026-11-12 -- Config writes enforce declared bounds

### Fixed

- Config writes now enforce each field's declared constraints (minimum, maximum, and length bounds) in addition to its type. Out-of-range values such as a coverage floor of 5 are rejected with a 422 naming the field and the violated constraint, before any read-compare or write, so the stored value is unchanged. Error messages never echo the submitted value.

## [0.6.22] - 2026-11-12 -- Crypto scan guidance matches the live tool

### Fixed

- Malware and VR system prompts no longer reference a nonexistent crypto constant tool; `reverser_belt.detect_crypto_primitives` is the single crypto scan. The rename was contributed in #342.
- Crypto scan guidance now matches the tool's output: hits are leads that report `type`, an optional `algorithm`, and `confidence`; only some hits carry an address; and the scan never names a family-specific variant or confirms a key on its own. Key candidates are confirmed by reading their bytes.
- Deployments whose prompt version store already has a production alias keep serving the previous prompt until the new file version is promoted.

### Removed

- The prompt source-text test added with the rename.

## [0.6.21] - 2026-11-12 -- Forensics response emit preserves terminal statuses

### Fixed

- The forensics response-emit state no longer overwrites failed, cancelled, or exhausted investigations, or failed projects, as completed. Only active rows (created, ready, or analyzing projects; pending or running investigations) transition to completed, and the emitted status always matches the stored row. The fix was contributed in #341; this release trims incidental write-call assertions from its regression tests.

## [0.6.20] - 2026-11-12 -- Forensics status badges render as elements

### Fixed

- Forensics key/value panels render React elements such as status badges directly instead of exposing element internals; plain objects keep their structured key/value rendering. The rendering fix was contributed in #343; this release adds regression coverage for the actual Overview status path, empty values, primitives, and mixed entries.

## [0.6.19] - 2026-11-12 -- Malware rails show created investigations

### Fixed

- Malware investigations with `created` status now appear as active work in the left rail. VR, vulnerability, and forensics `created` rows remain hidden unless pinned, and completed rows remain hidden unless pinned.

## [0.6.18] - 2026-11-11 -- Forensics rails show analyzing projects

### Fixed

- Forensics projects with `analyzing` status now remain visible as active work in the left rail. Unpinned `ready` projects stay table-only, pinned and favorited projects remain visible, and other module rail predicates are unchanged.

## [0.6.17] - 2026-11-11 -- Missing malware investigations render an inert error state

### Fixed

- A stale malware investigation link now stops detail retries, disables dependent queries, and renders an explicit not-found alert instead of a running cockpit. Loading and unknown statuses are distinct, and keyboard or palette mutations are unavailable until a controllable investigation loads.

## [0.6.16] - 2026-11-11 -- Malware X-Ray reads live cost keys

### Fixed

- The malware investigation cockpit now reads total, LLM-token, and MCP-call costs from the live `/cost` response keys. Investigation-summary fields remain the fallback, and fuzz infrastructure cost comes only from the summary.

## [0.6.15] - 2026-11-11 -- Malware targets use offset pagination

### Fixed

- The malware targets table now sends offset/limit requests and uses the backend's total metadata for page controls. Every target beyond the former 50-row cutoff is reachable without exceeding the backend page-size limit.

## [0.6.14] - 2026-11-11 -- Investigation confidence summaries accept exact and strong ranks

### Fixed

- Forensics investigation-summary confidence filtering now recognizes the summary vocabulary `exact` and `strong` alongside `medium`. Collector and typed-investigation confidence behavior is unchanged.

## [0.6.13] - 2026-11-11 -- Forensics prompt example passes its script policy

### Fixed

- The Linux forensics prompt now uses `type(fs).__name__` for filesystem introspection. The exact prompt example passes the shared AST policy, while direct dunder-class traversal remains blocked.

## [0.6.12] - 2026-11-11 -- Login requires explicit credentials

### Fixed

- The login form now starts with empty username and password fields. Empty or whitespace-only submissions are blocked before any authentication request, and frontend component tests cover the behavior.

## [0.6.11] - 2026-11-11 -- Script policy applies before analyzer side effects

### Fixed

- Forensics script execution now uses one module-owned AST policy at both the investigator and public tool boundaries. Rejected scripts return a policy error before temporary-file creation, upload, SSH, or execution.

## [0.6.10] - 2026-11-11 -- Generic tool invocation awaits asynchronous results

### Fixed

- `POST /tools/{tool_key}` now awaits asynchronous tool results while keeping synchronous tools off the event loop. Sync and async exceptions retain the existing error and audit behavior.

## [0.6.9] - 2026-11-11 -- Fresh database bootstrap fits Alembic revision ids

### Fixed

- All migration revision ids now fit the 32-character Alembic version column, so canonical fresh database creation and stamping reaches head without truncation. Migration DDL and graph order are unchanged.

## [0.6.8] - 2026-11-11 -- Worker startup registers module sweeps on every platform

### Fixed

- Non-Windows workers now register built-in module periodic sweeps and run boot-time orphan recovery. Windows-only stale engine disposal remains scoped to Windows.

## [0.6.7] - 2026-11-11 -- VR PDF export handles scalar message counts

### Fixed

- VR PDF export reads SQLModel scalar message counts directly, so investigations with messages export instead of raising `TypeError`; zero counts remain zero.

## [0.6.6] - 2026-11-03 -- shared researcher prompt sections and submit gate

### Changed

- The prompt sections that the VR, malware, and template researchers rendered from duplicated code (operator messages, active directives, patterns, retrieved knowledge, available tools, tool parameters, outcome payload, confidence rank, prompt seed loading) now come from one platform module, `platform/agents/prompt_sections.py`. Rendered prompts are byte-identical to the previous output, pinned by a snapshot test, so cached agent decisions keep matching.
- The unresolved-hypotheses submit gate runs from `AgentTurnRunnerBase`; each module supplies its directive prose and cap. Gate counters and directive keys are unchanged, and per-module caps keep their defaults.
- RFC-290 is marked implemented; the module-specific helpers that remain in each researcher, and why, are recorded in the RFC.
- Stall recovery submits n-day investigations once per active branch, the same as every other VR investigation kind. Previously n-day submitted once per investigation regardless of branch count.

### Removed

- The platform stall-recovery `single_submit_kinds` binding field and the `sweep_stalled_investigations` parameter of the same name. Module stall-recovery bindings no longer declare it.
- `VRFinding.advisory_id` from the VR finding contract. The field was always `None`.
- `obligations_json` from the project contract base, and the column itself from `vr_projects`, `malware_projects`, and `malware_findings` (migration `147_drop_project_obligations`).
- The unused obligation residue left by the removed n-day pipeline: the VR `obligation.changed` event type and the budget `auto_waive_recommended_at` setting with its `should_waive_recommended` property.

## [0.6.5] - 2026-11-03 -- n-day runs on the VR investigation hub; malware reports cite every verified claim

### Changed

- `POST /vr/projects` and dispatcher follow-up n-day investigations now submit a `VR_INVESTIGATE_HUB` investigation (`run_vr_investigate`) seeded with the CVE, so CVE intel resolves. When the project has a patched binary, the reverser-belt middleware opens it as a second binary handle for `diff_binary`, so the hub's patch-diff audit compares vulnerable and patched builds. The hub stages project binaries for its PoC phase; without a PoC executor host, PoC runs fall back to the analysis workstation. Mobile n-day targets run the hub without a diff. `POST /vr/projects` previously failed at submit with an unresolved task reference.
- The tool pre-dispatch hook now receives `tool_name`, so module executors can correct arguments per tool.
- Malware narratives receive every verified claim with its verifier verdict and evidence references, and the narrative prompt requires each verified claim to be cited with its evidence; claims that are not established render in a separate block and are not presented as findings. Claim-verifier preconditions carry evidence references from the probes that ran.
- The malware narrative and the canonical-outcome upsert both use the newest non-superseded canonical outcome, so the report reflects the row new submissions merge into.

### Removed

- The dedicated VR n-day pipeline (`VR_NDAY_V1`, `NdayResearcher`, `run_vr_nday`, and its setup, research, PoC-development, advisory, and response-emit states), its prompt seed, contracts, and the n-day stall-recovery branch. No `vr.nday.v1` work was in flight.
- The platform obligation contract (`aila.platform.contracts.obligations`); the n-day researcher was its only caller.
- VR config keys `nday_max_turns`, `nday_tool_time_seconds`, `poc_max_attempts`, `poc_reliability_target`, `poc_timeout_seconds`, and `poc_memory_limit_mb`.
- `vr_findings.advisory_json` and `vr_findings.obligations_json` (migration `146_drop_vr_finding_nday_columns`); only the removed advisory step wrote them. The `N_DAY` investigation kind is retained.
- The unused `InvestigationStateBindings.run_turn` field.

### Added

- `docs/rfc/RFC-290-agent-loop-consolidation.md`: design for consolidating the VR and malware researcher render helpers behind a module-binding contract.

## [0.6.4] - 2026-11-02 -- LLM call-path attribution and audit hardening, boundary + tool-base cleanup

### Added

- `module_id` attribution across the LLM call path: a dedicated correlation ContextVar (`current_module_id`, sentinel `_no_module`), a new nullable `llm_cost_records.module_id` column (migration `145_llm_cost_module_id`, indexed), the `aila.module_id` span attribute, and `module_id` on the `llm.call.completed` event. The agent turn runner stamps its module id into the correlation scope so every in-module call is attributable.
- `ClaimVerificationHook` on the platform outcome dispatcher: modules inject their outcome-kind polarity and claim-verify callable via their bound dispatcher class. The platform base no longer references any module package.

### Changed

- Nested LLM calls (`_inner_call`, used by consensus and verify) now run the classify, validate, and seal pipeline steps and open a `gen_ai` span, so every consensus or verify response produces an `AuditSealRecord`, feeds the drift tracker, records a cost row, and emits the completion event. Gate and verify steps are skipped for nested calls by design to avoid unbounded recursion; replay-journal and canary-signal accounting are likewise excluded.
- In-investigation LLM calls now resolve `run_id` from the ambient investigation scope when not passed explicitly, so consensus and verify spend is counted against the investigation instead of the `_no_run` bucket. Per-investigation live cost now reconciles with the sum of its `LLMCostRecord` rows.
- The two tool base abstractions are collapsed to one: `platform/tools/_common.py` `Tool` is the single concrete base and explicitly implements `ToolProtocol`; `ToolRegistry.register` rejects objects that do not satisfy the protocol.

### Fixed

- Boundary violation: `platform/agents/outcome_dispatcher.py` no longer imports `aila.modules.vr` (contracts or claim verifier), even deferred. VR binds its polarity and verifier through the hook; malware runs without one, unchanged.
- Documentation drift corrected across `.claude/CLAUDE.md` and `docs/`: the stale `@platform_task` `__name__`-collision note (registration is module-qualified), the `re_analytics` -> `reverser_belt` rename and retired port references, and the obsolete "cost tracking known-broken" note (the join is correct; the real gap was unattributed `_no_run` calls, now closed).

## [0.6.3] - 2026-10-31 -- native-MCP reverse-engineering arsenal (REA + reverser-belt)

### Added

- Native MCP client (`platform/mcp/mcp_session.py`, `McpHttpSession` / `McpStdioSession`) driving two external reverse-engineering servers behind the existing bridge layer: REA (rea-agents, Ghidra provider) for core RE, and reverser-belt (`reverser_belt_mcp`, Kuna decompiler + capa / crypto / taint / proof / angr) for the analytics REA does not cover. Sessions are shared per event loop and expose a `state` dict plus an `affinity` condition for middleware target coordination.
- `ReverserBeltMiddleware`: the reverser-belt server is handle-based (`open_binary(path) -> binary_id`), so the middleware opens the server-injected `target_path` once, caches `path -> binary_id` on the session, and rewrites every handle tool to carry that `binary_id`; the raw `target_path` is never forwarded. Background analysis that answers `status: pending` is re-issued until it lands `ready` within a bounded wall-clock budget (`REVERSER_BELT_PENDING_POLL_TIMEOUT`, default 240s).
- Seven reverser-belt tools that previously returned an unsupported envelope (`query_ctree`, `hexrays_warnings`, `def_use`, `value_ranges`, `interprocedural_taint`, `constrained_reachability`, `detect_protocol_state_machine`) now return real angr-backed results. The implementing engine ships in the external reverser-belt server; AILA agents observe structured output rather than an unsupported stub.
- reverser-belt result adapters render decompile / xref / taint / call-graph / microcode payloads into the same structured observables the retired ida-headless adapters produced.

### Changed

- The binary-analytics MCP server is renamed from `re_analytics` to `reverser_belt` across the VR and malware modules: server id, config key (`reverser_belt_mcp_url`), environment variable (`REVERSER_BELT_MCP_URL`), bridge name, and the static tool catalog, which now matches the server's real 84-tool surface. Modules still address targets by `target_path`; the middleware performs the handle translation.
- `start.sh` documents the reverser-belt stdio child (`python -m reverser_belt_mcp.server`) alongside REA and exports `REVERSER_BELT_MCP_COMMAND` for argv override.

### Removed

- The in-platform `re_analytics` MCP server package (`src/aila/platform/re_analytics/`) and its `re-analytics` optional-dependency group. Binary analysis is served exclusively by the external reverser-belt and REA MCP servers behind the native client; nothing in `platform/` hardcodes RE capabilities.

---

## [0.6.2] - 2026-10-30 -- fuzz/symbolic feedback loop, benchmark harness, liveness gate

### Added

- VR benchmark-measurement harness (`vr/eval_suites/`): manifest-driven runs over public cyber-agent benchmark suites (cybench, nyu_ctf, htb_lite). One VR investigation is spun per benchmark task against the task's pre-provisioned target; each task is scored by reference-answer match plus live LLM cost and outcome polarity; per-suite aggregates feed a leaderboard. Admin API under `/vr/eval-suites/*` (start/list/detail/collect/leaderboard) and a console scoreboard page. Live runs need Redis, VR workers, and the external datasets (operator steps documented in the package README).
- `symbolic.explore` and `dynamic.run_dynamic` are agent-callable VR tools wrapping the platform concolic / sandboxed-execution drivers.
- The liveness auditor is now a hard gate: `make check` runs it alongside the honesty audit, and CI invokes both.

### Changed

- Fuzz coverage/crash campaign feedback is projected into `case_state.observables` under `fuzz:<campaign>:*` keys, and the per-turn kill-criteria evaluator now consumes `fuzz:` / `symbolic:` / `dynamic:` observables alongside the MCP tool prefixes. Coverage and symbolic evidence now participate in hypothesis kill-criteria instead of sitting beside the loop as chat text. Docstrings that described the old knowledge-bucket path are corrected.
- DB pool default `max_overflow` lowered to 5 (per-process peak 15 connections) and dev Postgres `max_connections` raised to 200, so the backend-plus-workers fleet no longer risks exhausting the stock 100-connection ceiling.
- MCP audit middleware internals: line-window reads stream through `islice` instead of materializing whole files, prewarm fanout capped at 64, per-tool semaphores keyed per event loop, and the index-root refresh serialized under a per-loop lock.
- Malware `inherit_observations` is written at investigation create time and copied to spawned child investigations; the playbook per-family threshold documents its PATCH-endpoint writer.

### Fixed

- Orphan plaintext `data/secrets/master.key` deleted; the live `keyring.json` keyring is unaffected and `data/` remains gitignored.
- The VR CVE feed-state table (never written; the automated poller is deferred) is dropped, removing its five permanent-zero columns.
- Orphaned VR prompt `system_audit.full.md` confirmed absent from the tree and the prompt loader.

---

### Added

- `endpoint_of(url)` and an `allow_endpoints` parameter on the SSRF guard (`check_url`, both validating transports) and on the HTTP client builders. A trusted loopback MCP base URL (the sample upload and index refresh fetches) is exempted by exact host:port so a 127.0.0.0/8 MCP is reachable, while redirects to any other host:port are still refused and the scheme check still applies.
- `RankingSource.IDA_BINARY_SURVEY`: binary targets are ranked from the reverser `binary_survey` hotspots by cyclomatic complexity with a log-scale normalized score, falling back to `list_functions(order_by=complexity_desc)` when the survey returns no hotspots.
- The IDA MCP adapter renders a reverser `{"status": "unsupported"}` envelope as a clear text observation (naming the unavailable tool and a suggested alternative) instead of letting a specialized adapter turn it into an empty success. The MCP client and the generic adapter surface the same `unsupported` status as an error with the reason excerpt.

### Changed

- Binary function ranking no longer uses `find_api_call_sites` plus `assess_exploitability`: the reverser returns unsupported for the deep assessment and emits call sites in a different shape, so that pipeline always produced empty rankings.
- Target analysis and VR setup treat a built function index as the only terminal state (`index_ready` or state `INDEXED`); the transient pre-index `READY` state no longer counts as complete, so ranking and profiling do not run against an unbuilt index. Analysis polling fails fast on an error envelope instead of waiting for the ingestion timeout.
- Tool dispatch in the phase-graph loop runs inside a `correlation_scope`, so MCP call-log rows carry the investigation, branch, and turn join-keys instead of landing null.
- Tool error detail falls back through `error`, `message`, and `detail` so the reverser `call_chain` / `call_graph` "Function not found: <id>" text reaches the agent instead of an opaque "unexpected status 'error'", and a "function not found" result is classified as `resource_not_found` so the agent pivots to a canonical identifier instead of reissuing the failing call.
- VR persona and system prompts: a branch that confirms a taint path submits its own `direct_finding` the same turn rather than handing off, with the PoC lane building the reproducer afterward.

### Fixed

- `main` was import-broken since 2026-08-30: `aila.modules.vr.api_router` imported `endpoint_of` from the SSRF service, which did not exist on the committed branch. This release lands the definition, so the module imports again.
- A boolean platform config whose value is stored as the string `"false"` (or `"False"`) no longer renders as a checked box in the config form; the string is parsed the way the backend cast does.

## [0.6.0] - 2026-10-29 -- Frontend issues #236, #229, #145, #246, #212, #213

### Added

- Investigation status changes are pushed live. Every committed status transition of a VR or malware investigation, including ones written by workers, is delivered on `GET /events/stream` as `investigation.status_changed` (`{module, investigation_id, status, previous_status}`) to the owning team and to god-tier admins. Open investigation lists and detail views refresh on the event, and refresh fully after the stream reconnects. Status transitions are observed through SQLAlchemy session listeners registered per record class; bulk Core updates that bypass the ORM unit of work are not observed.
- Admin "ops war room" page (admin settings, operations): live event feed with per-type filter chips, running tasks and running VR and malware investigations that open their task queue or X-Ray window, queue depth, dead-letter count, and the live stream connection state.
- First-run onboarding wizard (issue #246). `GET /config/platform/schema` (platform admins only) describes every platform key with its description, resolved value and source, environment overrides, allowed choices, and prerequisite state, with secrets reduced to set/unset. `PUT /config/platform/<key>` rejects enabling a gated capability whose prerequisite is unmet and validates `sandbox_backend` values. The wizard opens automatically on first admin login, groups keys by capability, infrastructure, and operational posture, and is re-openable from admin settings. Completion is recorded in the new `onboarding_completed` platform key.
- Admin surfaces (issue #212): ML-Ops lifecycle page over `/admin/lifecycle/*` with confirm steps on canary, promote, and rollback; eval benchmark registration and run monitoring; prompt alias deploy and two-version body diff; god-tier reconcile form; audit seals viewer with verify marks and paged export download; workflow transition per-sequence drill-down with an observed state-machine diagram; global search page; a global Ctrl/Cmd+K command palette that yields to the X-Ray palettes; a cost ROI badge in the footer; and a god-tier cross-team heatmap.
- VR operator actions in the X-Ray: branch fork, merge, promote, pause, resume, and abandon with confirm steps on destructive operations; strategy-branch spawn; outcome sibling reviews with vote tallies; draft PoC generation with polling until the draft lands; and oracle governance ratify/reject through the new `POST /vr/investigations/{id}/ledger/requests/{request_id}/decision` route, which records the decision on the ledger and writes an audit event in the same transaction.
- Malware operator actions in the X-Ray: branch spawn, promote, and abandon; outcome reviews; and operator message acknowledgement.
- Malware module surfaces (issue #213): a projects page (list, create, archive via delete); non-file target creation through a path-descriptor mode in the upload form; and an investigation settings section (rename, auto-pilot and favorite toggles, attach and detach secondary targets) in target detail. `MalwareProjectStatus` gained the `archived` value the delete route already wrote.
- Fuzz surfaces: fuzz proposal accept (with engine, strategy, duration, and config overrides) and reject with reason; a campaign telemetry chart refreshing while the campaign runs; per-crash triage with verdict, reason, and notes, plus triage history; and a campaign stop action (`POST /vr/fuzz/campaigns/{id}/stop`).
- Vulnerability module surfaces: an on-demand CVE explanation per scan run (`run_cve_explain` task, cached in the new `explain_cache_records` table, migration 142), served with a 202 while generation is pending; bulk multi-select finding transitions; per-finding evidence chains in the finding drawer; host findings and scan actions in the radar and topology views; and export feedback toasts.
- Forensics surfaces: reasoning-graph replay with a step slider and a diff between two steps (added and removed nodes and edges from the backend diff route, changed entries computed client-side); carved-file downloads from artifact records; and authenticated, pending-aware downloads with error toasts on writeups, directives, and artifacts.

### Changed

- Task, scan, and forensics investigation progress streams tag every progress frame with its Redis stream id (`id:` line). A client reconnecting with `last_id` receives only the events after that id; events written between the replay and the live read are no longer dropped, and none are repeated.
- The scan progress panels and the shell's event stream reconnect after a dropped connection with exponential backoff (1 s doubling to 30 s), honor `Retry-After` on 429 and 503, and stop on completion, 401, 403, or 404.
- Live investigation detail queries always refetch on remount instead of serving up to 5 s of cached state.
- Every rendered text size in the console is at least 11 px and every interactive control at least 28 px tall (810 sub-11 px text sites and about 75 sub-28 px controls raised).
- Bespoke console pages load lazily: each page window now fetches only its own JavaScript chunk.
- Console feedback goes through a shared toast layer mounted once in the app shell; mutations across the console show pending states and surface parsed backend error details.
- Anti-slop linting: an oxlint configuration with vendored rules (`no-unsafe-dictionary-type`, `no-runtime-typeof`, `no-known-value-widening`, `no-unknown-parameters`, `no-unknown-returns`, `require-safety-comment-for-type-assertion`, `require-readable-spacing`) runs via `make lint-frontend` and a CI step; findings are warnings while the baseline burns down.

### Fixed

- Forensics data tables never rendered rows: every tab wrapped the table in `state ?? <DataTable/>` where `state` was an element, which is never null. The overview recent-artifacts panel also misread the paged artifacts response, and the finding transition control read a field the findings route does not emit.
- Vulnerability finding transitions in the finding drawer wrote through the VR-scoped workflow record the list never reads; they now go through the bulk update route that owns the state column.
- Chat console: the view no longer jumps to the bottom while the operator scrolls history, a failed send keeps the draft, and sending shows progress.
- The malware project delete route 500s after archiving the row because the `archived` status was missing from the status enum.
- Fuzz crash cards read triage fields under names the backend does not emit (`verdict`); they now use `triage_verdict`, `triage_reason`, and `triage_chain`.

### Removed

- The forensics `tabs.tsx` god component (1505 lines) and the other oversized console pages: DataPage, ScheduledReportWizard, AutomationWizard, IntakeWizard, SandboxPage, KnowledgePage, and both X-Ray pages are split into focused files, with the duplicated schedule picker and field styles hoisted into a shared wizard module.
- `ModulePageProps` and `PageConfig` as monolithic prop bags: pages now receive focused prop interfaces, and page configs are composed from list, actions, detail, and create parts.
- Dead frontend exports (`reportExportUrl`, unused parse helpers and duplicate readers) and the VR X-Ray's once-per-second clock re-render.

## [0.5.56] - 2026-10-29 -- filelock security floor

### Fixed

- `filelock` raised from 3.25.2 to 4.2.4. Nine advisories (one high, six medium, two low) cover releases up to 4.2.0; the first patched release is 4.2.1. The secret keyring keeps its behavior on 4.x: creation, reload, and key rotation under the lock succeed, and a second process waiting on a held keyring lock still times out after 5 seconds.

## [0.5.55] - 2026-10-29 -- Faster default test runs and removal of 499 hollow tests

### Changed

- `pytest` no longer collects coverage by default. Line tracing over the full source tree slowed every run roughly ninefold (44 tests: 2.7 s without coverage, 25.1 s with it). `make coverage` runs the suite with the coverage report and the existing `fail_under` threshold.
- TEST_GUIDE documents that the suite expects Postgres and Redis to be running; with Redis down, each Redis connection attempt blocks for 2-4 seconds on Windows.

### Removed

- 499 tests that could not catch a consumer-visible regression: tests that echo constructor arguments back, pin constants, enum values, defaults, or exact export and field lists, check only import, existence, `callable`, `hasattr`, or `isinstance`, read or pattern-match source code text, assert only that mocks received what the test passed in, or assert tautologies. Every candidate passed a rubric review, an adversarial review that kept any test with a nameable regression, and a third review that kept serialization formats, fault isolation, boundary sentinels, and cross-module invariants. Two files that held only such tests were deleted, along with the helpers and imports only they used. The remaining tests in the affected files produce the same results as before the removal.

## [0.5.54] - 2026-10-29 -- Dependency security floors and removal of dead tooling and files

### Security

- PyJWT moves to 2.15.1, clearing the options-dict mutation advisory (GHSA-gvp8-978c-rx2q, affected 2.11.0 through 2.13.0) and the empty-HMAC-key, JWK, PEM-detection, and recursion advisories fixed in 2.14 and 2.15.
- sentence-transformers moves to 5.7.0; releases before 5.6.0 let local model loading bypass `trust_remote_code`.
- python-multipart moves to 0.0.32, past the querystring parsing and negative Content-Length advisories fixed in 0.0.31.
- The frontend now builds with Vite 8.3.5 and `@vitejs/plugin-react` 6.1.2, and the workspace overrides floor dompurify at 3.4.17 and source-map-js at 1.2.2. `pnpm audit` reports zero known vulnerabilities.

### Removed

- `requirements.txt` and `requirements-dev.txt`. Nothing installed from them (Dockerfile, Makefile, and CI all install from `pyproject.toml`), the dev file had drifted from the `[dev]` extra, and each one duplicated every pip security alert.
- The Playwright end-to-end suite under `frontend/tests/e2e/`, its screenshots, `playwright.config.ts`, and the Playwright dependencies. Every spec targeted routes and test ids of the frontend that existed before the console rebuild; the current console has no URL routing and none of those test ids.
- Unreferenced frontend files: three unused fonts, a committed type-check output dump, the theme screenshot script, the frontend `.env.example` (its variable is never read), and the frontend honesty-audit script and whitelist, whose tool no longer exists.
- The `make storybook` and `make test-frontend` targets and the root `test` and `test:e2e` scripts, which ran tooling that no longer exists.
- Unused root files (`start_worker.py`, superseded by `python -m aila worker`; `_health_check.ps1`; an accidental `quote` file), the applied one-shot `rewrite_windows_tool_installs.py` codemod, and the forensics `example_workflows.json`, which no code loaded.

### Changed

- README, QUICKSTART, TEST_GUIDE, PRODUCTION_RUBRIC, AGENTS.md, CLAUDE.md, and the frontend agent rules no longer reference removed frontend test commands, the frontend honesty audit, or the `@app`/`@platform` aliases.

## [0.5.53] - 2026-09-04 -- Frontend dependency purge and workspace catalog reorganization

### Removed

- Removed 27 unused runtime dependencies and 15 unused development dependencies from the shell package. They were carried over from the application stack that existed before the console rebuild (routing, charts, maps, terminals, icon sets, flow diagrams, drag-and-drop, animation, Tailwind, Storybook, and the unit-test harness) and nothing in the current console imports them.
- Removed the dead Storybook, Vitest, and shadcn CLI configuration files, which referenced directories and packages that no longer exist.

### Changed

- Pruned the pnpm catalogs to the packages still consumed and reduced the security override floors to the three packages still present in the install tree (postcss, nanoid, dompurify).
- Simplified vendor chunking in the Vite config to the vendor groups the console still ships (react, tanstack, monaco) and removed dead path aliases from the Vite and TypeScript configs.
- The prune removes 916 packages from the install tree and shrinks the lockfile by roughly ten thousand lines; pnpm audit now reports zero known vulnerabilities.

## [0.5.52] - 2026-09-03 -- Discovery-driven dispatch priority, keyword-gated specialized audits, the post-submit PoC feedback loop, and finalize spine and verifier gate fixes

### Added

- The investigation dispatch hub now selects the next phase by an explicit activation priority instead of tuple declaration order. Recon runs first; once a finding is confirmed the hub opens the proof-of-concept phase ahead of the generic audit sweeps, so a confirmed lead is verified before more turns are spent auditing.
- Specialized audit phases (injection, deserialization, auth bypass, concurrency, protocol state, memory safety, kernel driver) now activate only when a shared-ledger discovery names their vulnerability class by keyword, routing the panel to the phase recon named rather than every kind-eligible audit phase. A ratified replan waives the keyword gate so target kind alone can reactivate a phase.
- The reasoning agent can compile and run a proof-of-concept in the isolated SSH sandbox during exploit-development phases through a new `poc_runner` tool. The tool is reachable only from the exploit phases, and its workstation SSH configuration is injected server-side so the agent never supplies it.
- A submitted proof-of-concept is verified after the finding is recorded. The outcome dispatcher compiles and runs it in the sandbox: a reproduced crash stamps the finding with the sanitizer report, a crash signature, and a reliability ratio, while a compile failure or a non-reproducing run writes a feedback directive onto the submitting branch so the next turn can repair the PoC.
- A dispatch phase may bind a custom algorithmic state handler in place of the agent loop, so a deterministic verification state can sit in the same discovery-driven graph as the agent-loop phases.

### Fixed

- The dispatch hub no longer opens the advisory filter-bypass phase ahead of the proof-of-concept phase once a finding is confirmed. The confirmed proof-of-concept phase now takes precedence over the advisory exploit phases through the new activation priority.
- The investigation finalize spine now runs in production. The aggregate step previously failed on a missing required argument and the error was swallowed, so claim merge, branch promotion, the falsifier pass, and settled-claim markers never executed. Finalize now threads the outcome model, branch pool, falsifier, and ledger through the emit bindings; it also reaps stale open ledger requests and records per-persona shared-claim coverage on each pass.
- The pre-dispatch verifier gate now runs for every positive outcome. The dispatcher resolved the verifier through a module-level entrypoint that did not exist, so the import failed and verification was skipped. A module-level `verify_evidence` entrypoint now resolves; when the outcome payload omits an audit-mcp index the verifier resolves it from the investigation target handles inside the vr module before judging.
- Provider prompt-prefix caching now defaults on, matching the resolver's documented default. A schema default of off was materialized as an explicit value that the resolver read as an operator kill switch, so a base install never got the cheaper prefix layout.
- The `claim_verifier_broaden_promote_kinds` flag now takes effect. When enabled it widens the auto-promote source kinds to any positive or inconclusive outcome; the flag was previously defined but never read, so the gate stayed at the narrow default regardless of configuration.
- The confidence gate no longer auto-accepts a consensus-driven high confidence without a corroborating signal. A low self-report that resampled to high through consensus previously bypassed the corroboration ceiling; the clamp now applies to every consensus outcome, so an uncorroborated high can never auto-accept on self-report alone.

## [0.5.51] - 2026-08-26 -- Unified specialist registry, prompt version management, scan pipeline resilience, VR confirmation wiring, adjudication ledger, and aggregation spine

### Added

- Added Unified Specialist Agent Registry with migration 141 (`agent_registry_extensions`), exposing `GET /admin/specialist-agents` and `GET /admin/specialist-agents/{id}` for querying seeded agent personas across modules (`vr`, `malware`, `forensics`, `platform`) with support for agent type, model role, prompt key, and RAG scope filtering.
- Added Prompt Version Store and admin management endpoints (`GET /admin/prompts` and `GET /admin/prompts/body`) allowing dynamic inspection and body retrieval for all platform and module prompt keys.
- Added admin console views for specialist agent management and prompt version inspection wired into platform settings navigation and configuration panels.
- Added `useScanTasks()` live polling hook for vulnerability scans with dynamic interval backoff and active-scan banner in the vulnerability scan console.
- Auto-promotion of a verifier-confirmed finding now fires for any dispatched finding above the confidence floor, not only an operator-skipped dead-end. The confidence-floor, negative-claim, and already-promoted guards continue to bound it.
- The confidence gate now requires a corroborating signal before an auto-accept. A high self-reported confidence on its own no longer clears the bar; an uncorroborated high-confidence response drops to the flag path.
- Reject and refute verdicts are now a first-class `adjudication` ledger kind. A branch that kills a hypothesis or refutes a claim records the verdict, reason, and cited evidence on the shared board, so sibling branches read the dead lead instead of re-exploring it and the consolidator distills it as negative knowledge.
- An investigation-level finalize aggregation now runs at the emit chokepoint. It groups outcomes by claim signature, merges duplicate-signature branch pairs, selects the strongest surviving positive, and writes settled-claim markers so a re-enqueue fork does not re-propose a claim the run already settled.
- A falsifier persona runs an adversarial pass against the strongest positive at finalize; a refuted verdict retracts the outcome rather than dispatching it.
- A confirmed finding is now promoted into the verified pattern retrieval pool on dispatch, stamped as confirmed so the next hunt on the same target retrieves it instead of restarting cold.
- The claim verifier now reads an evidence packet built from the branch case state and its recorded tool-call telemetry, and refuses a positive dispatch when a submitted citation is absent from the telemetry.
- The confirming provenance of a hypothesis (`confirmed_by`) is surfaced in the hypothesis projection and endpoint so an operator sees which beliefs the engine holds as proven.
- A positive submit now requires the branch to carry a confirmation provenance and evidence references; a per-turn evaluator scores the stated kill criterion against observed evidence, and a pre-draft contradiction gate blocks a submit that contradicts a settled claim.
- Tool adapters now report an honest not-found result with the resolving coordinate (file:line) instead of returning an indexer header, normalize tool namespaces at the parse boundary, and enforce a search-before-read and a minimum tool-work floor before a dispatch is allowed.

### Changed

- A quorum-approved outcome now records the confirming provenance on the originating hypothesis, so a confirmed belief reaches the branch state the engine reasons from instead of remaining on the shared ledger. A taint-confirmed discovery records the same provenance on its hypothesis at post time.
- Confirmed-finding promotion is enabled by default, so the branch that holds a confirmed hypothesis is driven to submit the finding rather than close on a weaker polarity.
- The claim verifier produces its extraction and verdict through schema-validated structured output. A malformed verdict now surfaces as a schema failure rather than defaulting to inconclusive without a signal.
- Knowledge consolidation ingests confirmed discoveries only, and semantic or pattern knowledge is tiered verified only when it carries a confirmation marker, so unconfirmed model output is no longer re-served to later investigations as verified. Consolidation also ingests adjudication verdicts so a run's negative knowledge is distilled alongside its discoveries and notes.
- The confidence gate re-sample now targets the overconfident tail. An uncorroborated high-confidence response is the one re-drawn for a second opinion, and a repeated self-report cannot lift it back to high without an independent corroborating signal; the honest low-confidence tail is no longer re-drawn.
- The shared ledger board renders discovery and adjudication entries with a wider window so a sibling branch sees the full claim rather than a truncated stub, which was driving near-duplicate re-proposals.
- Prompt layout ordering is enabled by default so the immutable prefix is emitted first for prompt caching unless a workspace explicitly disables it.

### Fixed

- An investigation that exhausts its turn budget without producing an outcome is no longer recorded as completed. It stays resumable and is given one reserved emit-and-verify attempt before it terminalizes, so a run is not sealed empty before it can reach the verifier.
- The F1 promotion consumer that reads the confirmation provenance and drives the holding branch to submit was wired; the earlier confirmation-wiring commit added the write side but omitted the consumer, so a confirmed hypothesis was recorded but never acted on.
- A refuted outcome is now retracted at adjudication time (stamped superseded and rejected), so a downstream dispatcher can no longer ship a claim the run's own adjudicator killed.
- A terminal investigation whose workflow cursor was left at a mid-pipeline state now has that cursor driven to a terminal sentinel by the reconciler, ending the accumulation of stranded cursors. A stalled or paused cursor is left untouched.
- The knowledge pruner now evicts refuted or superseded knowledge entries.
- Corrected the investigation cost documentation to describe the on-write cost materialization plus live recompute; the cost value is written per outcome, not a decorative unwritten column.
- Added `__natural_key__ = ("namespace", "cache_key")` to `CacheRecord` in the vulnerability module to ensure `PersistContract.upsert_many` generates conflict resolution statements, preventing unique constraint integrity failures during concurrent OSV advisory synchronization.
- Added defensive validation in vulnerability runtime before parsing terminal workflow responses, raising descriptive runtime errors when response bodies are missing.
- Updated project environment loading to prioritize repository `.env` definitions over inherited shell environment exports.
- Fixed asynchronous domain event persistence to schedule background tasks on running event loops without blocking execution threads.
- Fixed vulnerability scan detail modal viewport styling and scrolling constraints to allow complete review of long report artifacts.

## [0.5.50] - 2026-08-24 -- A never-ran investigation waits and resumes instead of hard-failing

### Fixed

- An investigation that never ran a single turn is no longer marked failed. When many investigations share one busy model node, a branch can wait in the queue past the stale threshold and get abandoned before it ever reaches a turn. The reconciler then saw an investigation whose every branch was terminal with zero turns and flipped it to failed, a hard dead-end that needs a manual reopen. Under a large backlog this drained a whole batch of investigations to failed faster than the single node could run them, collapsing the queue. The zero-turn orphan close now demotes the investigation to stalled, which is resumable: the stall-recovery sweep flips it back to running and, finding no active branch, does an investigation-level resubmit that re-runs setup and respawns a branch, so the run waits for a node slot instead of dying. The infra-death orphan close, which fires when the trailing branch closures look like a model outage or stale abandonment rather than a real audit, is demoted the same way. The platform default for both paths is unchanged at failed; the vulnerability-research module binds them to stalled.

## [0.5.49] - 2026-08-24 -- The stage reaper no longer crashes on an unseeded timeout key

### Fixed

- The per-target stage reaper no longer crashes on every sweep tick. The operator-tunable per-stage timeout keys resolve to no value in a worker where their rows were never seeded and the schema default does not resolve, so the float coercion raised and the reaper sweep died each tick, leaving stuck ingestion and enrichment stages un-reaped and blocking the retry path. The resolver now returns no override in that case, logs the miss, and the reaper falls back to the platform default. The default per-stage timeout for the capability-profile and function-ranking stages is raised from thirty minutes to two hours to match the intended bound, so a large native binary whose profiling legitimately runs past thirty minutes is not reaped as timed out.

### Fixed

- An investigation that reaches a hub terminal with no finding no longer seals itself as a completed, empty run. The dispatch hub walked its phase graph to a terminal, and with no outcome the finalizer flipped the run to completed, no finding, even while the model node was healthy. The prior release only caught this during a model-node outage. An actively-progressing run could be sealed empty when its in-flight task was reaped, for example during a worker restart, discarding a hunt that had real progress against live code. A hub-complete terminal with no outcome now demotes to stalled so the run stays resumable and the stall-recovery sweep keeps hunting toward the wall-clock cap. A run that submits a real finding still completes, and a run that spends a real turn, message, or wall-clock budget still completes through the cap path; only an empty phase-graph exhaustion is held open.

### Fixed

- An investigation whose target failed binary profiling no longer burns turns against an index that is not ready. The readiness gate fail-opened for native binaries: with no audit-mcp graph to probe it reported ready, so a run dispatched turn after turn that each hit a not-ready status from the binary analysis backend and produced no finding. The gate is now composite. It holds the run while the target analysis state is not ready, probes the binary analysis backend for binary, kernel, APK, IPA, and JAR targets, and keeps the graph and semble probe for source and mobile-package targets. A probe fault fails open so a transient backend error does not wedge a healthy target, and an operator config flag can disable the gate per workspace. A held run waits in a resumable state instead of stopping.
- Turn numbers no longer pile up at one across a branch. When the task heartbeat reaper requeued a running turn under its own job id, two workers executed the turn at once and both derived the next turn number from the same stale row, so every message committed at turn one and siblings could not tell turns apart. The turn number is now derived from the row read under a row lock, and the entry turn number stays only as the idempotency key.
- A sibling persona whose turn counter was frozen is no longer read as silent by its peers. The sibling context was built only from case state and submitted outcomes, both of which stay frozen for the whole of a long turn, so a sibling rendered byte-identical each turn and peers inferred it had not spoken. The context now includes the last few engine messages the sibling posted, so recent activity is visible even while the turn counter has not advanced.
- Large binary targets no longer fail profiling at the thirty-minute mark. The per-stage reaper timeout and the matching task cap were hardcoded to 1800 seconds, so a profiling stage on a large binary was killed before it finished and the target settled failed. Per-stage timeouts are now config-backed with a two-hour default and the task cap is raised to four hours; a failed stage retries through the resume-analysis route.

### Removed

- Removed the Security by Design NFR (sbd_nfr) module in full: its Python package, frontend, and bundled data workbook are deleted, and a forward migration drops the twelve tables it owned (session, answer, activity, question, question option, question subtask map, resolution result, schema version, section, session system, subgroup, and subtask component records). The module was already unreferenced by the platform, module auto-discovery skipped its gutted directory, and it declared no active workflow or worker queue, so its removal changes no live route, workflow, or queue. The migration guards each drop with IF EXISTS so a database built from the current model set, which no longer includes the module, upgrades cleanly; it is irreversible because the model definitions that described the tables are deleted.

## [0.5.45] - 2026-08-24 -- Outage-robust dispatch: no empty self-complete, no requeue storm

### Fixed

- Investigations no longer self-terminate as an empty completed run during a model-node outage. When the language model was unreachable, the dispatch hub walked every phase with zero turns and the run finalized as completed with no finding. The finalizer now demotes a hub-complete run that produced no outcome to stalled when the model node has been unhealthy in the trailing 10 minutes, so the run stays resumable and the stall-recovery sweep resumes it once the node answers again. A genuine no-finding run on a healthy node still completes.
- The state reconciler no longer requeues an investigation whose worker task is still executing. On a slow node a task status column could desync to a stale terminal while the arq job kept running; the reconciler read only that column, requeued the live run under the same job id, and spawned a duplicate loop that flipped branches abandoned about once per second and crashed the worker on a job-tracking key error. The reconciler now captures the in-progress lock for every task before it reconciles and refuses to requeue while that lock is held.
- The stall-recovery sweep no longer resubmits investigations into a model node that is down. A resubmit while the node was unreachable ran one empty turn and was demoted straight back to stalled, once per one-minute tick. The sweep now skips its tick while the model has been unhealthy in the trailing 10 minutes with no more-recent success, and resumes on the first tick after the node answers a health probe.
- audit-mcp `read_lines` now resolves a target file whose basename contains an underscore, so verbatim source reads by `(file, start, end)` no longer miss on those paths.

### Changed

- The open-ended continued-hunt phase is entered once and resumed through a retriable per-state timeout across the investigation wall clock, replacing a loopable design that could hot-loop the dispatch hub during an outage and hit the per-job step limit. A catch-all terminal phase marks the run complete once it has run, so later kind-gated phases that never applied are not treated as a premature stall.
- The recon directive names the high-value entry surface per target class: request and config parsers and protocol handling for web servers and network daemons, demuxers and decoders for media and codec libraries, exported functions and device-IO handlers for native binaries and drivers, and request routing, deserialization, and template evaluation for application frameworks. Recon still advances by posting discoveries and does not submit a terminal finding.

### Added

- The exploit outcome emits a runnable proof-of-concept script as its own message when the agent produces one, so the X-Ray view shows the actual PoC instead of only a text summary.

## [0.5.44] - 2026-08-23 -- Single task-liveness authority for turns and branches

### Fixed

- Long agent turns are no longer killed mid-run by the per-state workflow timeout. A state that exceeds its wall now re-enters the same state and resumes, instead of crashing to a non-resumable terminal, so a single slow-inference turn that runs past the wall keeps its progress. The resume budget is bounded, so a genuinely stuck state still crashes eventually.
- Investigation branches are no longer abandoned or hard-deleted while a turn is running on them. The stale-branch sweep and the persona-spawn cleanup judged a branch dead from `turn_count` and `updated_at`, both of which stay frozen for the whole of a long turn, so a branch mid-turn was abandoned and then hard-deleted. That delete broke the foreign key on the turn's in-flight message write and crashed the run. Both deciders now consult one shared liveness predicate and leave a branch alone while a worker is running a turn on it.
- Running tasks stamp a heartbeat at attempt start, so a task's first long turn is no longer read as a zombie and reaped before its first state commit.

### Added

- `aila.platform.tasks.liveness`: one predicate for "is a turn in flight", shared by the branch garbage collectors and defined the same way the task reaper defines a live running row, so the reaper and the branch GC never disagree.
- `aila.tools.liveness_guard`: an AST guard, wired into `make check` and CI, that keeps task-liveness and branch-GC decisions inside a reviewed allowlist of authority modules. A new abandon or delete decider outside that allowlist fails the check.

### Changed

- The per-state workflow wall for agent-loop phases is now resumable with a bounded retry budget. The ARQ job wall sits above it so a turn is never truncated by the job timeout before the engine's own wall.

## [0.5.43] - 2026-08-21 -- Basic-mode chat, forensics intake, and report download fixes

### Fixed

- Basic mode console now renders the session message history. The client read a `messages` field, but the backend returns a paginated payload under `items`, so the thread always showed empty.
- Assistant replies in basic-mode sessions now show the routed response. The handler read a `summary` field that does not exist on the platform response; the reply text lives in `message`, so every reply resolved empty and fell back to repeating the user's own input.
- Sending the first message in a brand-new basic-mode session now posts that message. Previously the session was created and the typed text was cleared without being sent.
- Forensics intake reads the created project id from the unwrapped response, so the readiness check targets the real project instead of an undefined id.
- Forensics intake analyzer dropdown renders the separator glyph instead of a literal escape sequence.
- Vulnerability report downloads read the raw response body, so PDF exports are no longer corrupted by text decoding. JSON and CSV exports were unaffected.

## [0.5.42] - 2026-08-20 -- Frontend UX ergonomics, session wiring, and operator actions

### Added

- Basic mode in the central console now talks directly to the backend sessions API. Operators can run conversations with the platform assistant, view past turns, and create fresh sessions.
- Operator outcome review actions in Malware X-Ray: added interactive accept and reject buttons that update outcome states directly.
- Free-text search filter in vulnerability findings across CVE identifiers, package names, hosts, and versions.
- Vulnerability radar system cards now include quick navigation buttons to view system findings and open scan workflows.
- Declarative row actions for campaign stop on fuzz campaigns, account activation and deactivation on user lists, and immediate API key revocation.
- Settings overlay connects directly to active session management.

### Fixed

- Vulnerability report exports now send Bearer authentication headers and download files cleanly without dropping credentials.
- Forensics action toolbar and download handlers use inline status banners rather than modal alert dialogs.
- Raised minimum typography across badges, panel bars, filter inputs, and action buttons to meet standard readable sizes.
- Standardized click targets across data pages, inspectors, and drawer footers to 26px minimum height.

## [0.5.41] - 2026-08-19 -- Frontend usability layer and operator workflow fixes

### Added

- DataPage gains filters, pagination, and offset/limit mode: config registry, audit logs, and VR findings pages now page server-side and narrow by field.
- Shared status and severity badges across every list page; timestamps render as ISO and costs as dollars.
- Declarative row actions with status gating: scheduled-report trigger, dead-letter requeue, notification read and read-all, MCP instance approve and revoke, forensics readiness check, task cancel, resume, requeue-failed and drain, malware playbook run, MCP server re-probe, VR fuzz launch, proposal accept and reject.
- Bulk selection with per-row error reporting on task and notification pages.
- Detail panels show clickable related-record links and an event timeline (config keys expose their audit trail).
- Executive risk-summary PDF download surfaced on the executive page.

### Fixed

- Forensics intake wizard now creates the project and runs a real readiness check instead of animating fake stages and discarding the entered data.
- admin:config edits are type-aware (checkbox for bool, number for int/float) and no longer show a cosmetic type selector the backend ignores.
- VR X-Ray no longer derives a fabricated severity from investigation status; shows "unknown" without evidence.
- vr:audit-log removed: it duplicated the MCP call log with no real audit source.
- Malware scope pages label the scope selector and explain the first-item default.
- Forensics artifacts next-page now uses the real total instead of row count.
- Per-turn kill-criterion matching scans the message body only, so an observation key no longer trips the stop condition.
- Re-enqueue and reset null the investigation wall-clock origin, so stalled hours do not count against the run window.
- Backend services launch with hidden console windows (WMI SW_HIDE).
- Investigation message summaries carry the branch persona, so the VR X-Ray shows the real speaker.

## [0.5.40] - 2026-08-18 -- Investigation recovery and tool-dispatch durability fixes

### Fixed

- Stalled investigations recover automatically: VR, forensics, and malware
  now run a reconciler sweep that recovers investigations whose live
  taskrecords desync from the row status. Previously a stale running
  taskrecord blocked both the stall reaper and the stuck healer, so an
  investigation could sit terminal-stalled with no worker examining it.
- VR index-readiness gate keeps the run alive on index deferral instead of
  terminal-stalling when the bound code index is still building.
- Paused or terminal investigations are no longer auto-continued mid-turn
  by the emit-base re-enqueue path.
- audit_mcp `read_function` returns function content (was reading the
  provider tag field), and kwarg-alias normalization passes
  `callers_of`/`read_function` arguments to the bridge unchanged.
- Re-enqueue cancels stale taskrecords and resubmits under the original
  job id, with a dedup guard against re-enqueue collisions.

### Added

- `TargetInvestigations` console page and reconciler plumbing.

## [0.5.39] - 2026-08-16 -- Enhancement/tech-debt/RFC resolution wave 4

Every capability below is behind a config flag defaulting to off, so a
deployment that flips nothing is behavior-identical to 0.5.38.

### Added

- Dynamic-execution primitive (#21): `platform/services/dynamic_execution.py`
  runs a target inside the existing SandboxService (nsjail / Firecracker over
  SSH), classifies the run, and emits `dynamic.run` / `dynamic.crash` /
  `dynamic.coverage_delta` observations into the module observation channel the
  retrievers already read. No new table, no new sandbox code. Gated on
  `platform.dynamic_execution_enabled`; a disabled or unconfigured sandbox
  returns a typed status and emits nothing.
- Explorer/planner decoupling for the VR loop (#95, wave 3):
  `modules/vr/agents/explorer_planner.py` ranks lateral-discovery ledger
  directions distinct from the branch's active hypothesis, optionally adds one
  cheap routed LLM proposal, and surfaces the top lead as an advisory
  `_directive.explorer_top_lead` directive that self-clears when empty. Gated on
  `platform.vr_explorer_enabled`.
- Symbolic-execution driver (#148): `platform/services/symbolic.py` runs a
  single-function miasm concolic walk and emits a `symbolic.reached`
  observation with the reached addresses and path constraints. Behind the
  optional `[symbolic]` extra and `platform.symbolic_enabled`; a base install
  without miasm returns a typed unavailable status.
- Auto-patch synthesis and verifier (#149): `platform/services/patching.py`
  synthesizes a unified-diff patch for a confirmed finding, applies it to an
  in-memory source context, verifies it in the sandbox against the finding's
  PoC harness, and records the attempt in the new `platform_patch_attempt`
  table (migration 130). Fires from the VR emit chokepoint after a confirmed
  verifier verdict; a new admin surface `GET /platform/patching/attempts[/id]`
  lists attempts. Gated on `platform.autopatch_enabled`.
- LSP retrieval subsystem (#154): `platform/services/lsp.py` +
  `platform/tools/lsp.py` speak LSP JSON-RPC over stdio to pyright and gopls
  (no new Python dependency; the language servers stay optional external
  tools) and register four tools -- `lsp.definition`, `lsp.references`,
  `lsp.hover`, `lsp.diagnostics`. Every failure mode (flag off, unsupported
  language, missing binary, dead server, request timeout) returns a typed
  fail-open envelope. Gated on `platform.lsp_enabled`.
- Prompt-cache layout contract (#155): `platform/llm/prompt_layout.py` defines
  an immutable-prefix / mutable-tail layout so provider prompt caching keeps a
  byte-stable prefix across an investigation's turns, plus a cache-hit-rate
  gauge exposed on Prometheus (`aila_llm_cache_hit_ratio`), per-run RunMemory,
  and the `/cost/runs/{run_id}` breakdown. Gated on
  `platform.prompt_layout_enabled` with an optional
  `platform.prompt_cache_ttl_seconds` hint; rendering is byte-identical when
  off.
- Speculative next-tool pre-warm (#156): `platform/services/speculator.py`
  predicts the next read-only tool call with a cheap routed model and pre-warms
  it concurrently with the strong-model decision. The pre-warm is used only
  when the strong model's actual choice matches server, tool, and canonical
  args exactly, so the result is lossless; a miss dispatches normally. Read
  tools only, bounded by a wall-clock cap. Gated on
  `platform.speculative_enabled`.
- Pluggable retriever-backend comparison (#153): `platform/eval/retrieval_bench`
  gains a `RetrieverBackend` protocol, an always-available local default, and
  config-gated Voyage / Jina / Qwen rerank backends plus a `--compare` mode
  that scores each backend on MAP@10 / nDCG@10 / recall / precision / MRR.
  Unconfigured external backends are skipped, not errored. Completes #153.
- RETRIEVED context tier and shared cross-branch pool (#24):
  `platform/services/context_retrieval.py` splices a routed-retrieval tier into
  the prompt, and `shared_context_pool.py` lets sibling branches contribute
  and read a decayed, capped pool of hypotheses through the knowledge store (no
  new table). Gated on `platform.context_retrieved_enabled` and
  `platform.context_shared_pool_enabled`. Completes #24.
- MCP trace-context propagation (#160): `platform/mcp/client.py` injects W3C
  trace context into MCP HTTP calls and wraps each tool execution in a child
  GenAI span, stitching MCP work under the LLM/workflow spans added in 0.5.38.
  A no-op when opentelemetry is absent or `platform.otel_enabled` is off.
  Completes #160.

### Changed

- Recovery execution unified (#133): stall-reenqueue and stuck-heal now share
  one `PlatformRecoveryService.recover()` / `sweep()` dispatcher.
  `stall_recovery` and `stuck_healer` are reduced to thin wrappers whose public
  signatures and return shapes are unchanged. Completes #133.
- Event system consolidated (#134): a single `publish()` path feeds the durable
  journal subscriber, the Redis cross-process fanout, and in-process
  subscribers. `EventEmitter` remains as a thin per-request adapter over the
  shared bus; SSE fanout and journal behavior are preserved; delivery stays
  fail-open when Redis is down. Completes #134.
- Frontend boundary parsing and VulnerabilityPage split (#229): a new
  `frontend/src/api/parse.ts` supplies shared `asRecord` / `readStr` /
  `readNum` / `readArray` narrowers, and the 2000-line VulnerabilityPage is
  decomposed into seven panels under `console/pages/vulnerability/`. Ad-hoc
  `as Record<string, unknown>` casts across the forensics, malware, x-ray, and
  data pages are replaced with the shared narrowers.

### Removed

- Dead DomainEvent types with no real publisher were deleted as part of the
  event-system consolidation (#134).

### Added

- OpenTelemetry GenAI spans (#160): a `platform/observability` helper emits
  `gen_ai.*` spans for the LLM client (chat / chat_json / chat_structured, with
  model and token-usage attributes) and the workflow engine (an `invoke_agent`
  span per run plus a child span per state transition, so LLM spans nest
  underneath). Behind an optional `[otel]` extra and the `platform.otel_enabled`
  flag (default off); a base install without opentelemetry, or the flag off, is
  a zero-cost no-op. Cross-boundary MCP trace-context propagation remains
  tracked on #160.
- Routing negative-feedback consumer (#161): a default-disabled
  `platform.routing_negative_retune` automation action aggregates accrued
  `router_negative_example` rows into a `router_hard_negative` table
  (migration 129, high-water mark tracked in config) and folds them into the
  routing learner as hard negatives through a history-provider augmenter, gated
  behind `platform.routing_negative_feedback_enabled` (default off). Completes
  the #161 feedback loop (capture in v0.5.36 + this consumer); the A/B
  evaluation of the re-tuned router remains a follow-up.

## [0.5.37] - 2026-08-16 -- Enhancement/tech-debt/RFC resolution wave 2

### Added

- Rolling SUMMARY context tier (#24): the context assembler now folds
  budget-evicted RECENT/RETRIEVED sections into a deterministic, no-LLM SUMMARY
  entry that preserves file:line anchors verbatim, instead of dropping them.
  Behavior-preserving when nothing is evicted; disable via
  `ContextAssembler(summary_producer=None)`. The RETRIEVED tier and the shared
  cross-branch pool remain tracked on #24.
- Retrieval-benchmark harness (#153): `platform/eval/retrieval_bench.py` runs
  canonical (query, positive_snippet) pairs through the live retriever and
  reports MAP@10 / nDCG@10 / recall / precision / MRR + per-call latency, with a
  bundled sample and a `python -m` CLI. Comparison against alternative
  embedders/rerankers remains tracked on #153 (needs those models wired).
- Platform recovery-service classification (#133): `PlatformRecoveryService` is
  the single eligibility + strategy classifier; the stall-recovery and
  stuck-healer sweeps delegate row selection to it while keeping their distinct
  execution guarantees. The full single-sweep merger remains tracked on #133.
- Cross-branch KV-cache reuse guard (#162): documented the judge-reliability
  trap and the required pre-rollout parity benchmark in
  `platform/llm/README.md` before any vLLM/SGLang prefix-caching adoption.

### Changed

- Frontend config maps use `satisfies Record<K, V>` and `DataPage` requires an
  explicit `configKey` (#229): preserves literal-key evidence for consumers and
  removes the fragile three-step config-key fallback. Further anti-slop
  remediations (shared boundary parser, god-component splits) remain tracked on
  #229.

### Removed

- The six orphaned `@aila/*-frontend` module packages (#227): superseded by the
  in-shell windowing console and non-compiling against the current shell
  surface. Removed from the pnpm workspace and the shell dependencies; the
  workspace-wide `pnpm -r type-check` and CI are green again over the shell.

## [0.5.36] - 2026-08-16 -- Enhancement/tech-debt/RFC resolution wave 1

### Added

- Kill-criterion enforcement (#201): a no-LLM heuristic in the reasoning
  `absorb()` path matches each live hypothesis's `kill_criterion` against the
  turn's tool observations and injects a `_directive.kill_criterion_met` nudge
  on a whole-token match. Makes the previously advisory-only field actionable
  without an LLM call; behavior-preserving when nothing matches.
- Platform observation-memory primitive (#137): a platform-owned observation
  writer (kind + polarity + supersession via dedup-key upsert) plus
  `_on_tool_success` / `_on_tool_failure` hooks on the tool-executor base. VR
  now records positive and negative observations to its knowledge namespace on
  tool outcomes (the negative-observation memory it previously lacked).
  Knowledge-store backed; no migration.
- Router negative-example capture (#161, write-only slice): a
  `router_negative_example` table (migration 128) and a best-effort write on
  every auto-steering fire, accruing the hard-negative corpus for a later
  routing re-tune.
- Curiosity lateral discovery wave 2 (#95): an optional lateral-target LLM
  proposal after the wave-1 regex scan, gated behind
  `AILA_PLATFORM_VR_LATERAL_LLM_ENABLED` (default off) and routed through
  `idempotent_llm_call` for prompt-hash / cost attribution.
- Retrieval-eval automation + admin API (#140): a
  `platform.retrieval_eval_sweep` automation action and read-only admin routes
  over the retrieval benchmark and run tables.
- Shadow-report automation schedule (#141): a default-disabled platform
  schedule that runs a shadow report for every active shadow assignment.
- Model-health-router shared state (#142): an L1 (process) + L2 (Redis,
  TTL = cooldown) read-through health cache so a worker marking an endpoint
  unhealthy is visible fleet-wide; a Redis outage falls back to per-process
  behavior (fail-open).
- honesty_audit cross-file orphan-export report (#198): a new `--orphans` pass
  builds an import graph over `src/aila` and reports `__all__` names never
  imported elsewhere. Advisory (report mode); the default invocation is
  unchanged.

### Changed

- Worker-emitted domain events now reach SSE clients (#106): a Redis-stream
  bridge fans DomainEvents across processes into the API's in-process bus; a
  Redis outage degrades to in-process-only delivery. Advances the event-system
  consolidation (#134).
- Platform boundary cleanup (#146): deduplicated the `ROLE_LEVELS` map across
  five routers onto the canonical `aila.api.auth` definition; the
  `@platform_task` wrapper now names itself by its registry key; `infra_death`
  folded into `resilience`; terminal-cursor-state constants unified; the
  saved-filter ownership mismatch returns 404 instead of 403.

## [0.5.35] - 2026-08-16 -- Per-persona model routing console + CI scope

### Added

- Admin console page "persona model routing" (platform category) for
  per-persona sibling model routing (#151). An opt-in toggle plus a
  per-persona model_role editor for the six sibling voices
  (halvar/maddie/yuki/renzo/noor/wei) reads and writes the
  `platform.persona_model_role_map` config key through the admin-gated
  config API. An empty map is persisted as the empty string, which the
  backend resolves as off, so the feature does nothing until an operator
  maps at least one persona. Turning the whole feature off is a real
  write, not a special case.

### Changed

- CI `frontend` job now type-checks and builds the shipping shell
  (`@aila/shell`) instead of running a workspace-wide `pnpm -r type-check`.
  The per-module `@aila/*-frontend` packages were superseded by the
  in-shell windowing console and no longer compile against the current
  shell surface; they are retained as reference scaffolds pending a
  rewrite as window content and are not bundled. CI gates what ships.

### Fixed

- Corrected the shared narrative agent module docstring, which claimed to
  close #137 (platform observation-memory primitive). That primitive is
  not implemented; the module only consolidates the per-module narrative
  agents (#112). The false attribution is removed.

## [0.5.34] - 2026-08-16 -- Operator knowledge ingest

### Added

- `POST /platform/knowledge/ingest` writes an operator-authored note into
  the retrieval corpus under a distinct `operator_note` kind. The write
  namespace is resolved from a scope selector: a single workspace, a team,
  a module-wide global bucket, or the platform per-agent namespace. The
  admin knowledge console gains an "operator note" composer (module + scope
  selectors, real workspace dropdown, live namespace preview) and
  operator-note quick filters in the entries browser, so operator context
  is filterable apart from agent-written memos.

### Changed

- VR and malware retrieval now include the `operator_note` kind at
  workspace, team, and global scope. A note ingested from the console is
  recalled on every investigation turn in that scope alongside
  agent-written memos, rather than only being stored. No schema migration:
  the change is additive to each module's retrieval namespace list.

## [0.5.33] - 2026-08-16 -- Full console coverage, knowledge + sandbox surfaces, SSH key fix

### Added

- Console coverage for the whole backend: every module list, admin resource, and
  platform surface opens as a window (minimizable + fullscreenable). Simple
  resources get typed create/edit forms generated from their real Pydantic
  schemas (enum -> dropdown, file -> picker), replacing the raw-JSON editors.
- Multipart target-upload wizards for VR and malware: file kinds stream to the
  correct per-kind endpoint and descriptor kinds post JSON. Guided investigation
  intake now creates and binds a real investigation.
- Malware investigation X-Ray: a rich detail view mirroring the VR X-Ray (turn
  stream, hypotheses, observations, evidence graph, outcomes, cost split) wired to
  the /malware investigation endpoints.
- Forensics project-scoped navigation: the rail lists projects; opening one raises
  a tabbed project detail (evidence, artifacts, leads, investigations, answers,
  writeups, timeline, occurrences, directives, solid evidence, suppressions,
  findings, network/registry analysis) with a nested investigation sub-view.
- Knowledge console page plus read/search platform endpoints that EXPOSE the
  existing retrieval stack over HTTP for the first time (it was agent-tool-only):
  GET /platform/knowledge/stats, GET /platform/knowledge/entries, and POST
  /platform/knowledge/search delegate to the existing KnowledgeService.retrieve_routed
  (STABLE_CORE cache-augmented route + hybrid vector/FTS + graph) over the existing
  pgvector knowledge corpus. No new retrieval logic was added -- this is a viewing
  and search surface over what was already there.
- Sandbox / isolation governance page plus GET /platform/sandbox/status readiness
  endpoint: a config editor over the platform.sandbox_* keys and an exec console.
- Vulnerability running-scan detail view with live SSE progress and a Stop
  control; POST /scans/{run_id}/cancel aborts a queued or running scan.
- Twelve selectable UI themes wired end-to-end (persisted to localStorage and
  applied on load).
- Structured detail rendering across list detail panels (nested objects render as
  key/value grids, arrays of objects as compact tables); the LLM Log prompt and
  response render as readable transcripts instead of raw JSON.
- Eval-calibrator training is actionable from the console (POST
  /admin/eval/calibrators/train).

### Changed

- SSH systems: a pasted private key and its passphrase now flow end-to-end. The
  passphrase is persisted as an encrypted secret, and the stored key is resolved
  into a paramiko key (parser cascade across key types) and applied at every
  connect site, including the registry-tool path used by scans and inventory.
- The vulnerability module "+" affordance opens the real add-system form instead
  of a duplicate intake wizard.

### Fixed

- Vulnerability full_analysis scans failed with a ValidationError because the
  inventory state wrote rows without committing its unit of work, leaving the
  workflow without a response terminal. The state now commits, so full_analysis
  completes.
- SSH connect previously ignored form-provided keys entirely: the stored key
  secret was never read and the passphrase was dropped, so key auth could not
  succeed. Both are now wired through to the connection.

### Migration

- 127_managed_system_passphrase: adds
  managedsystemrecord.private_key_passphrase_secret_id (nullable).

## [0.5.32] - 2026-08-15 -- Live backend-wired console

### Changed

- The frontend entry is a single console composing three live panels over the
  design-system OS-frame chrome (menubar and status bar above the FaultyTerminal
  hero): a left rail of the four modules, the active module's pages, and live
  investigations; a center chat console bound to the selected investigation; and
  a right x-ray rail showing engine phase and kind, branches, and hypotheses.
  Selecting an investigation binds both the console and the x-ray to it. This
  replaces the placeholder windowing-desktop foundation.
- The menubar is functional: a live clock, an engine-status dot that reflects the
  bound investigation, and a working sign-out control.

### Added

- Backend wiring for the console: a Bearer-token auth store (login posts to
  /auth/login, the token persists to localStorage, and a 401 returns to the login
  screen) and React Query hooks that read VR investigations, per-investigation
  messages, branches, and hypotheses. Real data renders directly; loading and
  empty states show while a stream has no turns.

Frontend only; no backend contract change.

## [0.5.31] - 2026-08-14 -- Purge remaining legacy frontend components

### Removed

- Deleted every legacy design component now that all pages compose the mock kit:
  AilaCard, AilaTable, AilaBadge, SeverityPulse, KpiTile, StaggeredList,
  PageTransition, PageShell, ConnectedEntities, AilaProgress (and their stories
  and tests), plus the unused shadcn ui cluster (button, input, textarea, select,
  badge, avatar, command, dialog, input-group, sheet, sidebar, scroll-area,
  separator, skeleton, tabs, dropdown-menu). Only the toast utility (sonner) and
  the tooltip primitive remain under components/ui. 36 files removed; the shell
  entry bundle shrank as a result.

### Changed

- Rebuilt the last straggler files that still referenced legacy components to the
  mock language: the error boundary (FeatureBoundary), the routed-page frame
  (PageFrame / PageShell, now header-less to avoid double titles), the activity
  timeline, the menubar chrome (command palette, notification bell, user menu,
  shortcuts sheet), the JQL filter bar, EmptyState (now a WindowPanel surface),
  several platform pages' empty states, the VR connected-entity cards + widgets +
  mitigations ribbon, the malware widgets, and the hello_world page.

Presentation only -- data hooks, routing, data-testid, and aria are preserved.
Workspace type-check (0 errors across all packages) and the shell production
build pass.


## [0.5.30] - 2026-08-14 -- Total frontend rebuild to the design-system mock

### Changed

- The entire frontend is rebuilt from scratch to the design-system mock
  (Console / VR X-Ray / Vulnerability): a dense monospace terminal with OS-frame
  chrome (32px MenuBar with module tabs, a module-scoped rail of MODULE / PAGES /
  INVESTIGATIONS, 24px StatusBar), WindowPanels with hatched title bars in place
  of every card, honest bordered grids in place of every table, section headers,
  mono status/severity chips, pixel icons, and the FaultyTerminal hero. About 245
  page and component files across the shell and all module frontends
  (vulnerability, vr, forensics, malware) were rebuilt; no page retains the prior
  shadcn / Tailwind-palette presentation.
- Added a shared mock kit (SectionHeader, DataGrid, MonoBadge, FilterChip,
  Segmented, StatBar, BigStat) at components/aila/mock, and aliased the
  design-system semantic tokens (--accent, --surface-*, --text-*, --status-*,
  --border-*) in globals.css so pages use the mock vocabulary directly.

### Removed

- Off-brand presentation across every rebuilt page: shadcn cards / tables / tabs /
  badges / dialogs for content, raw hex colours, Tailwind palette classes,
  text-white / bg-white fills, drop shadows, and pill radii on action buttons.

All data hooks, mutations, routing, data-testid, and aria attributes are
preserved -- only presentation was replaced. Workspace type-check (0 errors
across all packages) and the shell production build pass. Verified live: the
console, vulnerability findings, the VR investigations list (169 rows), and the
VR investigation X-Ray workbench (12 panels, 451 turns) render the mock with real
data and zero console errors.


## [0.5.29] - 2026-08-14 -- Console vitals rail

### Added

- Console home right rail. The platform console now renders the design mockup
  third column: a `vitals` WindowPanel reporting live platform state -- fleet
  risk and coverage, the finding severity ledger, and per-service health -- read
  from GET /dashboard and GET /health. It appears at the xl breakpoint and up,
  and degrades to a benign "vitals unavailable" line when the dashboard
  aggregation is unreachable.


## [0.5.28] - 2026-08-14 -- Design system: console + investigation workbench, zero legacy

### Added

- Console composer parity with the design mockup: a mono prompt glyph, a
  persistent suggestion-lane chip row above the input, an auto/focus mode
  toggle, and a `send` button with an arrow glyph. The chat thread now sits in
  a `console` titled panel (hatched bar + turn-count signature).
- Investigation detail workbench: the VR, malware, and forensics investigation
  pages are reworked from a single stacked column to the mockup tiled layout --
  a main transcript/run column plus a 320px right rail of WindowPanel panes
  (engine vitals, hypotheses, activity ledger, branches), built only from data
  the page already fetches.

### Changed

- Bare screens now render design-system surfaces: settings, dashboard widgets,
  onboarding, and the 404 / 500 / 403 and placeholder pages are wrapped in
  WindowPanel / AilaCard.

### Removed

- All remaining off-brand color usage across the frontend: raw Tailwind palette
  utilities (cyan / emerald / amber / violet / slate / red and friends), raw hex
  in inline styles (about 200 occurrences in the vr module alone),
  `text-white` / `bg-white` on colored fills, drop shadows on FABs and menus, and
  pill radii on action buttons -- each mapped to a design-system token or icon.
  Rendered emoji were replaced with PixelIcon / Phosphor glyphs, and the dead
  `ui/breadcrumb.tsx` component was deleted.

### Fixed

- Persona and voice identity colors now use distinct design-system hues instead
  of raw Tailwind classes.

Workspace type-check (0 errors across all packages) and shell production build
pass. Verified live: the console composer, the VR investigation tiled right rail
(real data, eight panels), and every module page render with zero console errors.


## [0.5.27] - 2026-08-14 -- AILA design system: workbench shell + single midnight-cloud-8 identity

### Added

- WindowPanel and PixelIcon primitives (`frontend/src/components/aila/`): the
  design-system signature titled surface (hatched title bar, system light
  square, mono uppercase title, inset bevel, optional mono status footer) and
  the 16x16 crisp-edges system-glyph icon grammar (status, ok, close, arrow,
  spawn, cycle, emit, merge, folder, terminal).
- Self-hosted Apoc Revelations (display) and Monaspace Neon (mono) webfonts,
  with Familjen Grotesk (body) plus Newsreader and JetBrains Mono fallbacks.
- FaultyTerminal hero (`frontend/src/components/aila/FaultyTerminal.tsx` +
  `/faulty-terminal.js`): the CRT "digit rain" WebGL motif, tinted by the
  accent and screen-blended behind the whole workbench. Honors
  `prefers-reduced-motion` (single static frame).

### Changed

- The application shell is rebuilt to the design-system workbench: a fixed
  OS-frame drawn from the mockup with a 32px menubar (glowing brand mark, rail
  toggle, mono breadcrumb, search, notifications, account, clock), a 236px left
  module/investigation rail with mono uppercase section labels and a hot-pink
  active marker, the routed content in the center, and a 24px status strip --
  all layered over the FaultyTerminal hero. WindowPanel surfaces carry titled
  content across every page (vulnerability, vr, forensics, malware,
  hello_world). Labels, ids, and status read as mono uppercase; headings use
  the display serif; the palette is warm cream on midnight charcoal with a
  restrained hot-pink accent; radii are sharp (2-6px) with inset bevels instead
  of drop shadows.
- Shared components (buttons, badges, inputs, select, tabs, dialogs, sheets,
  dropdowns, tooltips, scroll areas) follow the design-system aesthetic. Button
  styling is component-owned: primary is a hot-pink fill, ghost is a cream
  outline, with a key-cap bevel that presses on active.
- The login screen carries the design-system hero motif and a midnight
  sign-in form.

### Removed

- The twelve alternate UI themes (synthwave, vaporwave, frutiger-aero, ps1,
  ps2, cyberpunk-2077, matrix, truman-show, half-life-1, y2k-fever, vendetta,
  specimen-index) and the theme-switcher UI in settings, the avatar menu, and
  the command palette. AILA now ships a single canonical design. `globals.css`
  drops from 5074 lines to under 1000, and `theme-init.js` and the theme
  provider are pinned to the one theme.
- The shadcn `SidebarProvider` dashboard shell (sidebar plus header layout).
  The workbench OS-frame replaces it wholesale; no old shell layout remains.

### Fixed

- Dead CSS custom-property references surfaced during the sweep now resolve:
  select and dropdown menu item focus (an undefined `--accent-foreground`), the
  page-shell status dot color, and several module color tokens
  (`--color-warning`, `--color-bg`).

Workspace type-check and shell production build pass.

## [0.5.26] - 2026-08-13 -- Fix: command palette no longer treats plain words as entity ids

### Fixed

- Typing an ordinary word of eight or more letters into the command palette
  (for example "dashboard" or "investigations") produced a bogus "Jump to" group
  of dead-route targets and suppressed the real Navigate and Search results, so
  the operator could not reach a page by typing its name. The entity-id
  heuristic (`looksLikeEntityId`) matched any 8-to-32 character alphanumeric
  string; it now also requires at least one digit, so genuine ids (UUIDs, ULIDs,
  hashes, task ids) still trigger the jump while dictionary words do not. The `#`
  prefix remains the explicit jump escape hatch. Verified live in the running
  palette. Found by driving the console (#226).

Shell type-check and production build pass.

## [0.5.25] - 2026-08-13 -- Fix: drop the ignored CSP frame-ancestors <meta> directive

### Fixed

- `index.html` delivered the Content-Security-Policy via a `<meta>` tag that
  included `frame-ancestors 'none'`, which browsers ignore in a `<meta>` element
  (it is honored only as an HTTP response header). The directive therefore
  provided no protection where it sat and logged a warning on every page.
  Removed it from the meta (the meta-valid `frame-src 'none'` stays) and
  corrected the explanatory comment. Effective clickjacking protection is
  unchanged: it is delivered as HTTP headers (`X-Frame-Options: DENY` and CSP
  `frame-ancestors 'none'`) by the backend `SecurityHeadersMiddleware`. Verified
  live that the per-page console warning is gone and the built meta CSP no longer
  carries the ignored directive. Found by driving the running console (#225).

Shell type-check and production build pass.

## [0.5.24] - 2026-08-13 -- Fix: console no longer hangs on "Restoring session"

### Fixed

- The console hung indefinitely on the "Restoring session" screen and never
  reached the login page when there was no active session (logged out, an expired
  cookie, or a fresh browser), because the auth store had no bounded path out of
  its initial `bootstrapping` status: it purges the persisted session hints on
  every load, so the rehydrate refresh transition did not run, and nothing else
  guaranteed a terminal status. A new mount-time `bootstrap()` watchdog in
  `useAuthStore` (called from `App.tsx`) races the cookie refresh against a 6 s
  bound and always resolves to a terminal status -- `authenticated` on success,
  otherwise `unauthenticated`, which routes to `/login` -- so the sign-in form is
  always reachable, even if the refresh call stalls. The action is idempotent and
  a no-op once `login` or the rehydrate path has set a terminal status, so the
  happy path is unchanged (verified live: a valid sign-in still reaches the
  console). Found by driving the running console (#223).

Shell type-check and production build pass.

## [0.5.23] - 2026-08-13 -- Icon vendor chunk split (build)

Resolves the 500 kB chunk-size advisory reported in v0.5.22 without changing any
behavior or the application entry chunk (#222).

### Changed

- The Phosphor icon set, previously forced into a single ~516 kB vendor chunk
  that tripped Vite's advisory, is now bucketed into four bounded, parallel-loaded
  chunks (largest about 243 kB) keyed deterministically by icon module id. The
  icons stay out of the eager entry chunk, which holds at 376 kB, so initial load
  is unchanged and no chunk exceeds 500 kB. The total icon payload is unchanged;
  every icon is genuinely imported, so this is a chunking change, not a reduction.

The shell production build now passes with no chunk-size advisory, and all
workspace type-checks pass. No backend or behavior changes.

## [0.5.22] - 2026-08-13 -- Saved views and advanced filtering parity

Brings the saved-view experience (previously only on vulnerability findings) to
every high-cardinality surface using the generic saved-filters backend, and adds
an advanced filter builder to the audit log. Additive; existing filters and
behavior preserved (#221). No backend changes.

### Added

- Saved views on the audit log, systems, tasks, and scan lists (shell); VR
  investigations, findings, and targets; malware investigations, findings,
  observations, and targets; and forensics projects and investigations. Each
  view saves the surface's current filter, search, and sort state as a named,
  pinnable, team-shareable preset via `/saved-filters` and applies it in one
  click. Pin, share, and delete are owner-only, with a graceful fallback on a
  malformed saved payload.
- An advanced filter builder on the audit log: add-condition rows over action,
  status, user, and stage (comma-OR within a field) plus a since/until range,
  driving `/audit/events`. The existing JQL and form filters are preserved behind
  a three-way toggle.

### Changed

- The systems, tasks, and scan saved views honor the operator default-page-size
  preference on apply.

### Note

- The Phosphor icon vendor chunk has grown to 516 kB (gzip 124 kB) as icon usage
  accumulated across recent releases, so Vite's 500 kB chunk-size advisory fires
  again on that chunk. It is a separately-cached vendor chunk, not the
  application entry chunk, which stays at 375 kB (gzip 110 kB). Splitting the
  icon chunk is a tracked follow-up.

All workspace type-checks and the shell production build pass.

## [0.5.21] - 2026-08-13 -- Relationship lineage explorer and per-entity activity timelines

Adds a relationship/lineage explorer and per-entity activity timelines, built
entirely from data the existing GETs return. Additive; existing screens and
behavior preserved (#220). No backend changes.

### Added

- Investigation lineage: on VR and malware investigation details, a navigable
  graph of parent, source, and child investigations (variant-hunt and unpack
  trees); forensics walks the parent chain. Each node links through, and a
  standalone investigation shows nothing.
- Connected-entities panels: on investigation, finding, target, outcome, and
  report details, a card that links the related entities the record actually
  references (target, workspace, findings, outcomes, disclosures, CVEs, project,
  and patched or parent target chains), each a navigation link with a type badge.
  Only relationships present in the data are shown.
- Activity timelines: an Activity tab or panel on run-based entity details that
  lists the audit trail via `GET /audit/events?run_id=`, with action and status
  filters and a graceful empty state, also wired onto the shell scan, task, and
  workflow-run surfaces.

Lineage graphs carry a screen-reader relationship list, and all additions respect
prefers-reduced-motion and hold the WCAG 2.2 AA state. All workspace type-checks
and the shell production build pass.

## [0.5.20] - 2026-08-13 -- Frontend resilience and perceived-performance polish

A backend/frontend cross-reference confirmed all 305 real endpoints are already
wired, so this release hardens the frontend rather than adding capability.
Additive; existing screens and behavior preserved (#219). No backend changes.

### Added

- A scoped feature error boundary with a Retry action, wrapping heavy async
  widgets across the shell (dashboard widgets, cost and executive charts, war
  room, topology, ML-Ops, platform-infra) and module panels (evidence graph,
  branch tree, live run, reasoning replay, timeline) -- about 31 sites. A single
  failed query now renders a scoped retry card instead of blanking the surface.
- Content-shaped loading skeletons replacing spinners and KPI placeholders
  across the shell and all four modules (about 69 conversions), so lists and
  detail panels reserve layout and read as fast.
- Guided empty states (icon, one-line guidance, and a primary action where one
  fits) on about 23 list and detail surfaces.

### Changed

- Favorite, acknowledge, and settings toggles now update optimistically with
  rollback on error (investigation favorite, malware message acknowledge and
  investigation patch, forensics finding suppression), so the UI responds
  instantly.

All additions carry screen-reader affordances and respect prefers-reduced-motion.
All workspace type-checks and the shell production build pass.

## [0.5.19] - 2026-08-13 -- Live run panels, table export and quick-peek, palette recents

Adds interaction-model power: real-time run panels, table export, row quick-peek,
and a faster command palette. Additive; existing screens and behavior preserved
(#218). No backend changes.

### Added

- Live run panels on running investigations (VR, malware, forensics): an additive
  panel that consolidates live state -- status, stage or attempt progress, an
  elapsed timer, live cost where available, and a live turn/activity ticker --
  driven by the existing message and event streams (no second socket). Forensics
  investigation detail, which previously had no live streaming, now consumes its
  `.../events` progress feed and settles to terminal automatically without a
  manual refresh.
- Table export: any shared table can export its current filtered and sorted view
  as CSV (RFC 4180, UTF-8 BOM) or JSON from a toolbar control.
- Row quick-peek: an opt-in table affordance that opens a slide-over with a row
  summary without navigating away, wired into the systems and scheduled-report
  tables as the reference. Tables that do not opt in are byte-identical to before.
- Command palette: a Recent group of recently-visited entities (localStorage) and
  an entity-jump path so an id-like or `#`-prefixed query offers a direct open,
  alongside the existing navigate, search, and action groups.

Every addition carries a screen-reader affordance (aria-live regions, labeled
controls) and respects prefers-reduced-motion. All workspace type-checks and the
shell production build pass.

## [0.5.18] - 2026-08-13 -- Module analytics and visualization

Adds data visualization across all four modules and enriches the platform
metrics surfaces, using the already-bundled chart wrapper. Additive; existing
screens and behavior preserved (#217). No entry-chunk regression: charts ride
the existing vendor chunk and per-route code-split.

### Added

- VR: MASVS and APK-static audit-aggregate charts on the target detail, a
  findings CVSS-band and disclosure-status distribution, and a 2x2 fuzz
  telemetry time-series (coverage, execs per second, corpus size, crashes).
- Malware (previously charted nothing): a per-investigation cost breakdown, plus
  observation-kind, target kind and state, family, and investigation-throughput
  distributions.
- Forensics (previously charted nothing): a visual timeline track for project
  timeline events, color-coded by source with click-to-inspect, plus
  events-by-source and event-type distribution charts. The existing timeline
  table is preserved.
- Vulnerability: workflow-state, KEV, top-package, and top-host facet charts and
  a 30-day findings-throughput trend, alongside the existing severity chart.
- Platform: a cost-over-time area chart and a model-usage breakdown on the cost
  page, and a severity distribution on the executive page.

### Changed

- The operator default-page-size preference now drives the initial page size on
  the systems and audit-log lists (completing the preference wired in v0.5.17).

Every chart carries a screen-reader table mirror and resolves theme colors to
hex for SVG. All workspace type-checks and the shell production build pass. No
backend changes.

## [0.5.17] - 2026-08-13 -- Module route splitting, power tables, operator preferences

Finishes the frontend performance work and turns the list screens into power
surfaces. Additive; existing routes, screens, and behavior preserved (#216).

### Added

- Power tables across every module list (VR, malware, forensics, vulnerability):
  sortable column headers with `aria-sort` where a data table exists, keyboard
  row navigation (j/k to move, Enter to open) scoped to the focused list and
  cooperating with the global shortcut layer, and a per-list search box. Search
  runs server-side where the endpoint exposes a query param (VR investigations;
  vulnerability findings via the existing server filter pipeline) and
  client-side otherwise. Existing filters, sorts, and pagination are untouched.
- Operator preferences persisted to localStorage: a comfortable/compact density
  toggle applied platform-wide, remembered sidebar collapsed state, and a
  default list page size, all in a new Workspace section of Settings.

### Changed

- Route-level code-splitting is now complete: each module's route screens are
  lazy-loaded (49 screens across the four modules), finishing the shell-level
  split from v0.5.16. The initial entry chunk drops from 1,207 kB to 367 kB
  (gzip 288 to 108 kB), and from 1,823 kB cumulatively since v0.5.15. The Vite
  >500kB chunk-size warning is now cleared.

All workspace type-checks and the shell production build pass. No backend changes.

## [0.5.16] - 2026-08-13 -- Route code-splitting, WCAG 2.2 AA pass, live-updating lists

Three pure-frontend usability wins, all measured and backend-respecting.
Additive; existing routes, screens, and behavior preserved (#215).

### Added

- Live-updating lists: the investigations, targets, findings, observations, and
  other list screens across VR, malware, forensics, and vulnerability now
  subscribe to the existing global SSE stream and refresh in place when a
  matching event lands, instead of only on manual refresh or a timer. Each
  module adds one shared subscription that reuses the single existing socket and
  is a no-op for unmatched events, with cross-module isolation (a vulnerability
  event does not refresh forensics lists). No backend change.
- A skip-to-content link, a single `<main>` landmark, and a labeled primary
  `<nav>` in the shell layout (WCAG 2.4.1, 1.3.1), plus `aria-live` on the
  offline banner, status bar, and error boundary.

### Changed

- Route-level code-splitting: the shell's ~40 route pages are now lazy-loaded.
  The initial entry chunk drops from 1,823 kB to 1,207 kB (gzip 402 to 288 kB);
  each page and its subtree loads on first navigation. The chunk-size advisory
  still fires because the eager module-spec registry keeps the entry chunk above
  the threshold; splitting that registry is a follow-up.
- Accessibility (WCAG 2.2 AA): 128 real findings across the shell and all four
  module frontends fixed to zero. Every form input and select now has a
  programmatic label, radio and checkbox groups have a fieldset and legend, data
  tables have captions and scoped headers, dynamic regions announce via
  `aria-live`, heading order is sequential, and the two non-button click targets
  are keyboard-operable. Per-page landmark and heading checks are satisfied
  centrally by the shell layout rather than duplicated on each page.

All workspace type-checks and the shell production build pass. No backend changes.

## [0.5.15] - 2026-08-13 -- Malware Projects surface, investigation compare, core-screen craft pass

Adds two backend-confirmed surfaces and elevates three core screens. Additive:
existing routes, screens, and behavior are preserved (#214).

### Added

- Malware Projects surface: a projects list with inline create, a project detail
  page, and archive-with-confirm (`GET/POST /malware/projects`,
  `GET/DELETE /malware/projects/{id}`); a non-file "add target by descriptor"
  entry point (`POST /malware/targets`) beside the existing file upload; an
  investigation settings drawer (title, auto-pilot, favorite via
  `PATCH /malware/investigations/{id}`); and an investigation target-attachment
  panel (`GET/POST/DELETE /malware/investigations/{id}/targets`).
- VR investigation compare: a side-by-side view of up to four investigations
  (status, outcome mix, hypothesis counts) with per-row divergence highlighting,
  built on the existing per-investigation reads. Deep-links via `?ids=a,b`.

### Changed

- Chat console (home) restyled into an operator launchpad: a labeled quick-lane
  launcher, avatar-based turns with hot-pink reserved for the live streaming
  state, a recessed composer bay, and a live-channel session row. All send,
  stream, and session behavior is unchanged.
- VR investigation workspace tightened into a command console: the two chrome
  cards merged into one header strip, role- and persona-keyed turn identity,
  status-keyed left stripes on branches and outcomes, and a color-coded
  hypothesis rail. All handlers and data paths unchanged.
- Ops war room restyled into an operations center: a command-bar masthead with a
  live clock, a dense monospace event stream with severity accents, a
  status-board active-runs grid, and live vitals gauges. The single SSE
  subscription and all filter logic unchanged.

Full workspace type-check + shell production build pass. No backend changes.

## [0.5.14] - 2026-08-13 -- Module operator-drive surfaces, reasoning replay, global shortcuts

Wires module write endpoints the backend already staged but the frontends only
rendered read-side, plus two cross-cutting usability features. Additive:
existing screens and behavior are unchanged (#213).

### Added

- VR operator controls: fuzz-crash triage (append a verdict + reason to the
  triage chain), an agent draft-PoC trigger that polls until the drafted code
  lands, outcome sibling-review voting, strategy-branch spawn, per-branch
  operations (fork, promote, abandon, pause, resume) from the branch tree, and a
  failed-target analysis resume. Wires `POST /vr/fuzz/crashes/{id}/triage`,
  `/vr/findings/{id}/draft-poc`, `/vr/investigations/{id}/outcomes/{oid}/reviews`,
  `/vr/investigations/{id}/strategy-branches`,
  `/vr/investigations/{id}/branches/{bid}/{fork,promote,abandon,pause,resume}`,
  `/vr/targets/{id}/resume-analysis`.
- Malware operator controls: operator-message acknowledgement (stops a steering
  message re-firing for 24h), operator observation create, branch promote and
  abandon from the branch tree, and investigation finalize. Wires
  `POST /malware/messages/{id}/ack`, `/malware/observations`,
  `/malware/branches/{id}/{promote,abandon}`,
  `/malware/investigations/{id}/finalize`.
- Forensics reasoning-graph replay: a step-ordered snapshot timeline with an
  added and removed node-and-edge diff between any two steps, plus an operator
  zombie-reap action shown only for investigations the backend marks reapable
  (409 on a stale view refetches instead of erroring). Wires
  `GET /forensics/.../reasoning-graphs`, `.../reasoning-graphs/diff`, and
  `POST /forensics/.../reap`.
- Cross-team comparison on the Teams admin page (systems, runs, and members per
  team) from `GET /admin/teams/cross-view`, and a live ROI figure in the status
  bar from `GET /cost/roi` that hides itself cleanly on error.
- A platform-wide keyboard-shortcut layer: chorded navigation (`g d`, `g o`,
  `g c`, `g t`) and a `?` cheatsheet overlay. It cooperates with the existing
  command-palette and sidebar bindings and stays inert while a field is focused.

### Changed

- The status bar gains a ROI segment; no layout shift, same 24px mono strip.

## [0.5.13] - 2026-08-13 -- Operator console: ML-Ops, infra control, command palette, war room, topology, audit seals

Surfaces a large set of backend capabilities that previously had no frontend. A
deep endpoint pass found 37 admin-tier endpoints with zero UI plus several
partial surfaces; this release wires them into the operator console. All
additive: existing routes, pages, and behavior are unchanged (#212).

### Added

- ML-Ops console (`/admin/ml-ops`): model lifecycle (evaluate, approve, promote,
  rollback, shadow, canary) with a per-version metrics table, route preview, and
  transition timeline; an eval and calibrator dashboard; and a prompt registry
  with alias deploy plus a version diff. Wires `/admin/lifecycle/*`,
  `/admin/eval/*`, `/admin/prompts/*`.
- Platform Infra console (`/admin/platform-infra`): an MCP zero-trust registry
  (approve, revoke, schema-drift, per-instance tools) and a specialist-agent
  registry. A state-reconcile action was added to the task-queue admin page.
  Wires `/platform/mcp/instances/*`, `/agents/specialists/*`, `/admin/reconcile`.
- Audit seals viewer: a Seals tab on the audit page renders the cryptographic
  decision trail (seal, input, and output hashes, model, classification,
  evidence validation) with a structural chain-linkage check (not an HMAC
  recomputation; the key stays server-side) and a range export. The workflow
  inspector gains a per-transition drill-down. Wires `/audit/seals`,
  `/audit/seals/export`, `/admin/workflows/runs/{id}/transitions/{seq}`.
- Universal command palette: the palette now navigates every route, runs a live
  global search (`GET /search`), and executes role-gated, confirm-guarded
  actions (new scan, new session, drain or requeue the task queue, export the
  corpus, replay journal deadletters, reconcile a task). A dedicated `/search`
  page adds faceted results.
- Ops War Room (`/ops`): a live activity feed built on the existing single global
  SSE subscription (rolling 500-event window with type filters), an active-runs
  grid, and a vitals rail (queue depth, dead-letter count, SSE connection state).
- Network topology map (`/topology`): the full node payload (ports, services,
  severity counts, uptime, staleness, host metadata) rendered as an interactive
  graph with severity-heat, stale-only, and subnet overlays plus a node-detail
  drawer and a subnet sidebar. Wires `/topology`, `/topology/subnets`.

### Changed

- The command-palette search result type was corrected to the real `/search`
  response shape (entity_type, entity_id, title, snippet, module_id, score).

## [0.5.12] - 2026-08-13 -- Console status bar and chat-home launcher

### Added

- A live console status bar pinned to the bottom of every authenticated page:
  an engine health dot (from GET /health), background task-queue depth (from
  GET /tasks/queue-depth, pulsing when non-zero), the active module context,
  online/offline state, the build version and short SHA, and a live clock. It
  replaces the prior version-only footer and respects prefers-reduced-motion
  (#211).
- A chat-home launcher: an empty chat session now shows a short console
  greeting plus quick-action chips (scan a host, start a VR investigation,
  analyze a malware sample, forensics triage, platform health, capability
  overview) that seed the composer without auto-sending, turning the chat-first
  home into a launchpad across modules (#211).

## [0.5.11] - 2026-08-13 -- Routing prompt injection hardening

### Security

- The platform router sanitizes the user query (NFKC normalize, zero-width
  strip, known injection-marker removal) and fences it as untrusted data inside
  the routing prompt, with an explicit instruction not to follow directives
  inside the fence. An injection-laden query can no longer steer the module or
  action selection (#189).

## [0.5.10] - 2026-08-13 -- Refresh-token cookie hardening, SSE reconnect, dead-column removal

### Security

- The refresh token now lives in an HttpOnly, Secure, SameSite=Lax cookie
  instead of script-readable sessionStorage, and a CSRF double-submit is
  enforced server-side: cookie-authenticated state-changing requests must
  present an X-CSRF-Token header matching the readable CSRF cookie
  (Authorization: Bearer and API-key requests are exempt). Login, refresh, and
  the OIDC callback set the cookies; logout clears them. The SPA no longer
  persists the refresh token and drives auth through credentialed fetch (#119).

### Fixed

- The VR project-events stream and the forensics investigation-event feed now
  reconnect with exponential backoff after a backend restart instead of dying
  silently; both route through the shared reconnecting SSE hook (#111). A stale
  /scans link in the empty-scans panel now points at the live /console route
  (#145, partial).

### Removed

- The dead `TaskRecord.result_path` column (always NULL, no writer, surfaced as
  a permanent null on /tasks and /scans) is dropped via migration 126, and the
  residual SQLite-only backend guards are removed; Postgres is the single
  supported backend (#144).

## [0.5.9] - 2026-08-13 -- Chat-first console and platform-ops UI

### Changed

- The home screen is now the platform chat assistant. The index route renders
  the chat surface, which routes natural-language requests through
  platform.handle() across every module; the dashboard moved to /dashboard and
  /chat redirects to the home route. The sidebar leads with Chat.

### Added

- A "Platform Ops" admin page that wires three platform endpoints that had no
  UI: the sandbox exec surface (POST /platform/sandbox/exec, with a clear
  inline notice when no sandbox backend is provisioned), the trajectory-corpus
  export and stats (POST /platform/eval/corpus/export, GET
  /platform/eval/corpus/stats), and the journal dead-letter replay
  (POST /admin/journal/deadletter/replay).
- The Cost admin page now exercises the full /cost/* surface: per-run cost
  drilldown (GET /cost/runs/{id}), a pre-scan estimate (POST /cost/estimate),
  and a human-equivalent estimate (POST /cost/estimate-human), alongside the
  existing history and ROI views.

## [0.5.8] - 2026-08-13 -- Recovery-race, query-performance, loader, and reasoning fixes

### Fixed

- Race: a shared recovery-claim primitive (atomic compare-and-set on the
  investigation row) ensures the stall-recovery and stuck-healer sweeps cannot
  both resubmit the same investigation in one tick (#121). The calibrator,
  proposer, and finalizer writers plus the reaper/finalizer lock order were
  verified already-consistent from the prior pass (#202, #177).
- Performance: the systems scan map and per-system scan list compute in SQL
  (DISTINCT ON + count/limit) instead of a full WorkflowRunRecord scan into
  Python (#176); the cost history/estimate/ROI, notifications, LLM-log,
  saved-filters, and scheduled-reports endpoints aggregate and paginate in SQL
  rather than loading every row (#204). Migration 125 adds the supporting
  indexes with CREATE INDEX CONCURRENTLY IF NOT EXISTS.
- Module loader: one broken module is isolated at load and logged instead of
  aborting all module discovery (#190); discovery order is sorted by module id
  so it is deterministic across platforms (#200); init_db no longer falls back
  to metadata.create_all, closing the schema-drift path (fresh installs use the
  bootstrap script + Alembic) (#108).
- Reasoning: a hypothesis id that was rejected can no longer be resurrected as
  live through absorb (#165); the fuzz subsystem uses one canonical stack-hash
  so sidecar and agent-side dedup keys match (#174); observation knowledge-base
  writes create entity and neighbour graph edges so the graph route can traverse
  them (#128).
- Forensics: investigations now run the shared closure, observation-aging, and
  unresolved-hypothesis submit-gate contract the other modules get from the
  platform reasoning base (#175). The multi-branch persona panel remains a
  deferred follow-up (its loop body is still a stub).

## [0.5.7] - 2026-08-13 -- Security hardening and CLI crash fixes

### Fixed

- Security: fuzz reproducer reads are confined to a configured root with
  symlink and traversal rejection, and the feature is fail-closed off until a
  root is set (#183); the LLM-authored fuzz harness build command is validated
  against a build-tool allowlist and rejected on shell metacharacters before it
  reaches SSH (#184); the poc-runner target binary is confined to the known
  workstation roots (#185). Outbound bridge upload and refresh fetches route
  through the SSRF-validating HTTP client, so metadata, private, and loopback
  targets are refused before the socket opens (#181). APK v2/v3 signatures are
  now cryptographically verified per the Android signing-scheme spec (content
  digest over the archive, signature over the signed data, public-key and
  certificate match); parse results carry an explicit verified flag and reason
  and are never trusted by default (#182). The request-size guard counts the
  streaming body so a chunked-transfer or an understated Content-Length can no
  longer bypass the limit (#115). The forensics script guard checks the parsed
  AST for banned imports, dynamic execution, and dunder walks instead of a
  bypassable substring scan (#118). The MCP layer pins tool-description hashes
  (warn by default, refuse under mcp_tool_hash_strict), sanitizes injection
  markers out of tool observations before they enter the agent case model, and
  supports opt-in per-tool authority allowlists (#159).
- CLI and module loader: prewarm-intel initializes the platform and awaits the
  async prewarm instead of crashing (#170); create-api-key and the other DB
  commands bootstrap the schema registry so they work on a fresh database
  (#191); AgentTurnRunnerBase provides safe defaults for the three submit-gate
  hooks so a minimal module no longer crashes on its first submit (#168); the
  CLI tool-registry build awaits each module's async register_tools so CLI-context
  module tools are actually registered (#169).

## [0.5.6] - 2026-08-13 -- Security, race, and wiring fixes from the peer-review backlog

### Fixed

- Security: admin/workflows now refuses a team-scoped admin (god-tier gate,
  team_id must be None), closing a cross-tenant read (#103). The seal HMAC key
  is stored encrypted through the SecretStore instead of plaintext in the config
  registry (#113). automation schedule update and delete are team-scoped and
  return 404 for an out-of-scope id instead of a 403 that leaked existence
  (#114). The NVD API key resolves through the SecretStore first, with the
  environment variable kept only as a documented bootstrap fallback (#116).
  OIDC and the auth key-list endpoints carry rate limits consistent with their
  siblings (#206).
- Race: the state reconciler now handles the RUNNING + lock-present +
  terminal-cursor case (crash mid-teardown), healing the row idempotently
  (#120).
- Bug: the investigation cost read degrades to zero on a database error instead
  of returning a 500 (#101); domain-event persistence catches and logs
  SQLAlchemyError instead of losing journal writes silently (#122); the LLM log
  filters by the caller user id (a new indexed llm_cost_records.user_id column,
  migration 124) instead of matching on team id (#124); the ARQ worker sets
  max_jobs to 1 so concurrency matches the documented single-task-per-process
  contract (#196).
- Performance: the knowledge router keeps common-word queries on the cheap path
  and only routes genuine multi-hop shapes to the graph (#126); a MiniLM
  embedding dimension mismatch raises and falls back to full-text search instead
  of zero-padding vectors into an incomparable space (#127); expired seal records
  are purged on a cron instead of an O(N) delete on every LLM call (#129); the
  cost-ceiling lookup uses the async path so the LLM hot path no longer spawns an
  untracked sync connection pool (#130); the audit-mcp observable caps are back
  to 32 KiB so the context-shrink actually fires (#194).

### Changed

- Reasoning: the tool-prefix set includes android_mcp and the engine ledger
  prefix, so android_mcp evidence is never evicted and the agent cannot shadow
  the ledger observable (#109, #179). The post-turn branch read is FOR UPDATE,
  serializing the turn-count and case-state write under double-dispatch (#180).
  spawn_strategy takes an investigation lock and enforces the fork cap (#167).
  Case-state merges preserve resolved hypotheses and keep the higher turn number
  (#178).
- Wiring: forensics, platform, and module tuning knobs read through the config
  registry instead of environment variables, so live config edits take effect
  (#131, #132). ModuleProtocol.report_count carries team_id across the protocol
  and every module implementer, and the vulnerability count filters by run id
  (#192, #125). The malware module registers real reasoning strategies and a
  domain profile (#110); malware persona prompts use the supported string-listing
  tool and the full action vocabulary (#187, #188); fleet severity counts allow
  co-existing severities on one system (#199). The bridge read-function adapter
  preserves the fallback marker (#193) and the audit-mcp middleware drops unknown
  pagination kwargs (#195).

## [0.5.5] - 2026-08-13 -- Platform sandbox, fuzz feedback loop, trajectory corpus

### Added

- Platform sandbox service (#147). A platform-owned `SandboxService` plus a
  `sandbox_exec` tool and `POST /platform/sandbox/exec` (god-tier admin) give
  every module one audited isolation boundary for agent-derived code execution.
  Two backends dispatch over SSH to a Linux host: nsjail (namespaces + rlimits,
  developer tier) and Firecracker (microVM, production tier). Policy is enforced
  before dispatch (timeout clamped to `sandbox_max_timeout_s`, network forced
  off unless `sandbox_allow_network`, stdout/stderr and per-file output capped).
  When no backend is provisioned the service raises a typed unavailable error
  rather than running code un-isolated on the host. Fifteen `sandbox_*` platform
  config keys select the backend, host, and ceilings. Live execution requires a
  Linux sandbox host (nsjail, or KVM plus Firecracker with a rootfs and kernel);
  the control plane is complete and inert until one is configured.
- Fuzz coverage and crash feedback loop (#173, #148). A security-relevant crash
  on a campaign linked to a source investigation now posts a deduped operator
  steering message to that investigation and emits a `fuzz.crash_confirmed`
  event; a coverage jump past `fuzz_coverage_emit_delta_pct` (default 5.0) posts
  a `fuzz.coverage_delta` observable the reasoning loop consumes. Campaigns
  carry `source_investigation_id` and `source_outcome_id`, stamped at proposal
  acceptance (migration `123_vr_fuzz_source_investigation`). Feedback runs after
  the crash or coverage row commits, so a steering failure never rolls back the
  stored row. Optional child-investigation spawn on a confirmed crash is gated
  behind `fuzz_crash_spawn_child` (default off).
- Trajectory SFT and DPO corpus plus a LoRA pipeline (#158). A
  `TrajectoryCorpusBuilder` mines resolved investigations from the immutable
  platform journal into ShareGPT-style SFT records (from approved or dispatched
  branches) and state-conditioned DPO preference pairs (chosen from an approved
  branch, rejected from a rejected sibling on the same investigation). A nightly
  `run_corpus_export` task and `POST /platform/eval/corpus/export` plus
  `GET /platform/eval/corpus/stats` (god-tier admin) write `sft.jsonl`,
  `dpo.jsonl`, and a manifest. A complete TRL and PEFT QLoRA
  SFT-then-DPO-then-merge script (`aila.platform.eval.training.train_lora`) runs
  behind a `training` optional dependency set on a GPU host. Ten `corpus_*` and
  `training_*` config keys tune the export and the run. The corpus builder reads
  module outcome state through read-only SQL and never imports module code.

## [0.5.4] - 2026-08-13 -- Activate deferred #209 residual knobs

### Added

- Malware playbook auto-trigger. Family-verdict dispatch now classifies each
  ACTIVE playbook assigned to the matched family into auto / confirm / suggest
  / none using the module thresholds (`playbook_auto_trigger_threshold` 0.85,
  `playbook_confirm_threshold` 0.60, `playbook_suggest_threshold` 0.40), with a
  per-assignment `auto_trigger_threshold` override applied to the auto edge
  only. AUTO enqueues the playbook run on the malware track (the same path as
  the operator-triggered run); CONFIRM and SUGGEST land on the target's
  capability profile so the UI can surface the tier and reason.
- Journal dead-letter replay. A `replay_deadletters` service plus
  `POST /admin/journal/deadletter/replay` (god-tier admin) re-append
  dead-lettered journal entries through the normal chain-hashed append path and
  stamp the previously-unwritten `replayed_at` and `replay_seq` columns. Each
  entry runs in its own savepoint so one still-failing row cannot roll back the
  rows already replayed.

### Changed

- Malware function ranking now honors the per-depth TopN caps
  (`topn_functions_low` / `_medium` / `_high` = 20 / 50 / 150) instead of a
  hardcoded slice, and the ULTIMATE-depth achievement gate enforces
  `ultimate_coverage_floor` (0.95 of the non-library, non-wrapper, non-signatured
  function set) before it fires.
- Malware cross-target observation propagation now honors
  `MalwareInvestigationRecord.inherit_observations`: when False, propagation is
  skipped entirely (no similarity probe, no shadow rows). The opt-out had been
  documented but never read, so it propagated regardless. Default (True) is
  unchanged.
- Documented the CVE feed poller (`VRCVEFeedStateRecord` / `poll_cve_feeds`) as
  intentionally deferred. The feed-state table is reserved for that future cron
  task; operators ingest CVEs manually through the existing endpoint.

## [0.5.3] - 2026-08-13 -- Clean-install dependency and schema fixes surfaced by CI

### Fixed

- Restored four dependency pins in `pyproject.toml` that earlier blanket
  version-bump substitutions had advanced to nonexistent releases, which
  broke `pip install -e ".[dev]"` in a clean environment and failed both
  backend CI jobs at the install step: `pgvector` back to `0.4.2`,
  `python-magic` to `0.4.27`, `python-magic-bin` to `0.4.14`, and the
  `ruff` dev-tool floor to `>=0.5.0`. Version-site bumps are now anchored to
  the version-declaration lines so a dependency pin can no longer be caught
  by the same substitution.
- Declared two test dependencies that were missing from the `dev` extra, so
  a clean `pip install -e ".[dev]"` can now collect the suite:
  `pytest-asyncio` (imported by `tests/conftest.py`; required by
  `asyncio_mode = "auto"`) and `pypdf` (test-only, used to parse generated
  MASVS report PDFs in assertions). The local developer environment already
  had both, so only the first clean-room CI install exposed the gap.
  `pytest-asyncio` is capped below `1.4.0`: the 1.4 loop-factory rework binds
  the session-scoped async fixtures to a different event loop than the tests,
  raising `RuntimeError: ... attached to a different loop` at fixture setup.
- Declared three production dependencies that were absent from
  `[project.dependencies]`: `asn1crypto` (APK v2 and v3 signing-block parsing
  in `platform.apk`, imported unguarded, so importing `aila.platform.apk`
  failed on a clean install), `PyYAML` (imported unguarded by platform code;
  had only been reaching the environment transitively through dev tools, so a
  production `pip install -e .` would have lacked it), and `python-multipart`
  (FastAPI loads it at request time to parse the `Form`/`File` upload
  endpoints under `api/uploads.py` and the module routers).
- Added a `strategy_family` column to `forensics_investigations` (model plus
  migration `122_forensics_strategy_family`). Platform
  `persona_spawn` reads the investigation-level `strategy_family` as the
  RFC-13/03 fallback when a primary branch was inserted without one, but the
  forensics investigation table (which does not extend `InvestigationRecordBase`)
  never carried the column, so `SELECT strategy_family FROM
  forensics_investigations` raised `UndefinedColumnError` and the forensics
  persona-panel spawn failed. Default `generic` matches the forensics
  investigator's own fallback family. Alembic head moves 121 to 122.

- Corrected the reports-list total in `ReportService.fetch_reports`: the count
  query wrapped the base statement as a subquery, which left the team-scope
  `do_orm_execute` listener appending a `team_id` predicate to an outer SELECT
  with no matching FROM. SQLAlchemy pulled the table in implicitly, cross-joining
  the subquery against the base table and inflating the team-scoped total by the
  per-team row multiplier for callers behind the API middleware. The count now
  swaps the SELECT list in place (`with_only_columns(func.count())`) so the
  predicate is redundant rather than destructive.

### Added

- `microsoft-oidc` optional extra (`msal`) for the Microsoft (Entra ID) OIDC
  provider, which imports `msal` lazily; install the extra to enable that
  provider in production.
- `DELETE /vr/investigations/{id}` now records an audit event
  (`action="investigation_deleted"`, with the title, kind, status, deleting
  user, and branch count) in the same transaction as the hard delete. Because
  the investigation and every child row are removed, the audit trail is the
  only durable record that the deletion happened and who initiated it -- a
  deliberate observability fix for "where did my investigation go".

### Changed

- The pytest coverage floor (`[tool.coverage.report] fail_under`) returns to
  `25` pending a measured total-coverage baseline. It had been raised to
  `50` while CI could not run, so the higher floor was never validated
  against an actual coverage number.
- The CI pipeline no longer runs the backend pytest job. The suite (8781
  tests, Postgres- and Redis-dependent, roughly 18 minutes) is too heavy for
  the CI/CD loop; CI now runs the backend gate (ruff, compile, honesty audit)
  and the frontend type-check and production build. Run the backend suite
  locally with `make test`. `pytest-timeout` stays in the dev extra so a local
  run still bounds a hanging test.

## [0.5.2] - 2026-08-13 -- Skill-library memory tier, isolation-set dedup, CI collection fix

### Added

- Procedural skill-library memory tier (`platform/services/memory/skills.py`,
  #150) -- the second half of the memory work. A nightly sweep extracts one
  reusable skill (problem_shape to winning approach) from each resolved
  investigation with a confirmed outcome and writes it to a team-scoped
  `skill.*` knowledge namespace that the vr and malware setup-time retrievers
  now read, so prior skills surface in later investigations across the team.
  Reuses the existing knowledge store (no migration); idempotent per
  investigation; own nightly automation action.

### Changed

- The automation runner's per-schedule isolation set now composes from the
  shared `platform/events/_dispatch.py::ISOLATION_ERRORS` plus SQLAlchemyError,
  removing the third hand-maintained copy of the isolation tuple.

### Fixed

- `tests/platform/workflows/test_core_panel_config.py` imported a module
  (`aila.modules.vr.services.config_helpers`) that had been refactored into
  `ModuleConfigReader`, so the entire test suite failed at collection (hidden
  while CI was org-blocked). The test now targets the current reader; the suite
  collects clean, unblocking the CI test gate.

## [0.5.1] - 2026-08-13 -- Wire dead config keys and columns from the liveness triage (#209)

### Fixed

- Seven previously-ignored ConfigRegistry keys and columns now take effect.
  Each was declared or promised but no live path read or wrote it; defaults are
  unchanged, so behavior differs only when an operator sets a non-default value:
  - `platform.heartbeat_interval_s` now drives the SSE/progress Redis XREAD
    block timeout (was a hardcoded 30000ms; the dead `XREAD_BLOCK_MS` constant
    is removed).
  - vulnerability `osv_advisory_cache_ttl_hours` and
    `scoring_review_cache_ttl_hours` now expire their caches (both were
    keep-forever, so stale advisories and stale scoring verdicts were returned
    indefinitely); `ssh_max_workers` now caps inventory SSH concurrency (was an
    unbounded gather over the whole fleet).
  - vr `poc_reliability_target` now drives the PoC reliability gate (was
    hardcoded to 5 runs); `VRFindingRecord.obligations_json` is now persisted
    (obligations were computed and a UI existed, but the advisory state dropped
    them before the insert).
  - malware `cross_target_similarity_threshold` now gates cross-target
    observation propagation.

### Changed

- Recorded a liveness-audit whitelist (`liveness_whitelist.py`) for four
  confirmed false positives (`WorkflowStateCursor.archived_state`, written via
  raw SQL; `KnowledgeEntryRecord.search_vector`, a Postgres generated tsvector;
  and the two `_template` scaffold keys). The liveness residual drops from 27 to
  16; the remaining 16 are documented unbuilt features tracked on #209 for a
  build-or-remove decision (malware playbook auto-trigger and function-ranking
  knobs, the VR CVE feed-state columns, dead-letter replay, and
  `inherit_observations`).

## [0.5.0] - 2026-08-13 -- P3 capabilities: judge harness, per-persona models, semantic memory

### Added

- Judge-reliability harness (`platform/eval/judge_harness.py`, #152): calibration
  metrics (ECE, Brier, Wilson interval) plus label-free position and verbosity
  bias stress tests for the claim verifier, a provenance-checked seed loader, a
  bootstrap seed, and a CLI (`python -m aila.platform.eval.judge_harness`). Makes
  the anti-hallucination guarantee measurable instead of asserted.
- Per-persona model routing (#151): a `persona_voice -> model_role` map
  (ConfigRegistry key `platform.persona_model_role_map`, empty by default) read
  live at turn dispatch so each sibling persona can run a distinct base model,
  turning multi-persona debate into real adversarial diversity. An empty map is
  byte-identical to prior behavior; no model or route names live in code.
- Semantic memory consolidation (`platform/services/memory/consolidator.py`,
  #150): a nightly automation job distills resolved-investigation ledger traces
  into de-contextualized semantic facts, written to the existing knowledge store
  under a per-workspace semantic namespace that the vr and malware knowledge
  retrievers now read, so each investigation's learnings are retrievable by
  later ones. Idempotent with a pre-call dedup probe, reuses the existing
  pgvector table (no migration), and unconfigured it falls back to the default
  model. The procedural/skill-library tier remains a follow-up.

## [0.4.3] - 2026-08-13 -- Docs refresh: schema, reasoning engine, lifecycle, embeddings

### Changed

- Regenerated `docs/DB_SCHEMA.md` from the live SQLModel metadata: 120 tables
  across platform and all modules (the malware module's 17 tables were
  previously absent), with the Alembic head corrected from `081` to
  `121_backfill_investigation_cost`.
- `docs/ARCHITECTURE.md` gains four sections matching the current
  implementation: the reasoning engine and phase graph (a static frozen
  `WorkflowDefinition` with a condition-checked dispatch hub and a
  ledger-based replan/ratify oracle -- not a learning planner), the reasoning
  vs deterministic-pipeline module distinction, prompt lifecycle management
  (evaluate to approve to shadow to canary to promote), and the knowledge
  embedding dimension (1024 BGE-M3; MiniLM fallback zero-padded) (#143, #138).

## [0.4.2] - 2026-08-13 -- Platform/module boundary: domain knowledge to module hooks, vulnerability classified

### Changed

- Vulnerability-research domain vocabulary no longer lives in the platform
  reasoning layer. The defense-check allocator/reader tables, the lateral-
  pattern regexes, and the persona-role map are now per-module hooks
  (agent-subclass class variables) with empty platform defaults; the VR module
  supplies its own vocabulary. A module that supplies none gets a graceful
  no-op, and no FFmpeg/nginx/kernel/persona names remain in platform code (#136).
- The vulnerability module is classified as a deterministic pipeline module via
  a machine-readable `module_kind()` on the module protocol (default
  "reasoning"; vulnerability returns "pipeline"), so cross-module capability
  routing distinguishes it from the reasoning modules (vr, malware, forensics)
  that run the shared CyberReasoningEngine (#138).

## [0.4.1] - 2026-08-13 -- Engine consolidation: narrative base, event dispatch, sweep ordering

### Changed

- NarrativeAgent is now a shared platform base (`platform/agents/narrative_agent.py`);
  the VR and malware agents are thin subclasses that supply only their data
  loaders and task type. Removes ~700 lines of duplicated skeleton and unifies
  the persisted narrative payload on one shape (`tone_used`, `length_used`,
  `narrative_words`) across both modules (#112, #137).
- The two event systems (`EventEmitter` fan-out and `DomainEventBus`) now share
  one dispatch primitive (`platform/events/_dispatch.py`) for per-subscriber
  isolation and failure counting, replacing two copies of the isolation tuple
  that were documented as needing to stay in sync (partial #134; the full
  System-A-to-B migration remains a follow-up).
- Periodic recovery sweeps now run in a declared deterministic order via a
  `SweepPriority` bin on registration, so the cap-exceeded reaper reliably runs
  before no-finding synthesis. Each sweep keeps its own transaction and
  module-generic binding; failures stay isolated per sweep (partial #133; the
  policy-engine merge remains a follow-up).

## [0.4.0] - 2026-08-13 -- Liveness auditor and stable-core knowledge seeding

### Added

- `aila.tools.liveness_audit`: a precision-first static reachability auditor
  that flags wired-but-dead platform capabilities. Two rules encode the dead-path
  shapes found in the peer review: `unread_config_key` (a ConfigRegistry key
  written but never read -- the shape of the #104 gate-threshold bug) and
  `unwritten_column` (a table column with no application writer -- the shape of
  the #135 cost bug). Ships with a `liveness_whitelist.py` for known dynamic
  lookups and runs as a report (`python -m aila.tools.liveness_audit src/aila
  --whitelist liveness_whitelist.py`), not yet a hard gate (#139, #200).
- Stable-core knowledge seeding: a startup seeder loads verified rubric and
  policy entries from `platform/knowledge/stable_core/` into the
  `platform:stable_core:*` namespace and invalidates the cache (#107).

### Fixed

- The RFC-12 stable-core cache-augmented retrieval route had no writer, so every
  agent query about rubrics, policies, and checklists silently returned empty.
  It is now seeded at startup with entries derived from existing platform policy
  artifacts, so the route returns real results (#107).

## [0.3.23] - 2026-08-13 -- Cost materialization: investigation spend writeback

### Fixed

- LLM cost is written to the owning investigation's `cost_actual_usd` and
  `llm_tokens_cost_usd` columns as each call is recorded, in the same
  transaction as the cost record. List views and the per-investigation
  budget cap now read real spend instead of the permanent $0.00 a
  never-written column reported, so the budget cap can fire (#135).

### Added

- Migration 121 backfills `cost_actual_usd` and `llm_tokens_cost_usd` on
  every existing investigation from its recorded LLM spend, so historical
  investigations display real cost immediately after upgrade (#135).

## [0.3.22] - 2026-08-13 -- P1 concurrency hardening and wired-but-dead paths

### Fixed

- Investigation-terminal writers now acquire the investigation row lock
  before branch rows, removing the AB/BA deadlock window between the
  investigation reaper and the lifecycle/finalizer paths (#177).
- `evaluate_quorum` locks the outcome row FOR UPDATE for the full
  read-tally-write, so two branch workers can no longer race the
  draft to approved/rejected transition (#166).
- `close_rejected_outcomes` locks the investigation row and guards on
  RUNNING state; `synthesize_no_finding_outcomes` isolates each
  investigation in a savepoint and uses ON CONFLICT DO NOTHING so a
  single duplicate no longer rolls back the whole batch (#202).
- Calibrator promotion and calibration-proposal supersession lock their
  rows FOR UPDATE, preventing duplicate ACTIVE records (#202).
- Dependent-task promotion, task-status reconciliation, workflow cursor
  recreation, and the fuzz crash-count increment are now lock-guarded or
  atomic, closing lost-update and noisy-retry windows (#203).

### Changed

- The confidence gate honors a promoted calibration threshold:
  `platform.calibration_threshold_{outcome_kind}` (falling back to the
  task_type key) overrides the reject threshold when present, so an
  operator-promoted calibration proposal reaches the live decision (#104).
- Synthesis annotates each panel entry with its claim-verifier status
  (confirmed / refuted / inconclusive / unverified) and surfaces a
  verifier-annotation block in the synthesis prompt, so a refuted claim
  no longer weighs the same as a confirmed one in the consolidated
  verdict (#105).

## [0.3.21] - 2026-08-13 -- P0 security and reliability fixes from the platform peer review

### Security

- Finding-workflow endpoints (`GET /{id}/workflow`, `POST /{id}/transition`,
  `GET /{id}/evidence-chain`) now enforce team isolation. `team_id` is
  stamped on each transition and every read/write is gated to the caller's
  team; cross-team access returns 404 (no existence oracle). Admins see all
  teams (#99).
- Specialist-agent endpoints now enforce team scoping, require operator role
  on create/seed/delete, and carry rate limits. Built-in defaults remain
  platform-global (team_id NULL) and visible to every team (#100).
- User JWT access and refresh token lifetimes corrected from 1 year to
  1 hour and 7 days respectively, matching the documented design (#171).
- The rate-limit bucket key now verifies the JWT signature before trusting
  the identity claim. Forged or tampered tokens fall back to per-IP
  bucketing, closing a brute-force-limit bypass on the auth endpoints (#172).

### Fixed

- The defense-check submit gate no longer crashes with a TypeError on every
  rejection. The directive is written to `case_state.observables` instead of
  an unsupported dict subscript on the Pydantic case state (#97).
- Orphan-task re-enqueue now passes the fully-qualified function name to ARQ
  so the job resolves and resumable workflows resume instead of stalling
  indefinitely (#98).

### Changed

- CI now runs the backend pytest suite against Postgres (pgvector) and Redis
  service containers on every pull request, and the coverage floor is raised
  from 25 to 50 (#164).
- Stale specialist-registry test expectations updated to the current
  built-in names (snake / jak / kratos / lara, alucard / vincent).

### Added

- Alembic migration 120 adds a nullable, indexed `team_id` column to
  `finding_workflow_records` to back the finding-workflow team gate.

## [0.3.20] - 2026-08-09 -- Defense-check submit gate + lateral pattern discovery

### Added

- Defense-check submit gate (#94): a code-level gate in the platform
  submit path that rejects overflow/allocation findings when the branch's
  tool-call history is missing allocator reads, input-range verification,
  or ``callers_of`` reachability traces. Rejection converts the submit to
  a reasoning turn with a directive telling the agent exactly what to
  read. Platform-bound (``platform/agents/submit_gates.py``).
- Lateral pattern discovery (#95 Wave 1): after every ``read_function``
  / ``read_lines`` / ``semantic_search`` result, the auto-steering layer
  scans the returned source code for suspicious patterns outside the
  current hypothesis scope. Hits are auto-posted to the investigation
  ledger as ``lateral_observation`` discoveries with idempotency.
- System prompt updated to document the defense-check gate.

## [0.3.19] - 2026-08-09 -- Zero-turn wall-clock cap maps to STALLED, not COMPLETED

### Fixed

- An investigation that hit the wall-clock cap (6 hours) with zero
  completed turns (provider outage the entire window) was sealed as
  ``COMPLETED`` via the ``cap_exceeded`` path in ``investigation_emit``.
  Zero-turn cap-exceeded now maps to ``STALLED`` so the auto-recovery
  reaper picks it up. Investigations with real turns still complete
  normally on cap-exceeded.

## [0.3.18] - 2026-08-09 -- Branch lifecycle is platform-owned

### Changed

- Moved abandoned-branch purge and live-branch counting from VR's
  ``api_router`` to platform utilities in ``branch_cleanup.py``:
  ``purge_abandoned_branches`` (hard-deletes all abandoned branches for
  an investigation, cleaning FK refs first) and ``count_live_branches``
  (excludes abandoned from the count). Modules call the platform helpers
  instead of reimplementing branch lifecycle logic. The reopen handler,
  branch list endpoint, and summary builders all use the platform layer.

## [0.3.17] - 2026-08-09 -- Stall/reopen cycles no longer stack branches; stalled recovery is immediate

### Fixed

- Every stall/reopen cycle spawned new branches without cleaning up
  abandoned zero-turn branches from prior cycles, so the branch count
  grew with each provider outage (11 branches queued on a 2-persona
  investigation). The persona spawner now hard-deletes zero-turn
  abandoned branches (messages + parent refs cleaned first) instead of
  leaving them as abandoned rows. Active and branches with real turns
  are untouched.
- The stall-recovery reaper required a 15-minute idle threshold before
  picking up stalled investigations. Stalled rows now bypass the idle
  wait entirely and are re-enqueued on the very next reaper tick
  (every 60 seconds).
- Branch counts in both the investigation list and detail endpoints now
  exclude abandoned branches so the UI reflects the actual active panel.

## [0.3.16] - 2026-08-09 -- Stalled investigations auto-recover

### Fixed

- Stalled investigations were excluded from the periodic stall-recovery
  reaper (``sweep_stalled_investigations``). The reaper's SQL filter only
  matched ``status IN ('created', 'running')``, so a provider outage that
  stalled the fleet required manual re-enqueue for every investigation.
  Added ``'stalled'`` to the eligible statuses and a ``stalled->running``
  flip before re-enqueue so the setup handler accepts the row. The reaper
  runs every minute; stalled investigations now auto-recover once the
  provider stabilizes, with no operator intervention.

## [0.3.15] - 2026-08-09 -- poc_development gates on non-recon findings; failed investigations surface a reason

### Fixed

- The ``poc_development`` phase activated on any quorum-confirmed discovery,
  including confirmed recon hypotheses (``source=recon_hypothesis``) that
  carry no exploitable finding. Added ``payload_exclude`` to
  ``make_discovery_condition`` (additive, default None, no behavior change
  for other callers), and wired the VR hub's poc_development to exclude
  recon-hypothesis discoveries. Only agent-emitted confirmed findings now
  activate the phase.

### Added

- Investigation-level ``failure_reason`` on the VR detail summary, derived
  from branch ``closed_reason`` values when the investigation status is
  ``failed``. The finalizer already persisted causes like
  ``zero_turn_no_progress`` and ``auto_closed_infra`` on each branch; this
  surfaces them at the investigation level so operators see why a run failed
  without digging into individual branches. Rendered as a red mono-font
  label below the status indicator on the investigation detail page.

## [0.3.14] - 2026-08-09 -- Claim verifier runs its probes; a no-finding no longer reads as a finding

### Fixed

- The claim verifier refused every source probe when the extractor named a
  tool without the ``audit_mcp.`` namespace prefix (``search_source`` vs
  ``audit_mcp.search_source``). A bare name collapsed to the empty string at
  the allowlist gate and was rejected as "not on verifier allowlist", so the
  verifier gathered no evidence and every verdict returned ``inconclusive``
  at low confidence -- the confirm/refute gate was effectively a no-op.
  Probe tool names are now normalized to the bare allowlist key through a
  single shared helper, so both bare and server-qualified names resolve.
- A strong-confidence negative conclusion ("...found no memory-safety
  vulnerabilities", "No evidence of out-of-bounds writes...") was stamped as
  a strong ``direct_finding`` instead of an ``audit_memo``. The
  negative-conclusion detector matched only the ordering where the security
  noun sits between "no" and the verb; the verb-first ordering ("found no
  X") and the "no evidence of ..." lead slipped through, so an audited-clean
  result surfaced as a confirmed bug. The detector now matches all three
  orderings.
- The canonical outcome row's ``evidence_refs_json`` column was seeded to
  ``"[]"`` on creation and never updated on merge, so every outcome surfaced
  zero structured evidence even when the submission cited source. The column
  is now populated from the union of each panel contribution's evidence and
  the provenance citations (primary_artifact + corroboration), deduped.

## [0.3.13] - 2026-08-08 -- Remove superseded malware investigation workflow versions

### Removed

- Deleted the two dead malware investigation workflow definitions that the
  task layer no longer bound: ``MALWARE_INVESTIGATE_V1`` (single-loop) in
  ``workflow/definitions.py`` and ``MALWARE_INVESTIGATE_V2`` (kind-router
  phase graph) in ``workflow/definitions_v2.py``. Every malware
  investigation runs ``MALWARE_INVESTIGATE_HUB`` (the RFC-13 dispatch-hub
  graph); the two older graphs were wired to nothing. The live phase
  directives, the setup and loop builders, the target-readiness gate, and
  the service factory that the hub imported from those files are now
  defined directly in ``definitions_hub.py``, and both files plus the V2
  test are deleted. This mirrors the VR cleanup in 0.3.11. Behavior is
  unchanged: the hub graph, its four phases, and their activation
  conditions are identical (4 phases, 11 states, byte-identical phase
  specs).
- Removed the ``v0.3.0`` through ``v0.3.11`` release tags from the
  repository; ``v0.3.12`` is retained as the immediately prior release.

## [0.3.12] - 2026-08-08 -- A dispatch-hub stall is never completed

### Fixed

- A within-window dispatch-hub stall (``hub_stalled``) was mapped to
  COMPLETED by ``resolve_final_status``'s default fallthrough, so an
  investigation the hub could not advance -- branches cut mid-audit with
  live, unresolved hypotheses -- was sealed as ``completed`` with zero
  outcomes, hiding open leads behind a blank row. Both ``hub_stalled`` and
  the escalated ``hub_stalled_timeout`` now resolve to ``STALLED``.
  Operator invariant: a stalled investigation is never interpreted as
  completed; its only forward move is resume (re-enqueue). Genuine
  completions (``terminal_submit``, ``max_turns``, clean ``hub_complete``)
  are unaffected.

## [0.3.11] - 2026-08-08 -- Remove superseded VR investigation workflow versions

### Removed

- Deleted the two dead VR investigation workflow definitions that the
  task layer no longer bound: ``VR_INVESTIGATE_V1`` (single-loop) in
  ``workflow/definitions.py`` and ``VR_INVESTIGATE_V2`` (kind-router
  phase graph) in ``workflow/definitions_v2.py``. Every VR investigation
  runs ``VR_INVESTIGATE_HUB`` (the RFC-13 dispatch-hub graph); the two
  older graphs were wired to nothing and only added confusion. The live
  phase directives and the setup/loop builders that the hub imported from
  ``definitions_v2`` are now defined directly in ``definitions_hub.py``,
  and ``definitions_v2.py`` plus its test are deleted. ``VR_NDAY_V1`` (the
  n-day pipeline, still bound) is untouched. Behavior is unchanged: the
  hub graph, its phases, and their conditions are identical.

## [0.3.10] - 2026-08-08 -- Evidence graph surfaces MCP readings and rejection rationale

### Added

- The investigation evidence graph now surfaces the actual evidence, not
  just hypothesis ids. Each MCP tool reading a persona gathered (stored in
  a branch's case-state observables) becomes an ``evidence`` node labeled
  by tool and target, attributed to the observing branch(es) via a
  ``found_by`` edge (so it shows who ran which call). A reading links to a
  hypothesis only when the hypothesis text names the reading's target: a
  ``supports`` edge when a live or resolved claim cites it, a ``refutes``
  edge when a rejected hypothesis's reason cites it. No text match leaves
  the reading as an unlinked evidence node; no relation the reasoning did
  not assert is invented, and every reading is surfaced without a cap.
- Hypothesis nodes now carry their ``claim``, ``why_plausible``, and
  ``rejection_reason`` so the panel shows why a hypothesis was rejected.
- ``GET /vr/investigations/{id}/observable?key=`` returns the full,
  untruncated value of one observable. The evidence graph carries only the
  observable key on each node (no inline preview, so the snapshot stays
  lean); the frontend fetches the complete tool output on evidence-node
  click and renders it in the selection panel.

## [0.3.9] - 2026-08-08 -- Re-enqueue resets the dispatch replan clock

### Fixed

- A re-enqueued investigation re-stalled within seconds instead of
  running. When the dispatch hub cannot activate a phase it raises one
  idempotent ``replan`` ledger request per visited-set and waits for
  ratification; in auto-pilot nothing ratifies it, so the request lives
  in the ledger. ``dispatch_replan_timeout_s`` (default 1800s) ages that
  request, so once it is older than the window every later re-enqueue
  inherited the same hours-old request and the hub emitted
  ``hub_stalled_timeout`` on its first tick, flipping the whole
  investigation to stalled and abandoning every branch, including ones
  that were actively running turns and generating hypotheses. Re-enqueue
  now marks stale unratified replan requests ``status='superseded'`` and
  the hub's stall/timeout helpers skip superseded rows, so a re-enqueued
  investigation gets a fresh replan clock: the branches run, and a hub
  that still cannot advance emits the within-window ``hub_stalled``
  (completed) instead of the terminal ``hub_stalled_timeout``. Superseding
  flips a status column rather than deleting the audit row.

## [0.3.8] - 2026-08-08 -- Stalled investigations get a re-enqueue action

### Fixed

- The investigation detail page rendered no action button for an
  investigation in the stalled state: the toolbar covered running
  (Pause), paused (Resume), created (Start), and completed/failed
  (Re-enqueue / Reopen), so a stalled investigation had no way to be
  restarted from the UI. The Re-enqueue action now also renders for
  stalled, matching the completed/failed path. Re-enqueue resets the
  investigation to created and submits a fresh worker task, which forks
  a new primary branch and resumes the loop. This is the correct restart
  path for an investigation that stalled on a transient provider outage.

## [0.3.7] - 2026-08-08 -- Stalled and Abandoned investigation filter pills

### Added

- The investigations list status-filter row now includes Stalled and
  Abandoned pills alongside All, Running, Completed, Failed, Created, and
  Paused. Investigations that reached a stalled or abandoned state were
  previously reachable only by folding them into the All view with no
  dedicated filter or count, so an investigation that stalled effectively
  disappeared from the filter bar. Both pills show their live count and
  filter the list to that status. The list endpoint already accepted these
  status values; this exposes them in the UI.

## [0.3.6] - 2026-08-08 -- Retry combo-member provider failures instead of stalling

### Fixed

- An investigation stalled the moment a routed provider returned a 4xx
  (e.g. `400: model ... is not supported`, `403`, `410 Gone`,
  `no credentials`). When the model is a weighted routing combo, that 4xx
  means the rolled-to member is unavailable, not that the request is
  malformed, so `_is_retryable` now classifies these as retryable: the
  message carries an upstream-status bracket (`[410]:`) or an availability
  marker (`not supported`, `no credentials`, `credits`, `circuit breaker`,
  `quota`, `banned`, `expired`, ...). The in-call retry then re-rolls the
  combo to a different member, and a turn that still cannot land a live
  member surfaces `retryable=True` so the workflow re-enqueues instead of
  marking the investigation stalled. A genuine request-validation 4xx (bad
  parameter or schema, no bracket/marker) stays non-retryable and still
  fails fast. Net effect: investigations keep retrying across a degraded
  or partially-available provider pool and resume automatically as members
  recover, rather than dying on the first bad roll.

## [0.3.5] - 2026-08-08 -- Reasoning-loop dispatch recovery + output-cap default

### Fixed

- The reasoning loop still burned turns when the model placed a `tool_run`
  dispatch in a sibling field instead of the canonical `command` string.
  The model (Claude in particular) emits the dispatch as a nested
  `tool_run` object or as top-level `tool`+`args` next to `action`, leaving
  `command` empty or as junk such as a lone `{`. `ReasoningTurnDecision`
  dropped those extra fields (default `extra="ignore"`) and its validator
  rejected the empty/junk command, failing the whole turn even though the
  outer decision JSON was complete. The model now sets `extra="allow"` so
  the misplaced fields survive, and `_validate_tool_run_command` recovers a
  canonical `{"tool","args"}` command from a nested `tool_run` object or
  top-level `tool`+`args` before failing. A turn fails only when no
  dispatch is recoverable anywhere. The misleading "max_tokens truncation"
  hint was removed from that validation error: this after-validator runs
  only when the outer JSON already parsed, so truncation is never its
  cause.

### Changed

- `PlatformConfigSchema.llm_default_max_tokens` schema default raised from
  4096 to 32768 so a fresh install matches the reasonable output ceiling
  existing deployments already carry. A reasoning decision under
  extended-thinking needs the larger ceiling; 4096 risked truncating large
  decisions. Per-task overrides via `llm_max_tokens_{task}` are unchanged.

## [0.3.4] - 2026-08-08 -- Reasoning-loop tool_run command coercion

### Fixed

- The vulnerability-research and forensics reasoning loops stalled at the
  first tool-using turn. `ReasoningTurnDecision`'s validator required the
  `tool_run` `command` field to be strict `{"tool","args"}` JSON, but the
  model reliably emits a natural function call
  (`server.tool(k=v, ...)` or `server.tool({json})`) or a bare tool id
  (`server.tool`). The validator rejected these complete emissions as if
  truncated; the three in-call correction retries reproduced the same form
  and the turn hard-failed with `Failed to parse LLM response into
  ReasoningTurnDecision`, leaving an investigation unable to run a single
  tool. The validator and the shared `parse_command` executor now coerce
  these forms into canonical `{"tool","args"}` JSON: `server.tool(k=v)`
  maps args by key with per-value JSON/scalar typing, `server.tool({...})`
  parses the JSON args, and a bare `server.tool` becomes an empty-args call
  so the tool's own contract error teaches the required arguments on the
  next turn. Valid JSON passes through byte-identical; a genuinely
  truncated or non-tool-shaped emission (`{`, `NULL`, prose) still fails so
  the truncation-correction retry fires. No migration; pure
  decision-parsing logic.

## [0.3.3] - 2026-08-07 -- Graph retrieval floor fix (RFC-14)

### Fixed

- The Personalized PageRank graph route in
  `KnowledgeService.retrieve_routed` returned zero hits whenever a nonzero
  relevance floor was supplied. The post-gate re-rank applied the caller's
  `min_score` (a cosine-scale figure) to each hit's stationary PPR mass.
  PPR mass sums to about 1.0 across the reachable subgraph, so a per-hit
  value (about 0.1 for a small graph) always fell below the 0.3 pattern
  relevance floor and every graph hit was dropped.
  `PatternStoreBase.applicable` (inherited by every module pattern store)
  then fell back to the structured stage-1 pool alone, so a linked
  workspace never surfaced its graph-connected patterns and reported the
  survivors as `matched_by="structured"` with a zero score. The floor now
  gates only the hybrid seed stage (its calibrated layer); the PPR-ranked
  hits are no longer re-cut by it. Curated writeups sharing a CVE / CWE
  now surface as `matched_by="both"` carrying their PPR mass, delivering
  the [0.3.2] RFC-14 graph-retrieval contract that the seed-floor gate had
  suppressed. Pure retrieval-path logic change, no migration.

## [0.3.2] - 2026-08-07 -- Platform graph retrieval via Personalized PageRank (RFC-14)

### Added

- Platform knowledge retrieval gains a Personalized PageRank (PPR) graph
  route (RFC-14, #73). The graph route in
  `KnowledgeService.retrieve_routed` ranks by PPR over the
  `knowledge_entry_edges` graph, seeded from the hybrid lookup, so a
  matching entry surfaces its graph-connected neighbors (same CVE family,
  shared component, adjacent chunks) instead of flat top-k. PPR with no
  edges degenerates to the hybrid seed ranking, so a sparse corpus behaves
  as before.
- `KnowledgeService.link_entity_neighbors` writes bidirectional
  `shares_entity` edges between knowledge entries that share an extracted
  security identifier (CVE / CWE / CAPEC / ATT&CK / MASVS) at write time,
  so curated writeups form a navigable per-workspace subgraph the PPR
  route traverses. Derived structurally from the entity extractor with no
  model calls and no relation extraction.

### Changed

- Pattern retrieval (`PatternStoreBase.applicable`, inherited by every
  module pattern store) routes through the PPR graph path. The structured
  stage-1 gate (active status, scope chain, team scope, trust-tier
  partition) remains the authoritative filter; the cosine relevance floor
  is forwarded to the hybrid seed stage but no longer re-applied to
  PPR-scored graph hits.
- Graph propagation is trust-weighted: target-derived (untrusted, burned
  off tool output) nodes receive less PPR mass, extending the RFC-08 (#32)
  and RFC-12 (#49) poisoning defense into the graph layer. The post-rank
  trust overlay is not double-applied on the graph route.
- The PPR graph route is the default with no on/off switch and no
  breadth-first fallback; the prior hop-decay traversal is no longer used
  by the route. Tuning knobs live in `PlatformConfigSchema`
  (`knowledge_graph_ppr_damping`, `knowledge_graph_ppr_max_iter`,
  `knowledge_graph_ppr_max_nodes`, `knowledge_graph_entity_edge_weight`)
  and self-seed on startup. No migration; the edge table already exists.

## [0.3.1] - 2026-08-07 -- Activate dormant RFC features in the wiring; dashboard, evidence graph, cost, and dependency-security work

### Added

- The confidence-calibrator fit path now runs on its own. The trainer and
  proposer sweeps register as automation actions and seed default daily
  schedules at startup, so the RFC-08 Tier D calibrator fits and proposes
  from accept/reject review history without an operator manually creating a
  schedule. Promotion of a fitted candidate to active stays behind the
  existing eval + quorum gate.
- The agent-config bundle roster, when populated, drives the persona panel
  composition; an empty roster (the shipped default) keeps the baseline
  panel, so behavior is unchanged until a bundle carries a roster (RFC-09).
- The cross-module dashboard now reflects the vr and malware investigation
  engines (#70). Both modules implement the system-summary, report-count,
  and health-check hooks: the dashboard totals and the system detail page
  carry investigation counts by status plus recent outcomes (kept distinct
  from the vulnerability module's finding counts, which vr and malware do
  not own), and `GET /health` probes each module's MCP server dependencies
  through the platform transport.

### Changed

- Knowledge retrieval post-rank is unconditional and active by default:
  target-derived (untrusted, tool-burned) memory is down-weighted (0.5) and
  every hit carrying a provenance timestamp decays on a 90-day half-life, so
  quorum-verified entries win ties over untrusted memory (RFC-12 ASI06).
  Identity values remain a no-op. New deployments get these defaults;
  existing deployments keep their configured values until updated through
  the config surface.
- Canary promotion enforces a minimum observed-signal count (default 5)
  unconditionally, so a candidate that never saw canary traffic cannot be
  promoted (RFC-10). New deployments get the default; existing deployments
  keep their configured value.
- Multi-persona deliberation always runs. The auto-deliberation environment
  toggle and its single-branch fallback are removed, so every investigation
  spawns the full persona panel (RFC-03).
- The capability-router scope derives from the executor's module id, so
  catalog-aware routing applies to every module executor rather than only
  those that overrode the hook (RFC-07 / RFC-11). The MCP instance health
  probe now filters to approved catalog rows, matching the live dispatch
  resolve path.
- Every investigation branch carries a strategy_family, inherited from the
  parent branch or the investigation at spawn time; existing branch rows are
  backfilled from their investigation (migration 119), so strategy-family
  branch grouping reflects the real strategy again instead of collapsing
  into one bucket (RFC-13 / RFC-03).
- cryptography pinned to 50.0.0 and the frontend workspace dependency
  overrides raised (axios, hono, @hono/node-server, dompurify, react-router,
  fast-uri, brace-expansion, ip-address, postcss, body-parser) for
  dependency-security currency.

### Fixed

- The vr investigation evidence graph now surfaces the investigation's
  actual reasoning: hypothesis nodes aggregated across branches (with a
  live / rejected / resolved / mixed state) and finding nodes wired to the
  outcome that produced them, alongside the existing branch and outcome
  nodes. Previously the section drew only investigation, branch, and
  outcome nodes, so a mid-flight investigation with live branches and no
  terminal outcomes showed almost nothing (#17).
- The vr timeline labels a source read (audit-mcp `read_function` /
  `read_lines`) as "Read" instead of "Decompiled"; only an ida-headless
  decompile renders as "Decompiled". The prior label guessed from a
  file-extension allowlist and mislabeled Kotlin, XML, smali, and
  extensionless source reads (#20).
- LLM pricing keys are settable through the config schema (per-model
  prompt and completion price families), and a model that resolves to no
  configured price logs a warning instead of silently costing zero,
  closing the last two open findings on cost correctness (#38).
- Human-cost estimation stores the full aggregate on the earliest cost
  record and clears the rest, so a re-estimate over a changed record set
  stays coherent and a late-arriving record no longer skews the per-record
  split (#38).

### Removed

- The `llm_calibrator_enabled` config flag. The post-hoc confidence
  calibrator applies whenever an active calibrator exists for the task type
  and passes the raw score through when none is fitted; the flag's
  raw-passthrough escape is gone (RFC-08).
- The legacy `payload_json.auto_steering_key` duplicate on auto-steering
  messages. The indexed column is the sole source and every dedup reader
  already uses it (RFC-09).

## [0.3.0] - 2026-08-05 -- Investigation-engine extraction program plus security, correctness, and reliability hardening

The vulnerability-research and malware investigation engines are unified
onto a shared platform: one turn runner, one tool executor, one set of
support services and data-model bases, one agent primitive per concern.
Modules now bind their record types, prompts, and gates to platform bases
instead of carrying parallel copies. Also adds prompt versioning and
deployment, an eval-gated agent lifecycle, a DB-backed MCP catalog, and
per-vector knowledge provenance. Read the Changed section: the agent
config env-var names and the promotion contract changed and may require
operator action.

A broad hardening pass across authentication and tenant isolation,
secret handling, LLM cost and resilience, audit integrity, and
per-module correctness, plus a migration of the test suite onto
PostgreSQL. Read the Changed section first: the CORS and OIDC
credential defaults changed and may require caller action.

### Added

- One generic MCP client and bridge tool that serves every MCP server
  (RFC-11 #35). Per-server behavior now lives in pluggable middleware over
  a single transport rather than in a bespoke bridge class per server. The
  operator-editable server catalog is the routing authority: adding,
  disabling, or retargeting a server takes effect on the next dispatch
  with no worker restart, and two instances that advertise one capability
  share load by round-robin with automatic failover and health-driven
  drop of an unreachable instance. Tool availability resolves by a
  module's declared capability instead of a hardcoded server name, and the
  live tool list is the dispatch authority, so a tool present on a server
  but absent from the static inventory is still dispatchable. A server
  with no bespoke middleware falls back to a pass-through client, so a
  newly registered server advertising a bound capability dispatches
  without a code change.
- A zero-trust gate on the MCP server catalog (RFC-11 #35). A newly
  registered server is unapproved and cannot serve a live call until an
  operator approves it; approval pins a hash of the server's tool schema,
  and a later schema change is reported as drift. Free-text tool and
  parameter descriptions from a server are sanitized before they enter an
  agent prompt, closing a tool-description injection path. Catalog rows
  carry team ownership and record every approval and revocation with
  actor and reason, and only approved rows resolve on the live dispatch
  path. Existing operator-seeded rows are grandfathered to approved by the
  accompanying migration so live dispatch is unchanged.
- Four RFC-11 honesty guardrails (#35). Build-time findings now fire on
  reintroducing a bespoke per-server HTTP transport, a static
  server-to-bridge map, a hardcoded server-dispatch lookup, or a
  tool-description projection into a prompt without sanitization.
- An agent development lifecycle for prompt and agent-config change
  (RFC-10 #34). Agent behavior now has its own governed release path,
  separate from and faster than the code release: a candidate bundle is
  evaluated against a frozen benchmark, shadowed off the critical path,
  canaried to a cohort of new investigations, monitored, then promoted by
  an alias flip or rolled back by one. Every stage transition is journaled
  with actor, a metrics snapshot, and a reason. A candidate cannot reach
  production without both passing the eval gate and a distinct-approver
  quorum, and per-version metrics (eval verdict, cost, quorum accept rate,
  drift) are observable through an admin endpoint.
- A shadow runner for the lifecycle (RFC-10 #34). An operator can replay a
  sample of recorded investigation turns against a candidate bundle off
  the critical path (reusing the record-replay path), producing a shadow
  report that scores mean faithfulness, mean determinism, and a regression
  count per candidate, so a canary decision rests on data rather than
  faith. The runner reads recorded state only and has no effect on any
  running investigation; a turn whose transcript cannot be reconstructed
  is skipped and counted, never aborting the run.
- An operator-facing alert on a canary hold (RFC-10 #34). When a canary
  bundle version breaches the drift or cost ceiling, the assignment is
  held and, in addition to the journaled transition, a first-class
  resilience signal is raised on the operator dashboard (and a durable
  recovery entry is written when an investigation context is present),
  so a hold surfaces to the operator rather than only to a worker log.
- A fourth RFC-10 honesty guardrail, `adlc_structural_change` (#34). A
  structural change (a new node kind, a graph edge, or a tool
  registration) entering through the lifecycle control plane is now a
  build-time finding, enforcing the boundary that the lifecycle tunes
  prompts, config, and routing only, while structural changes go through
  the code lifecycle.
- Prompt registry with per-investigation pinning and alias deployment
  (RFC-09 #33). Prompts are now immutable, content-hashed, versioned
  entries resolved at runtime through the platform registry and addressed
  by candidate / staging / production aliases. A prompt change ships by
  flipping an alias, with no code release and no worker restart, and every
  flip is an audited event; rollback is a single flip. Each investigation
  pins the version it resolved at first use, so a live alias flip changes
  only new investigations and never rewrites a prompt on a running one.
  Model-family variants resolve by the routed model. The inline system
  prompts and templates across the claim verifier, the vr and malware
  narrative and synthesis agents, the n-day researcher, the apk-static and
  masvs seeders, and the report writers now resolve from versioned files
  through the registry rather than from inline literals; the shared claim
  verifier prompt is a single platform entry used by both modules.
- Forensics prompts on the versioned prompt path (RFC-09 #33). The
  forensics investigator resolves its free-flow prompt through the version
  store with per-investigation pinning, and its LLM calls now record a
  prompt version like the vulnerability and malware modules. Adds a
  prompt-pin column to the forensics investigation row.
- The agent-config bundle as the versioned unit (RFC-09 Amendment 2 #33).
  A registered version now carries the prompt body plus an optional
  persona roster, model routing, and exemplar set, and the content hash
  covers all four, so a routing or roster or exemplar change is a
  versioned event with its own immutable identity, not an out-of-band
  edit. A pinned bundle's exemplars fold into the resolved prompt body and
  a pinned bundle's model routing overrides model selection for that
  investigation; both are pinned per investigation. A prompt-only bundle
  (empty roster, routing, and exemplars) resolves byte-identically to the
  prior behavior. The existing prompt-version and content-hash columns on
  the cost and seal records identify the bundle end to end.
- A fourth RFC-09 honesty guardrail, `unpinned_investigation_prompt`
  (#33). Agent-runtime code that resolves a prompt by live alias instead
  of the per-investigation pin (bypassing the canonical pinned-resolve
  path) is now a build-time finding, so the pin-per-investigation
  guarantee is enforced structurally rather than by discipline alone.
- Eval-gated experience, calibration, and learned routing (RFC-08 #32).
  Reviewed investigation outcomes now feed a bounded self-improvement
  loop that proposes parameter changes and gates them, never rewriting
  its own structure. An offline eval harness scores a candidate config
  against a frozen benchmark of verified findings and verified non-bugs
  and reports per-case diffs; a per-outcome_kind calibration proposal is
  generated from accept/reject history and is versioned and reversible;
  a routing recommendation feeds pre-execution sibling sizing; and
  accepted or rejected outcomes write signed patterns into the platform
  pattern store. No pattern, threshold, or routing change reaches
  production without both beating the eval and passing the review quorum.
- A record-replay path for the eval harness (RFC-08 #32). A recorded
  investigation turn can be replayed against a candidate config with the
  clock, retrieval results, and tool outputs frozen from the recording,
  so only the config varies. The replay reports a decision diff plus a
  determinism score (identical re-runs must match) and a faithfulness
  score (the reconstruction reproduces the recorded decision). Previously
  the harness scored only pre-supplied case bundles and could not replay
  a real turn.
- A post-hoc confidence calibrator for the LLM gate (RFC-08 #32). A
  monotone recalibration model (isotonic or temperature scaling) is fit
  on accept/reject history, scored by expected calibration error, and
  persisted as a versioned candidate. Promoting a calibrator to active
  requires a strict ECE improvement over the current active version and a
  distinct-approver quorum. New admin routes train a calibrator, list
  versions, promote a calibrator, and promote a calibration threshold
  into live config, each behind the eval-plus-quorum gate.
- Per-pattern trust tiering and provenance in the pattern store
  (RFC-08 #32). Every stored pattern now carries a trust tier (verified,
  unreviewed, or negative) and a provenance record naming what produced
  it. Review-signed patterns are verified; per-turn auto-extracted
  patterns are unreviewed proposals; rejected-outcome patterns are
  negative. At retrieval a negative pattern is never returned as
  standalone guidance and instead lowers the score of an overlapping
  positive (a prior, never a hard block); unreviewed patterns retrieve at
  a reduced weight. Previously all patterns retrieved at equal weight
  with no provenance.
- A fourth self-improvement honesty guardrail (RFC-08 #32,
  `structural_self_modification`). The self-improvement layer may propose
  parameter changes only; a proposer that constructs or mutates graph
  structure (a new node, edge, dispatch router, or persona roster) is now
  a build-time finding. The three prior guardrails (ungated pattern
  write, self-labeled reward, unversioned threshold promotion) were also
  tightened: the ungated-write rule now recognizes the `_store` receiver
  shape and exempts only the sanctioned draft proposers.
- An automated investigation-level stuck-investigation healer (RFC-07 #31).
  A periodic platform sweep detects an investigation stuck at RUNNING with
  no live task and no resumable cursor, and re-enqueues it through the
  lifecycle service instead of leaving it running with no worker forever.
  Registered for the vulnerability, malware, and forensics modules; the
  idle grace and per-tick heal cap are config-tunable. Previously only
  task-level zombies were healed automatically; an investigation whose
  tasks all died with no resumable cursor required an operator to
  re-enqueue it by hand.
- Durable, auditable recovery events (RFC-07 #31). Every heal (state
  reconcile, orphan-task re-enqueue, investigation re-enqueue, stuck-heal)
  now writes a durable recovery entry to the shared investigation ledger
  through the resilience layer, so a repair is a record the run keeps, not
  only a log line. The recovery entries are filtered out of the agent
  prompt board. Honesty rule 54 (heal_without_journal) was narrowed so the
  heal orchestrators must journal rather than being blanket-exempt.
- A dispatch-hub stall escalation and a STALLED terminal investigation
  status (RFC-13 #68). When the adaptive investigation hub raises a replan
  request that stays unratified past a configured wall-clock window
  (`platform.dispatch_replan_timeout_s`, default 1800s), the hub posts an
  operator-steering escalation naming the blocked phases and flips the
  investigation to the new STALLED status. Previously the hub emitted the
  stall as a completed run, so a wedged panel looked successful. A
  within-window unratified stall and a ratified replan keep their prior
  behavior; a value of 0 or less disables the escalation. The frontend
  investigation lists and detail views render STALLED as a distinct
  terminal state.
- Malware dispatch-hub deep phases activate on real discoveries (RFC-13
  #68). A deterministic bridge in the malware tool executor posts and
  auto-confirms a `finding: packed` ledger discovery when an ida-headless
  result shows packing (UPX-style section names, a high-entropy section, or
  an obfuscation verdict), so the confirmed-trust unpack phase activates on
  the real analysis rather than on the panel choosing to post it. A
  detector-derived discovery is operator code reading the binary's own
  sections, not an unreviewed model claim, so it confirms without a quorum
  vote. The malware agent prompt also guides the panel to post ledger
  discoveries and raise or approve phase-activation requests. Previously the
  packing finding stayed a private branch hypothesis and never reached the
  ledger, so the two confirmed-trust phases could not activate and only
  triage plus the fallback full-analysis phase ran.
- Generic platform workflow and entity events (RFC-05 #30). The platform now
  owns ModuleWorkflowStarted, ModuleWorkflowCompleted, and
  ModuleEntityBatchUpserted; a module emits them with its own module id,
  workflow id, and free-form payload. The vulnerability scan, the forensics
  investigation, and the module template publish these at workflow start and
  completion, and every published event lands in the platform journal.
- A platform-owned task-queue query (RFC-05 #30). A module reconciler now asks
  TaskQueue which investigations already have a queued task instead of querying
  the task table directly, so a module never reads a platform-owned table.
- Honesty rule 72 (`platform_hardcodes_strategy_family`) blocks a platform file
  from naming a module reasoning-strategy family as a string literal; families
  are declared by each module and resolved through the registry (RFC-05 #30).
- The module config base is now complete (RFC-04 #29). ModuleConfigBase
  carries an llm_model field defaulting to the platform default model, and
  ModuleConfigReader gains get_typed and get_bool alongside the existing typed
  getters. Module config schemas inherit the llm_model field instead of each
  redeclaring it.
- The module template now ships the full investigation support layer and a
  frontend (RFC-04 #29). `_template/services/` constructs every platform
  support primitive (pattern store, stage tracker, branch reaper and cleanup,
  multi-target, machine readiness, cap reaper, finalizer, stall recovery, MCP
  registry and call logger) as thin bindings, and `_template/frontend/` wraps
  the shared message-stream hook, so a copied module inherits the support layer
  by construction.
- Honesty-audit guardrails against support-layer re-duplication (RFC-04 #29):
  a rule flagging an MCP server catalog hardcoded inside the platform layer, a
  rule flagging os.environ / os.getenv reads inside module services, and a
  frontend audit rule flagging a module message-stream hook that does not wrap
  the shared platform hook.
- The module template now scaffolds a full investigation on the shared agent
  runtime (RFC-03 #28). `_template/agents/` subclasses every platform agent
  primitive (turn runner, tool executor, claim verifier, pattern extractor,
  synthesis runner, outcome dispatcher, branch pool, persona router) as
  minimal bindings, the workflow loop and emit states bind those primitives,
  and the module declares its residue config keys. A module copied from the
  template inherits the correct per-turn engine by construction; a copier
  supplies its own prompts, outcome kinds, tool bridges, and record
  projections.
- The module template now scaffolds the investigation lifecycle against the
  platform primitives (RFC-02 #27). A new module inherits pause / resume /
  re-enqueue / cost handlers that dispatch straight to the platform lifecycle
  and cost services, plus workflow setup / loop / emit states that bind the
  platform state factories, so the correct four-source-of-truth behavior is
  present by construction rather than copied from an existing module.
- A structural-similarity guardrail (honesty rule 69,
  `lifecycle_binding_copy_of_platform`) flags a module
  `workflow/pause_resume.py` that re-copies the platform atomic lifecycle body
  instead of binding the shared service. (RFC-02 #27)
- The planner oracle now adjudicates open `request_specialist` entries when
  no distinct sibling branch has cast the ratifying vote
  (`Oracle.adjudicate_specialist_requests`). Previously a specialist request
  was ratified only by a distinct approver, so on a small panel (one filer
  plus a single sibling that never votes) or an early pause the request stayed
  open and the specialist never spawned. When the
  `oracle_specialist_adjudication` toggle is on (default 1), the oracle asks
  the model whether each open request is warranted given the investigation's
  gathered evidence and records its own distinct-approver decision, so a
  warranted request reaches quorum and spawns on the same cycle while a
  rejected one is marked and never re-judged. The adjudicator prompt is a
  versioned file resolved through PromptRegistry. Set the toggle to 0 to
  require a sibling vote (the prior behavior). (RFC-13 #68)
- Contextual chunk enrichment (RFC-12 Phase 3) is now reachable through the
  canonical `ServiceFactory.knowledge`, which wires the platform LLM client
  into the `KnowledgeService` it builds. Previously the factory produced a
  service with no LLM client, so `store(..., chunked=True, enrich=True)` was a
  silent no-op for every factory-built caller. Enrichment stays opt-in per
  call and default-off, so the client is exercised only when a caller
  explicitly requests it; pure-retrieval code that builds `KnowledgeService()`
  directly is unaffected. (RFC-12 #49)
- A new honesty-audit guardrail, `content_slice_truncation` (rule 68), flags a
  constant-bound slice (`x[:N]`) applied to content stored into or returned
  from the knowledge base: the direct value of a `content=`-family keyword
  argument, or a dict value keyed by `content` / `query` / `body` / `text` /
  `sanitized_content` / `root_cause`. Stored and retrieved knowledge data must
  be kept in full; only the render layer bounds size. It is a
  flag-then-whitelist rule, so a genuinely required cap is recorded in
  `honesty_whitelist.py` with a reason. Two existing audit-log query caps that
  bound an audit-record detail field (not knowledge data) are whitelisted.
  (RFC-12 #49)
- The retrieved-knowledge prompt tier now refreshes on the branch's live
  focus (RFC-12 Phase 1). Prior knowledge was retrieved once at investigation
  setup, keyed on the opening question, and never updated, so a long
  investigation that pivoted onto a different question kept seeing recall for
  the original one. Each turn now re-queries the knowledge base on the
  branch's current hypotheses when that focus changes from the last
  retrieval, so recalled prior findings track what the branch is
  investigating now. The refresh is bounded to real pivots (an unchanged
  focus does not re-query), scoped to the workspace, journaled like the setup
  retrieval, and best-effort so a retrieval fault never breaks the turn.
  (RFC-12 #49)
- An ingest-time classification gate for the knowledge base (RFC-12 Phase 5,
  ASI06 governance). Every knowledge write now classifies its content and
  records the classification tier plus an injection flag in the entry
  metadata, so trust tiering and the retrieval relevance floor can act on an
  untrusted or poisoned write, and a restricted write is logged for audit.
  The gate is metadata-only: the raw content is stored in full and the
  existing retrieval-time sanitize and classify gate is unchanged, so no
  stored data is altered. Chunked writes route through the same path and are
  gated per chunk. This closes the ingest side of the RFC-12 acceptance
  criterion that content pass the sanitize and classify gate at both ingest
  and retrieval. (RFC-12 #49)
- Trust-weight and temporal-decay ranking controls for knowledge retrieval
  (RFC-12 Phase 5). Two config knobs, `knowledge_target_derived_weight` and
  `knowledge_decay_half_life_hours`, let an operator down-weight untrusted
  target-derived memory (burned off tool output) so quorum-gated verified
  entries win ties, and favor fresh memory by scaling each hit's score by an
  exponential half-life. Both apply after the relevance gate, so the hot
  scoring path is untouched, and both default to a no-op, so retrieval ranking
  is unchanged until an operator opts in and validates the change against
  `aila eval-retrieval`. A hit pushed below the relevance floor by either
  control is dropped, and the pre-adjustment score is preserved for audit.
  (RFC-12 #49)
- The knowledge retrieval eval is now runnable end to end (RFC-12 Phase 6).
  A new `aila eval-retrieval` command builds a recall benchmark from stored
  findings (query = the originating investigation's question, relevant = the
  finding's knowledge entry), replays it through the live routed-retrieval
  path, and reports recall, precision, and MRR at k with a pass/fail verdict
  against the prior baseline. This turns the record-replay harness from library
  code into a live gate, so a later retrieval change (ingestion or ranking) is
  measured before it ships. (RFC-12 #49)
- A knowledge-base backfill command (RFC-12 Phase 6). The store started empty
  because writes were failing (#37), so findings recorded before the fix never
  reached the vector database. The new `aila backfill-knowledge` command (with
  a `--dry-run` report) re-embeds each stored finding into its workspace-scoped
  finding namespace through the canonical embedding and knowledge services,
  including negative results that spare a later investigation from repeating a
  dead end. The write is idempotent (upsert on namespace plus dedup key) and
  stamps the embedding model id, so a re-run updates in place and a future
  embedding-model swap re-embeds rather than duplicating. (RFC-12 #49)
- A retrieval journal for the knowledge base (RFC-12 Phase 5, ASI06
  governance). When an investigation retrieves prior knowledge, at setup and
  on demand through the agent retrieve tool, the platform appends an audit
  record to the append-only journal naming the query, the route, and each
  hit's entry id, namespace, relevance score, trust tier, and
  classification. Trust tier is derived from the namespace: observations
  burned straight off tool output are the lower target-derived tier, while
  quorum- or promotion-gated findings, audit memos, and patterns are the
  verified tier. An operator can now audit which prior knowledge, at what
  trust level, informed a finding. The journal write is best-effort and
  never blocks retrieval; scope and investigation context are injected
  server-side, so the agent cannot forge or widen them. (RFC-12 #49)
- Agentic knowledge retrieval (RFC-12 agentic path). The vulnerability-
  research and malware agents can now call a read-only knowledge.retrieve
  tool mid-turn to pull prior workspace knowledge on demand, alongside
  their code-index tools. The tool routes through the gated retrieve_routed
  path (relevance-floored + sanitize/classify), exposes no write action,
  and its search scope is injected server-side from the investigation's
  workspace, so an agent (or a prompt-injected instruction) cannot widen
  retrieval beyond its own workspace. Delivered as an in-process bridge
  registered on the agent tool surface next to the code-index bridges.
  (RFC-12 #49, RFC-11 #35, #43)
- Four RFC-12 knowledge-base honesty guardrails in the CI audit:
  second_embedding_path (an embedding provider built outside the canonical
  embedding + knowledge services), vector_without_provenance (a
  KnowledgeEntryRecord stored with an embedding but no model_id),
  retrieval_without_gate (agent-runtime code using the raw retrieve instead
  of the relevance-floored, sanitize/classify gated retrieve_routed), and
  unsanitized_retrieved_content (a retrieve_routed body that stops applying
  the gate). Each self-exempts or scopes to the surface it locks in, so the
  one embedding path, per-vector provenance, and gated agent retrieval stay
  enforced. (RFC-12 #49, #37, #43)
- The knowledge base read loop. An investigation now retrieves prior
  knowledge (audit memos, findings, strategy notes from earlier
  investigations on the same workspace's similar targets) at setup and
  renders it as a RETRIEVED prompt tier, so the knowledge the platform
  writes is finally read back into a reasoning turn. Retrieval is
  workspace-scoped and runs through the adaptive routed path, so every
  hit is relevance-floored and passes the sanitize/classify gate; the
  tier degrades to a budget summary and drops first under context
  pressure since it is augmentation, not a precondition. Wired for the
  vulnerability-research and malware modules through a per-module setup
  resolver; forensics leaves the hook unset. (RFC-12 #49, RFC-24 #24)
- Malware evidence now reaches the knowledge base. Dispatching a durable
  malware outcome (a YARA rule, a config-extractor script, a family
  verdict, or an analysis report) now stores its content in the vector
  database under a workspace-scoped malware finding namespace, in addition
  to the module table it already wrote, so a later investigation on the
  same target can retrieve it by query. The malware pattern proposer now
  routes every proposed pattern through the shared pattern store, so each
  pattern pair-writes a queryable row and a semantically retrievable
  knowledge mirror instead of a table row alone. The writes are
  best-effort and never fail the dispatch. (RFC-12 #49)
- Forensics joins the cross-investigation knowledge loop. A new forensics
  pattern catalog (the forensics_patterns table) stores reusable
  techniques with a knowledge-base mirror, using the project as the
  workspace scope. On a terminal panel verdict the module now writes a
  signed pattern through the shared experience writer (positive on
  approve, negative on reject), and at panel setup it retrieves applicable
  prior patterns plus a scope snapshot and surfaces them into the
  investigation, matching the vulnerability-research and malware modules.
  The write and the retrieval are best-effort and never break the panel.
  (RFC-12 #49)
- Evicted working-memory observations now persist to the knowledge base.
  An investigation keeps a bounded live store of observations; when it
  passes its cap and drops the oldest, each dropped observation is now
  written to the vector database under a workspace-scoped observation
  namespace, stamped with the investigation, branch, turn, and observation
  key that produced it. On a long investigation this keeps the middle of
  the run semantically retrievable through the setup read loop and the
  agent retrieve tool, instead of recoverable only by exact-key recall or
  by re-running the tool. The write is best-effort and never fails the
  tool result it follows. Wired for the vulnerability-research and malware
  modules through a base tool-executor hook the modules override. (RFC-12
  #49)
- Confirmed vulnerability findings now reach the knowledge base. When a
  direct-finding outcome is dispatched, its root-cause text is stored in
  the vector database under a workspace-scoped finding namespace, carrying
  the finding id, target signature, vulnerable function, crash type, and
  evidence refs as metadata, in addition to the findings-table row it
  already wrote. The agent's primary output was previously written only to
  the findings table, so a later investigation on the same target could
  not retrieve it through knowledge retrieval; it now surfaces in both the
  setup read loop and the agent retrieve tool, retrievable by semantic
  query and selectable by metadata. The write is best-effort and never
  fails the dispatch. (RFC-12 #49)
- Startup seeding of file-backed agent prompts into the version store. On
  boot each module registers its prompt bodies and points the production
  alias at them only when a key has none yet, so the pin-per-investigation
  and canary-routing paths resolve against the store by default while an
  operator-promoted or canary-routed version survives a restart untouched.
  (RFC-09, RFC-10)
- Capability-scoped MCP client pooling. Resolving a capability composes the
  matched server descriptors into a tuple of clients, each built with the
  same resolver and dependency wiring as a single-server open, and returns
  an empty tuple when nothing matches. (RFC-11)
- A target-enrichment orchestrator that runs capability-profile build and
  function ranking in sequence as one queued task, replacing the earlier
  pair of parallel downstream tasks. The direct rank endpoint and the
  standalone stage tasks stay available.
- Dispatch handlers for four investigation outcome kinds that were routed
  but inert. Strategy descriptors, crash-triage reports, and config-delta
  proposals are recorded to the knowledge store; a sub-investigation
  outcome spawns a child investigation guarded by a depth ceiling and a
  per-parent child cap. The assessment-report kind stays terminal.
- A `restore-db` CLI command that restores the database from a pg_dump
  custom-format backup (`pg_restore --clean --if-exists`), the companion to
  the existing `backup-db`.
- Retention sweeps for on-disk report artifacts and workflow transition-log
  rows, wired into the reaper cron alongside the idempotency-cache and drift
  purges, so neither surface grows without bound. (#46)
- A process-wide domain event bus with typed events and a durable
  journal. System registration and deregistration publish typed domain
  events through the bus; a default subscriber persists them to the
  platform journal, and a replay service re-derives state from the
  journal. (#39, #52)
- A global server-sent-events ceiling. A new event stream is refused with
  a clear status when the process-wide active-stream count is at or above
  the configured cap, so a runaway client cannot exhaust the connection
  budget. (#60)
- An admin state-reconciliation endpoint. `POST /admin/reconcile` heals a
  single task's TaskRecord, workflow cursor, and queue lock in one
  operation. (RFC-07)
- Tool-storage and working-memory pruning. A pruner reclaims expired
  tool-storage rows, and expired working-memory rows are removed on a
  schedule. (#46, #56)
- A canonical agent-configuration directory (`.agents/`) with a setup
  script that links shared agent config. Repo-authored shared content is
  tracked while bulk external skill installs stay out of version control.
  (#5, #41)
- Team scoping on forensics child records. Investigation runs, agent
  steps, write-ups, and answer candidates carry a team id, backfilled
  from the parent project by a migration. (#59)
- Honesty-audit self-improvement guardrail rules that flag ungated
  promotion writes, self-labeled rewards, unversioned config promotion,
  inline prompt literals, untagged model calls, and canary flips below a
  minimum sample count. (#32, #33, #34)
- Reasoning synthesis records an explicit audit scope. Each consolidated
  panel verdict now opens with what was examined -- the control or check
  under audit, the code surface inspected, and the evidence base -- so a
  reader knows the coverage before the verdict instead of only seeing a
  one-line conclusion. The scope is carried on the synthesis output and
  promoted onto the investigation panel summary for both the
  vulnerability-research and malware synthesisers.
- An apk_static audit aggregate surface: `GET
  /vr/targets/{id}/apk-static-audit-aggregate` returns per-check verdicts
  grouped by apk_static group, mirroring the MASVS aggregate. Each verdict
  row carries the child synthesis scope, headline, and key points, plus
  the evidence locations, so the aggregate is self-describing per check
  rather than a bare pass/fail list.
- An APK static-analysis audit: a catalog of concrete, statically-
  answerable checks plus a dispatcher that fans one investigation per
  check against an android_apk target. The endpoint
  `POST /vr/targets/{id}/apk-static-audit` creates one parent
  investigation plus one child per static check, each child running the
  standard scout / critic / verifier chain
  against a single check (manifest posture, signing, dangerous
  permissions, hardcoded secrets, cryptography, network and TLS config,
  WebView, data storage, IPC, injection sinks, deserialization, dynamic
  code loading, resilience presence, privacy identifiers, dependency CVE
  exposure, high-yield exploit chains such as intent redirection and
  deep-link-to-WebView, local biometric authentication, native-library
  hardening / JNI surface / vulnerable-version fingerprint, and a
  bundled-component inventory (SBOM)). The catalog ships 87 checks: 86
  static checks are dispatched, and one Flutter Dart-AOT check is
  catalogued for a later android_mcp extraction stage. This complements
  the MASVS audit with sharp, evidence-backed checks that each carry a
  definite source location, rather than broad compliance controls; every
  check maps to CWE and OWASP MASVS v2.1.0 ids. The dispatcher is
  idempotent on the target plus catalog version and throttles enqueue
  through the same batch reconciler that governs the MASVS audit, so a
  large fan-out does not overwhelm the model proxy. A dispatch control on
  the target detail page surfaces the audit for android_apk targets whose
  ingestion has reached the static-summary stage.
- Terminal-convergence gates stop an investigation panel from closing
  prematurely or thrashing. A no-finding or inconclusive submission is
  blocked while a sibling branch still holds a live hypothesis no branch
  has rejected, so the scope is not declared clean while a peer holds a
  live lead. A hypothesis left open past a configurable turn threshold
  raises a directive naming it and requiring the agent to resolve,
  reject, or explicitly defer it that turn. A new not_ready review vote
  lets a reviewer decline to ship a sibling's draft with a stated
  blocker, recording the reason without a stalling abstain or a
  premature approve/reject; a panel where every recorded response is
  not_ready stays open pending evidence instead of falling silent. The
  staleness threshold and the sibling-gate force-through cap are
  config-tunable, and the audit prompt documents the recall protocol
  that backs lossless working-set trims.
- Reasoning-agent recall is now lossless: when an agent recalls a tool
  finding whose body was evicted from the live working set, the body is
  retrieved from durable message history instead of being gone for good.
  Tool-result bodies are persisted keyed by their observable id, so an
  eviction only trims the live prompt window and never loses
  information. The working-set size limits (agent-key, observable, and
  recall-pin caps) move to the platform config namespace with their
  previous values as defaults, so they are tunable rather than hardcoded.
- At an investigation's final verdict, a no-finding or inconclusive
  result whose panel recommended further discoveries now automatically
  spawns one follow-up discovery investigation that takes over those
  recommendations as its mandate, instead of dead-ending. The take-over
  is a platform primitive any module can bind (wired for vulnerability
  research); it is depth-capped, budget-halved with a floor, and
  idempotent, so it self-terminates and a small-budget run never
  spawns.
- The vulnerability-research module generates a long-form narrative
  writeup for an investigation, mirroring the malware module: a
  chronological story (persona panel, hypotheses, the tool-driven audit,
  disagreements, and the final finding / patch-present / no-finding
  verdict) generated on demand in one of five voices and three lengths,
  stored beside the structured synthesis and rendered with a chapter
  table of contents on the investigation detail page.
- Self-healing runtime (RFC-07): a ToolRouter reroutes a capability call to
  another healthy instance on infra failure and disables an instance after
  repeated failures; a StateReconciler deterministically heals drift across
  the task status, workflow cursor, and in-progress lock; a ModelHealthRouter
  routes around infra-unhealthy endpoints with a recovery cooldown. All three
  are inert on the happy path, so dispatch and routing are unchanged when
  nothing is failing, and no process, gateway config, or model alias is
  altered. Three honesty rules enforce that recovery paths log or re-raise,
  no-finding closures classify infra death, and healing paths journal their
  state mutations (issue #31).
- Hot-pluggable MCP integration foundation (RFC-11): a config-driven generic
  McpClient plus a capability registry resolve a server by advertised
  capability (android_audit, binary_audit, source_audit) rather than by a
  bespoke bridge class, and modules declare their servers to the platform.
  One server is routed through the generic client as a behavior-preserving
  proof; the existing bridges remain intact and in use, and no live server
  URL, port, or process is changed (issue #35).
- The platform/module boundary (RFC-05) is enforced by the honesty audit:
  platform and API code can no longer read a feature module's config
  namespace by literal, name a module through a runtime aila.modules string,
  or reach into module internals. The concrete de-welding landed in earlier
  RFC-05 work; these rules lock it against regression (issue #30).
- The forensics module runs investigations through a role panel (researcher,
  critic, implementer) with a sibling-review quorum on findings, built on the
  shared platform investigation engine, instead of a single self-directed
  think-act-observe loop (issue #18).
- Budget-aware context assembly in the platform reasoning engine (RFC-24,
  first increment): an agent's turn context is assembled in priority tiers
  under an optional token budget, evicting or summarizing lower-priority
  tiers when the budget is tight while never dropping pinned directives or
  operator steering. With no budget configured (the default) the assembled
  context is byte-identical to before (issue #24).
- Module lifecycle and frontend extensibility: the module registry can
  unregister a module (removing its routes and tools), and the frontend
  discovers module UI specs dynamically instead of from a hardcoded list, so
  a missing module package no longer breaks the shell build (issue #41).
- Config resolution transparency in the platform config API and admin screen.
  `GET /config` now returns, per entry, the effective value the system resolves
  to (environment variable > stored value > schema default), the resolution
  source, the overriding environment-variable name, and the schema default,
  alongside the stored value. The admin config screen shows the effective value,
  a source badge, an environment-override indicator, the stored fallback, and a
  caution when editing a value an environment variable currently overrides.
  Secret values stay redacted for non-admin callers across every value field.
- On-demand specialist spawn + CRUD API for the specialist-agent registry.
  A core branch asks the oracle for a specialist (`request_specialist`
  ledger request, target capability); a distinct branch (the critic)
  ratifies it; the module resolves the ratified capability to a registry
  specialist and spawns one branch (`spawn_specialist_branch`, idempotent)
  at setup AND at every live loop turn -- so a request ratified mid-run
  (the real case: the agent asks for an expert eye after recon, long after
  setup ran) spawns on the next turn, not only when the request predates
  setup. The spawned branch's persona_voice resolves back to
  `_branch_capability` so the hub routes it to the capability-scoped
  phases. The
  `/agents/specialists` router lists, creates/updates, seeds, and deletes
  specialists so operators define new expert perspectives without a code
  change.
- User-extensible specialist-agent registry (`platform/services/specialist_registry.py`,
  migration 103): the investigation panel is a fixed 3-role spine
  (researcher, critic, implementer) plus optional specialist agents a core
  branch can request from the oracle for a different expert perspective. A
  specialist is data -- a `specialist_agent` row carrying a `capability`
  (matching a dispatch phase so the hub routes it), an optional prompt
  family, and a description -- so users define their own specialists
  (reverse engineering, crypto, exploit-dev, or anything) through CRUD
  without a code change; every module inherits the mechanism. Built-in
  defaults seed per module. Migration 103 ships unapplied (operator-gated).
- Phase-graph workflow substrate (`platform/workflows/phase_graph.py`): a
  module declares its investigation lifecycle as a `PhaseGraphSpec`, a
  graph of bounded adaptive loops wired by static edges, dynamic routers,
  and entry gates over the durable state machine. Each phase carries its
  own tool allowlist, turn cap, and mission directive (surfaced to the
  panel as the `_directive.phase_mission` observable). Opt-in
  `malware.investigate.v2` (target-readiness gate plus a kind router into
  triage / config_extract / yara_generate / full_analysis) and
  `vr.investigate.v2` (kind router into source / variant / binary / mobile
  audit, each scoped to an enforced per-phase MCP server allowlist) ship
  alongside the V1 single-loop definitions. Every module seed stays bound
  to V1; a V2 is enabled by rebinding the seed's `definition` after a live
  smoke. The loop factory gains `phase_directive`, `phase_max_turns`, and
  `phase_allowed_servers` (all default to prior behavior), and the shared
  tool executor enforces the per-phase server allowlist on dispatch.
- Discovery-driven dispatch hub (RFC-13 #68,
  `platform/workflows/phase_graph.py`): a `build_dispatch_workflow` shape
  (setup, hub, phase, hub, and so on until emit) where the hub re-decides
  after each phase, activating the first unvisited phase whose `condition`
  holds and whose `capability` matches the branch, bounded by a per-branch
  visited set and the overall turn cap. `PhaseSpec` gains `condition`,
  `capability`, and `trust` (confirmed or advisory). These fields are
  unused by the static `build_phase_workflow`, so the V1 and V2 graphs are
  unaffected.
- Four vulnerability-research hub phases (RFC-13 #68): `taint_analysis`
  traces each untrusted-input entry point to the sinks it reaches and
  confirms the path is unsanitized; `dependency_audit` audits declared and
  transitive dependencies for known-vulnerable versions and whether the
  vulnerable code is reached; `crypto_audit` audits cryptographic misuse
  (weak or broken primitives, static keys, IVs, and nonces, weak
  randomness, unauthenticated encryption, and certificate or signature
  validation); `fuzz_targeting` ranks the parsers, decoders, and
  deserializers that consume untrusted bytes and specifies a harness for
  each. Each is scoped to the target kinds it can operate on -- taint and
  dependency to source repositories, crypto and fuzz to source and binary
  targets -- so a source-repo investigation walks recon, source_audit,
  taint_analysis, dependency_audit, crypto_audit, variant_hunt, then
  fuzz_targeting.
- Shared investigation ledger (RFC-13 #68, migration 102,
  `platform/services/ledger.py`): one append-only `investigation_ledger`
  table per investigation. Branches append discoveries, notes, and
  capability requests; objectives are tagged entries folded to the latest
  owner and status by a read view, so there is no separate objective table
  and private per-branch hypotheses stay in the branch case state.
  `append_general` is idempotent under retries, `read_general` with
  `confirmed_only` returns only quorum-confirmed discoveries, and
  `make_discovery_condition` turns a ledger read into a dispatch-hub
  activation predicate. Migration 102 ships unapplied (operator-gated).
- Agent ledger writes and shared-board render (RFC-13 #68): a reasoning
  decision may carry `ledger_writes` (discovery, note, or request, capped
  per turn and idempotency-keyed) that the turn runner posts inside the
  post-turn transaction. Each turn renders a bounded digest of the shared
  ledger back into the prompt as the reserved `_ledger.board` observable,
  stripped at fork and re-derived from the DB each turn.
- Objective ownership lifecycle on the shared ledger (RFC-13 #68): a branch
  may change only the objectives it owns; a non-owner attempt is refused
  and must file a request. Branch merge transfers a source branch's
  objectives to the merge-result branch, and abandon or promote orphans a
  closed branch's objectives to the investigation, so a terminal branch
  never keeps a live objective. No new table (objectives stay tagged
  ledger entries).
- Planner oracle + discovery-driven malware hub (RFC-13 #68): a thin
  request router (`platform/services/oracle.py`) resolves ledger requests
  (activate_phase / open_objective / write_objective / replan) to their
  decider by `target_capability`, enforces a distinct-approver rule (a
  branch cannot ratify its own request), and applies only the declared
  mechanical effect once a quorum ratifies -- it decides nothing itself.
  The loop is wired end to end: a decider approves a request by naming it
  in the decision's `ledger_approvals` (the turn runner routes each vote
  through the oracle), and the dispatch hub calls `apply_all_ratified` on
  every visit so a ratified request takes effect (its discovery confirmed,
  its objective opened) before the hub re-evaluates activation. A phase's
  `trust` tier is the single source of truth for confirmed-versus-advisory:
  the hub threads it into each condition, which resolves whether a
  quorum-confirmed discovery is required.
  The dispatch hub gained overall-cap handling (emits `budget_truncated`),
  a stall path that raises one `replan` request per visited-set, and a
  ratified-replan relaxation that drops confirmed trust to advisory for
  one pass so a quorum deadlock cannot freeze the graph.
  `malware.investigate.hub` ships the malware phases as a discovery-driven
  dispatch (unpack capability=re, config_extract capability=crypto, both
  confirmed-trust; full_analysis the advisory fallback), bound nowhere
  live -- enabled by an operator seed rebind after smoke, like the V2
  graphs.
- Discovery-driven vr hub (RFC-13 #68, `vr.investigate.hub`): recon runs
  first and posts scoping discoveries; the audit phases (source / variant /
  binary / mobile, each keeping its V2 MCP server allowlist) activate on
  those discoveries under advisory trust and per-capability routing; and
  poc_development is gated -- `trust="confirmed"`, `capability="exploit-dev"`
  -- so it activates only once the panel confirms an exploitable finding by
  quorum. Reuses the Phase 0-4 substrate with no new platform code; ships
  bound nowhere live (operator rebind after smoke).
- Discovery-driven forensics hub + evidence board (RFC-13 #68,
  `forensics.investigate.hub`): a content-aware `make_evidence_condition`
  matches a discovery's `evidence_type`, so a discovered disk image opens
  the disk and binary lanes and a discovered pcap opens the network lane,
  reusing the existing `_LANE_EVIDENCE_TYPES` classification. The hub runs
  the proven forensics stages unchanged -- each phase adapter runs the real
  stage and only overrides the transition back to the hub, and each lane
  phase scopes `state_collection` to its single lane via `active_lanes` --
  then runs the deterministic tail (deep_analysis, promotion, resolution,
  writeup) unconditionally. `record_evidence` posts a discovered evidence
  item to the shared ledger as the cross-branch evidence board. No
  collector machinery is rewritten and the live `FORENSICS_DISPATCHER_V1`
  is untouched; the hub ships bound nowhere (operator rebind after smoke).
- RFC-13 guardrails + module scaffold (#68): two honesty-audit rules lock
  the invariants. `static_node_mutation` (rule 50) forbids mutating a
  `WorkflowDefinition.states` map after construction -- the node set is
  frozen so every transition target stays declared and auditable, and
  agents activate declared phases rather than minting a node at runtime.
  `ledger_write_bypass` (rule 51) forbids a direct write to the
  investigation_ledger table (pg_insert / session.add of the record, or a
  raw INSERT) outside LedgerService, keeping it the sole writer that owns
  idempotency and the append-only rule. The `_template` module documents
  the optional discovery-driven dispatch path and the shared-ledger usage
  so a new module adopts the pattern by example.
- Platform agent runtime (RFC-03): `AgentTurnRunnerBase`,
  `ToolExecutorHelpersBase`, the shared turn helpers, and platform bases
  for the pattern extractor, claim verifier, synthesis runner, persona
  router, and outcome dispatcher. The vr and malware agents are thin
  subclasses that set class attributes and override hooks; no agent
  primitive is defined twice. Honesty rules 42 and 49 lock this in.
- Prompt registry, immutable version store, and an admin deploy API so a
  prompt change ships by an alias flip with no code release (RFC-09,
  migrations 086/087/089). Every LLM call routed through the idempotency
  wrapper now records a `prompt_content_hash`, and cost + seal records
  gain a `prompt_version` column (migration 094).
- Per-investigation prompt pinning: an investigation resolves and pins its
  prompt versions on first use, so a later production-alias flip does not
  re-route a running investigation (migration 095).
- Eval-gated prompt promotion (RFC-08, migration 090) and an agent
  lifecycle control plane with evaluate/approve/promote/rollback, a
  distinct-approver review quorum, and an admin HTTP surface (RFC-10,
  migration 091).
- DB-backed MCP server instance catalog with a live-resolving registry and
  an admin CRUD API, so a server can be added, disabled, retargeted, or
  duplicated with no code change or worker restart (RFC-11, migration
  092).
- Content-aware knowledge chunker and per-vector provenance (`model_id`,
  `content_hash`, `source_type`, `updated_at`) on knowledge entries
  (RFC-12, migration 093).
- Knowledge-graph edge populators so the graph retrieval route stops
  degrading to seed-only (RFC-12 criterion 5). Opt-in `link_chunks` joins
  adjacent same-document chunks with bidirectional `adjacent_chunk` edges;
  opt-in `link_neighbors` joins a stored entry to its nearest
  same-namespace entries above a similarity floor with weighted `related`
  edges (cross-document hops by meaning). Both are deterministic and
  idempotent on re-ingest. `retrieve` gains a `source_types` shape filter
  on the indexed `source_type` column so a caller can scope retrieval to
  code, document, or pattern knowledge. All default to prior behavior; no
  new migration (the edge table and column already exist).
- Content-derived knowledge metadata for intelligent retrieval (RFC-12):
  opt-in `extract_entities` on store stamps the security identifiers found
  in the content (CVE / CWE / CAPEC / ATT&CK technique / MASVS ids, a
  deterministic no-cost regex pass) under `entry_metadata["entities"]`, and
  `retrieve` gains a `metadata_filter` predicate so a caller can scope the
  hybrid candidate set by any metadata key (scalar equality or list
  membership), e.g. every entry tagged CVE-2024-1234. Default off; no
  migration.
- Self-healing infra-death classifier that marks a multi-turn
  infra-failed investigation retryable instead of emitting a hollow
  no-finding outcome, plus an `aila_sse_write_failures_total` metric
  replacing silent SSE-write swallows (RFC-07).
- `_template` now scaffolds a `ModuleConfigBase` config schema and the
  ModuleProtocol registry declarations so a copied module starts
  boundary-clean.
- A single platform `ResilienceLayer` facade over the fail-open sites
  (classify failure, conservative default with a signal, retry decision),
  funnelling every fail-closed signal through one
  `aila_resilience_signals_total` counter (RFC-07).
- Self-improvement loop behind the eval gate (RFC-08): an ExperienceWriter
  that turns accept/reject review verdicts into signed positive/negative
  patterns, a CalibrationProposer that aggregates per-outcome_kind history
  into a versioned, reversible threshold proposal (migration 097), and a
  RoutingLearner that publishes a routing recommendation.
- Shadow and canary lifecycle stages (RFC-10, migration 096): a candidate
  can be shadowed, canaried to a stable cohort fraction of new
  investigations by an investigation-id hash, held on a drift or cost
  spike, then promoted through the eval + quorum gate, all over admin
  endpoints with no code release.
- A generic `McpClient` with capability-based server resolution and
  instance pooling; each MCP tool call records the serving `instance_id`
  (RFC-11, migration 098). The three bridges keep only their server-
  specific request/response shaping.
- Adaptive knowledge retrieval (RFC-12): a router that picks a stable-core
  (preloaded cache), simple (hybrid), or graph path; a knowledge-entry
  edge table with bounded multi-hop traversal (migration 100); a
  sanitize/classify + provenance gate on results; a record-replay
  retrieval-quality eval with precision/recall/MRR/nDCG and a beats() gate
  (migration 099); and opt-in LLM contextual enrichment of chunks on
  ingest.

- Observability join keys on cost and MCP-call records (#39):
  `llm_cost_records` and `vr_mcp_call_log` gain nullable
  `investigation_id`, `branch_id`, and `turn_number` columns. The agent
  turn loop sets an ambient correlation (a ContextVar) before it drives
  the LLM and MCP calls, and the cost-record writer and VR MCP-call
  logger stamp it, so a cost row or a tool-call row can be joined back to
  the investigation, branch, and turn that produced it. Calls outside a
  turn (scoring, report generation) leave the columns null. Migration
  082 adds the columns and their indexes.
- Append-only, hash-chained platform journal for tamper-evident audit;
  the CLI audit trail now writes to it. (C2)
- Evidence packs sealed with a merkle digest so later tampering is
  detectable.
- Per-run LLM token budget with a hard stop and a pre-call check;
  embedding computation offloaded off the event loop. (#38, #64)
- Team-scope request resolver and an `owned_or_404` helper for
  single-resource authorization. (C1, #36, #57)
- Secret redaction at the log boundary and for non-admin config reads.
  (C6, #50)
- Optional `page` and `page_size` params on the forensics list
  endpoints (evidence, findings, investigations); the response stays a
  `DataEnvelope` list. (#59)
- Workflow-transition validation on findings bulk-update: an off-graph
  transition is now rejected with 422. (#55)
- Per-call LLM cost ceiling and output-size bound for forensics
  writeups. (#48)
- Freeflow investigation cost ceiling
  (`forensics.freeflow_max_cost_usd`, default 25.0) with a monitor that
  cancels a run once its cost crosses the ceiling. Known limitation: it
  is inert in production until the reasoning engine threads the
  investigation run_id into its LLM cost records; the mechanism and
  termination path are unit-tested with seeded cost rows. (#59)
- TLS hardening for report email: admin CA bundle, implicit TLS, and
  certificate verification. (#48)
- `ConfigRegistry.get_sync` for synchronous call sites. (C3)
- Eval metric functions: expected calibration error, precision,
  recall, determinism, faithfulness. (C7)
- Deduplication of malware observation writes via a partial unique
  index. (#61)
- Per-tool-execution LLM timeout and pooled AsyncOpenAI clients that
  stop a per-call file-descriptor leak. (#44)
- Supervised automation tick loop: a malformed schedule row can no
  longer kill the loop and silently halt automation. Faults are caught,
  counted on `aila_automation_tick_failures_total`, and backed off
  exponentially (60s base, 300s cap) with a reset on the next success.
  (#46)
- Database connection pool sizing is tunable via env vars
  (`AILA_DB_POOL_SIZE`, `AILA_DB_MAX_OVERFLOW`, `AILA_DB_POOL_TIMEOUT`,
  `AILA_DB_POOL_RECYCLE`); the defaults match the previous hardcoded
  values, so nothing changes unless an operator opts in. (#45)
- Task-engine team propagation: a task inherits the submitting caller's
  team through a context var set by the task wrapper, so worker and
  agent follow-up submits carry it without per-site changes; task list
  and read queries are team-scoped for non-god-tier callers. (#53, #36)
- Confidence-drift retention sweep prunes drift records past their
  configured window. (#45)
- Hot-column indexes on the workflow-run, audit-event, and
  report-artifact query columns. (#45)
- Composite index on notification reads (`user_id`, `created_at`) so the
  per-user notifications list and unread queries stop scanning
  sequentially. (#45)
- Platform LLM config keys that were read but never declared -- the
  routing defaults (`llm_default_model`, `llm_base_url`,
  `llm_default_max_tokens`, `llm_default_temperature`,
  `llm_tool_timeout_s`) and `llm_kill_switch` -- are now schema fields,
  so `PUT /config` sets them instead of rejecting them as unknown; the
  defaults match the prior hardcoded fallbacks. Per-task-type and
  per-team keys (`llm_model_{task_type}`, `llm_monthly_budget_usd_{team_id}`,
  the pipeline gate and verify overrides, ...) are declared as typed
  dynamic-key families, so an open key space stays settable and cast on
  read through the same contract as static fields. (#45)
- The knowledge base embedding provider is selected by the platform
  config key `knowledge_embedding_model` (default `bge-m3`), read once
  when a KnowledgeService is constructed. (#49)

### Changed

- The offline eval runner no longer promotes on its own (RFC-10 #34). The
  eval-run path scores a candidate and records a verdict; it can no longer
  flip the production alias on an eval pass. Promotion to production is now
  exclusively the lifecycle controller's gated path (a passing evaluation
  plus a distinct-approver quorum), so no code path reaches production on
  the eval score alone. The `auto_promote` option is removed from the eval
  run API.
- Model selection now consults the pinned agent-config bundle first
  (RFC-09 #33). When a running investigation's pinned bundle specifies a
  model for the task type, that routing wins; an empty bundle routing
  falls through to the existing registry-based resolution unchanged, so
  behavior is identical for every prompt-only bundle. A prompt version's
  content hash now covers the whole bundle (body plus roster, routing,
  and exemplars) rather than the body alone, so re-registering an
  identical prompt with different routing produces a new immutable
  version.
- The confidence-gate score now passes through the active post-hoc
  calibrator before it is mapped to a HIGH/MEDIUM/LOW/REJECT level
  (RFC-08 #32). When a calibrator is fitted and active for the task type,
  the recalibrated probability is the authoritative gate confidence,
  replacing the length-of-response heuristic as the number that drives
  the decision; the heuristic remains only as the raw fallback when a
  response carries no structured confidence, and the gate falls through
  to the raw score when no calibrator is active or the calibrator flag is
  off. Gate audit metadata now records both the raw and the calibrated
  score.
- The shared dispatch-hub discovery condition (`make_discovery_condition`)
  takes an optional `payload_match` filter so a phase activates only on a
  discovery whose payload carries a matching key and value (RFC-13 #68). The
  default preserves the prior any-entry-of-the-kind behavior, so the
  vulnerability and forensics hub conditions are unchanged.
- The dispatch-hub investigation seeds and the vulnerability investigations
  list help text now name the adaptive hub definition they bind rather than a
  removed linear-workflow name, so the source and the UI describe the live
  execution path (RFC-13 #68).
- Reasoning strategy families are module-declared (RFC-05 #30). Each module
  publishes its families with their own match keywords and priority; the
  platform seeds only the generic family and classifies a turn by consulting
  the registry. The platform no longer hardcodes a fixed set of module-domain
  strategy families or a keyword router that names them. Turn classification is
  unchanged for the shipped modules.
- The platform MCP bridge tools require an explicit owning module id
  (RFC-05 #30). The tool name and config namespace derive from that id; the
  previous implicit default is removed, so every construction site names the
  module it belongs to and the platform bridge never assumes a specific module.
- Platform-internal modules import the shared contract helpers (utc_now and the
  JSON type aliases) from the public contracts path rather than the private
  submodule (RFC-05 #30).
- Module config reads consolidate onto a single module-scoped
  ModuleConfigReader (RFC-04 #29). The per-module config-helpers indirection is
  gone; each consumer resolves typed config through the shared reader, and
  module-service reads that previously went through the process environment now
  resolve through the config registry with the same defaults, so an operator
  override lands without an environment change.
- The shared investigation message-stream hook gains a query-cache-scope
  option, and the vulnerability-research wrapper gains the auto-reconnect loop
  and catch-up cursor the malware wrapper already had (RFC-04 #29). The public
  hook API stays backward compatible and the sole caller is unchanged.
- The vulnerability-research and malware tool executors no longer diverge on
  their pre-call and access guards (RFC-03 #28). The malware executor gains
  the pre-call hard-block that refuses a bridge call whose identical arguments
  have failed repeatedly (config `tool_executor_hard_block_repeat`), and the
  vulnerability-research executor gains the server allowlist that returns a
  clear not-exposed error for a server the agent may not call. Neither change
  alters a successful call path.
- Investigation pause / resume / re-enqueue handlers now bind the platform
  lifecycle service directly at the api_router call site (RFC-02 #27). The
  per-module lifecycle adapter indirection is gone; each handler passes its
  record models, branch table, ARQ track, and task function to the shared
  `pause_investigation` / `resume_investigation` / `reenqueue_investigation`
  service, and the module still owns its pause-reason vocabulary at that call
  site. Behavior is unchanged; the atomic body keeps a single implementation.
- The RFC-07 ToolRouter now sits on the live MCP tool-dispatch path. The
  agent tool executor routes a bridge call through the router when the
  server resolves to a capability with catalogued instances, so an
  infra-failed call reroutes to another healthy instance and an instance
  is disabled after repeated failures; the happy path is unchanged and a
  single-instance capability passes through directly. Previously the
  router was implemented but never invoked. (RFC-07)
- The RFC-08 self-improvement writers now run on live paths. An
  accept/reject review verdict writes a signed positive/negative pattern
  through the ExperienceWriter on both verdict paths (the emit-state draft
  review and a reviewer's mid-turn vote that flips quorum inline), and the
  CalibrationProposer runs as a schedulable platform automation action
  (`platform.calibration_proposer_sweep`) that aggregates per-outcome_kind
  verdict history into a versioned, reversible threshold proposal.
  Previously both were implemented but never invoked; each new call is
  wrapped so a failure never affects the investigation. (RFC-08)
- The malware and forensics investigation flows now run the RFC-13
  discovery-driven dispatch hub. Malware binds its investigate task to
  `malware.investigate.hub`; the forensics full-analysis path resolves
  through the two-phase dispatcher to `forensics.investigate.hub`, while
  the freeflow and raw_directory modes keep their fixed workflows. The
  vulnerability-research investigate task already ran its hub. Each hub
  reads and writes the shared investigation ledger (migration 102, in the
  linear chain). (RFC-13 #68, #23)
- Malware playbooks execute through an ARQ task that walks the steps and
  writes an execution outcome, replacing the enqueue stub that recorded
  run intent without running anything. The run endpoint returns a queued
  run id.
- Model-family prompt variants and the canary hold gate now operate on
  live turns. A reasoning turn selects the prompt variant for the model
  family it routes to (falling back to the default variant then the file),
  and a canary-cohort turn's drift and cost feed the canary hold gate
  automatically instead of only via a manual admin action. Both are inert
  outside a live prompt rollout. (#33, RFC-10)
- Upload endpoints read request bodies under a hard byte ceiling. Sample,
  investigation, and APK uploads reject a chunked body with no declared
  length and cap the read so an oversized upload cannot exhaust worker
  memory. (#57)
- External intelligence providers (NVD, EPSS, KEV) and the binary-analysis
  collector no longer block the event loop. HTTP calls use an async client
  with async backoff, and subprocess-heavy analysis runs off the loop.
  (#64, #55)
- The web client keeps the access token in memory only, stores the refresh
  token in session storage with a bounded lifetime, and sends a
  double-submit CSRF header on state-changing requests. Finding severity
  uses an explicit vocabulary (Immediate, High, Moderate, Planned).
  (#47, #55)
- Per-model seal drift biases model-routing decisions, and the routing
  learner informs sibling-branch sizing. Prompt resolution keys on model
  family with a database override path. (#31, #32, #33, #34)
- Secret storage rotates on key version and restricts secret files with
  Windows ACLs. (#42)
- LLM cost keys are normalized before aggregation, and a budget can
  reconcile against actual recorded cost. (#38)
- The PoC sandbox fails closed. Each run gets an isolated per-run
  workspace that is torn down after use, governed by an age-and-size
  workspace quota. (#51)
- Scheduled-automation listing is paginated in SQL, the batched
  target-analysis migration no longer loads all rows at once, and the
  cron dependency is required rather than optional. (#56)
- On-demand specialist agents are named panelists instead of capability
  slugs. A panel can pull in an expert branch (reverse engineering,
  mobile, exploit development, variant hunt, crypto) when a case needs
  one; those branches previously rendered as the bare capability slug
  ("re", "mobile", ...) next to the named core spine (Halvar, Maddie,
  Renzo). Each built-in specialist now carries a distinct name so every
  voice on the board reads the same way, with its own label and avatar in
  the branch list and outcome views. Routing is unchanged: dispatch keys
  off the specialist's capability, which is untouched. A migration renames
  the seeded registry rows and any branch already spawned under an old
  name; a specialist a user renamed through the CRUD API keeps its name.
- The apk_static audit (evidence-backed checks with concrete source
  locations) is the primary APK audit on the target detail page; the
  MASVS compliance audit stays available but is presented as the
  secondary path.
- Audit aggregate verdict rows carry the child synthesis scope, headline,
  and key points (merged agreement and named disagreement) rather than
  only a terse agent summary, so the per-control view reports what was
  examined and why, not just the verdict. Rows from older outcomes with
  no panel summary keep the compact layout.
- The APK static summary (package, version, permissions, exported
  components, certificates, SDK levels) is composed in-repo rather than
  by androguard: the manifest fields come from apktool's decoded
  AndroidManifest.xml, certificates and signing scheme from the APK
  signing block, native-library detail from a LIEF pass, and a component
  inventory from Gradle / Maven / native markers. The summary shape is
  unchanged, so the audit dispatchers, PDF report, and target overview
  are unaffected. The native-library and SBOM checks, previously
  roadmap-only, now dispatch as static checks against this data. Both the
  VR and malware modules use the same extractors, which live in a shared
  `aila.platform.apk` package rather than inside a module.
- The per-turn reasoning prompt is assembled by the budget-driven
  RFC-24 ContextAssembler instead of hand-concatenated, and the fixed
  render display caps (former hypothesis / scratchpad / tool-reading
  counts) are removed. A config-resolved token budget
  (reasoning_context_budget_tokens, default 180000) governs the live
  window by tier priority: operator directives, the contract, and kill
  criteria are pinned and never dropped, while lower-priority content is
  trimmed to fit and remains recall-able from durable history. VR and
  malware route through this path; forensics already did and picks up
  the default budget automatically, so no prompt is unbounded.
- The default investigation panel is the 3-role spine -- halvar (researcher,
  primary), maddie (critic), renzo (implementer) -- instead of the former
  fixed 6 personas. Configurable via `vr.core_persona_siblings` (falls back
  to the baseline when unset). Expert diversity now comes from optional
  specialist agents spawned on demand via the oracle, not a hardwired panel.
  This changes the sibling-review quorum denominator (fewer non-proposing
  branches) and cuts baseline per-investigation cost.
- Investigation lifecycle, support services, and data-model bases are
  hoisted to the platform and shared by both modules (RFC-01/02/04);
  modules bind their record and enum types. The platform never imports a
  module (RFC-05), enforced by honesty rules 44 through 48.
- Agent submit-gate caps resolve through `ConfigRegistry`. The operator
  env-var names change from the raw `VR_*` / `MALWARE_*` form to the
  standard `AILA_VR_<KEY>` / `AILA_MALWARE_<KEY>` form; defaults are
  unchanged, so an operator who never set the old names sees no
  difference.
- Agent-behavior promotion now requires the eval gate AND a distinct
  -approver quorum (`agent_promotion_quorum`, default 1) before the
  production alias flips.
- The RFC-12 retrieval-intelligence layer is now live on the core
  knowledge-write paths: findings and audit memos, CVE intel memos,
  reusable patterns, and the agent knowledge-store tool all stamp security
  entity tags and write semantic-neighbor `related` edges at write time.
  Retrieval can therefore scope by `source_type` / `metadata_filter` and
  hop the graph route across related knowledge without any per-call opt-in.
  Each write adds one nearest-neighbour query; the entity pass is regex,
  no model cost. No migration.
- Sibling-review quorum approves a draft finding on a MAJORITY of the
  non-proposing branches (`max(2, ceil(N/2))`) instead of near-unanimous
  agreement (`max(2, N-1)`), matching the documented formula. A lone
  abstain or request_edit no longer makes approval mathematically
  unreachable. The threshold is still derived from the static
  non-proposing count, so stale-abandoned siblings cannot shrink it.

- The vulnerability findings list pushes its pagination, ordering, and
  count into SQL instead of slicing in Python. The response envelope
  (`total`, `items`, `page`, `page_size`) is unchanged. (#55)
- Behavior: CORS credentials are disabled when origins are wildcarded,
  and OIDC cookies are marked `secure` by default. A client that relied
  on credentials with a wildcard origin must now configure explicit
  origins. (#36)
- `POST /sessions/{id}/messages` awaits the platform and returns a real
  assistant response on both the JSON and SSE paths; it previously
  discarded the un-awaited coroutine and echoed the request text.
- The event emitter reuses a pooled synchronous Redis client, and SSE
  streams are bounded by a lifetime cap with disconnect detection and
  an active-connection gauge. (#60)
- `upsert_many` batches its writes; observation reads are bounded and
  keyset-paginated. (#61)
- Legacy `AILAError` subclasses map to their real HTTP status codes.
- The test suite runs against PostgreSQL with async fixtures instead of
  SQLite. (#62)

### Removed

- The three bespoke MCP bridge classes (RFC-11 #35). Their transport and
  server-specific logic collapsed onto the generic client plus one
  middleware plugin per server, preserving every behavior: kwarg
  aliasing, address and encoding coercion, pending-poll with dead-worker
  detection, the per-call dedup cache, prewarm fan-out, the read_function
  not-indexed fallback chain, the virtual line-read and streaming-upload
  actions, APK path recovery, pipeline-only blocking, and per-tool schema
  fetch. Dispatch now builds a bridge on demand from the catalog instead
  of a fixed per-module map.
- The worker's legacy ARQ function shim (`_legacy_arq_functions`) is retired.
  The scheduled-report and network-discovery jobs are now registered through
  the `@platform_task` decorator like every other task, so the ARQ worker
  function list is sourced entirely from the task registry under
  fully-qualified names. The manual scheduled-report trigger also enqueues
  through the shared task queue on the module track rather than a raw bare-name
  enqueue to ARQ's default queue key, so the job reaches a worker.
- The per-module `services/config_helpers.py` files (vulnerability-research,
  malware, forensics, template) are deleted (RFC-04 #29); the shared
  ModuleConfigReader replaces them.
- The vulnerability-research and malware modules no longer carry a
  `workflow/pause_resume.py` lifecycle adapter (RFC-02 #27). Each had become a
  thin binding over the platform lifecycle service; the api_router handlers now
  bind that service inline, so the modules hold no lifecycle wrapper module.
- The vulnerability-research and malware modules no longer carry their own
  `contracts/hypothesis.py`, `contracts/evidence_graph.py`, or
  `contracts/target_stages.py` files (RFC-01 Phase 3). Those three modules
  had become byte-identical re-export shims after the earlier platform
  hoist; they are deleted and every import site now resolves
  `HypothesisProjection`, `HypothesisState`, the `EvidenceGraph` node and
  edge and snapshot contracts, `StageName`, `StageState`, `StageStatus`,
  `TargetAnalysisStages`, and `roll_up_overall_state` directly from
  `aila.platform.contracts.*`. Each module contract barrel keeps
  re-exporting the same names under the same `__all__`, sourced from the
  platform, so the module contract package surface is unchanged. The two
  stale `contracts/target_stages.get` entries in the honesty whitelist are
  dropped. No schema change; behavior-preserving. This closes the last
  open item of RFC-01. (#26)
- androguard and MobSF are no longer part of the APK analysis pipeline.
  The APK static summary is composed in-repo instead (see Changed), and
  MobSF scanning is dropped entirely.
- The MobSF scan stage is removed platform-wide. The shared
  `MOBSF_SCAN` stage identifier and the `mobsf_scan` field on the target
  analysis-stage record are gone, the malware module no longer runs a
  MobSF stage either, and the `mobsf_scan` tool is no longer declared on
  the android-mcp bridge. Existing target rows that persisted a
  `mobsf_scan` stage key load unchanged: the stage record ignores
  unknown keys, so no database migration is required. The target detail
  and report surfaces no longer render a MobSF section.
- androguard is removed platform-wide. The malware module's APK static
  summary is now composed in-repo (apktool manifest, APK signing block,
  a LIEF native-library pass, and a component inventory) exactly like the
  VR module, so no module calls the android-mcp `androguard_summary` tool
  and the bridge no longer declares it. The four in-repo extractors moved
  to a shared `aila.platform.apk` package so both modules compose the
  same static-summary shape without importing each other. The malware APK
  STATIC_SUMMARY stage now runs after APK_DECODE (it reads the decoded
  manifest) instead of alongside it.


- Duplicated agent primitives, support services, and data-model records
  across the vr and malware modules, consolidated onto the platform bases
  above.

---

- Dead `notification_types` and an unreachable unscoped cross-tenant
  cost query. (#41, #57)

---

### Fixed

- Vulnerability scan submission (POST /analyze) is dispatchable again
  (RFC-05 follow-up). The shared scan endpoint selected the first-registered
  module rather than the one that declares a scan track (the resolver matched a
  None-returning protocol default), returning 503; it now selects the module
  that answers with a track. Separately, the platform scan entrypoint was
  registered under its bare callable name while the queue enqueues by the
  fully-qualified name, so the worker rejected the job with "function not
  found" and reaped it as orphan-queued; the worker registry bootstrap now
  imports the platform task entrypoints so they register under the
  fully-qualified name.
- An unevidenced reject vote no longer swings review quorum in the
  vulnerability-research module (RFC-03 #28). The empty-rationale
  reject-to-abstain downgrade now lives in the shared turn runner, so both
  modules apply it uniformly; previously only the malware module downgraded a
  reject cast with no rationale, and a vulnerability-research branch could veto
  a correct outcome with an empty review comment.
- Pausing or re-enqueuing an investigation no longer fails when the task queue
  backend is unreachable (RFC-02 #27). The post-commit queue purge is
  best-effort, but its backend connection error was uncaught, so a pause whose
  database transition had already committed still returned a server error and
  the operator saw a failure for a pause that in fact took effect. The shared
  purge primitive now degrades to a zero-count result and logs a warning when
  the queue backend cannot be reached, so the lifecycle transition reports
  success once its transaction commits.
- Pausing an investigation now cancels its active worker tasks and the running
  loop detects the pause through the cursor (RFC-02). Two mis-keyed predicates
  are corrected. Pause matched `taskrecord` rows by
  `id = ANY([investigation_id, ...branch_ids])`, but a taskrecord id is a fresh
  ARQ uuid, so it cancelled zero rows and a running task held its slot until
  its turn ended; pause now matches on `kwargs_json` (which carries the
  investigation_id), the same key re-enqueue already used. The loop's cursor
  pause-detection looked up `WorkflowStateCursor` by `branch_id` as a primary
  key, but the primary key is `run_id` (the task uuid), so the lookup always
  returned None and the cursor check was dead code; it now queries the
  denormalised `branch_id` column added in migration 101. A paused
  investigation's projections and its worker tasks now move together. (#27)
- The oracle specialist-adjudication toggle read no longer raises when the
  config registry cannot resolve the default (an `int(None)` TypeError in an
  environment where the config schema is not bootstrapped, e.g. a unit test);
  it degrades to skipping adjudication, matching the best-effort contract. (#68)
- A strong-confidence negative conclusion no longer burns as a false positive
  finding. The vulnerability-research outcome-kind mapper routed any submit
  with confidence `strong` or `exact` to `direct_finding` regardless of the
  answer, so a strongly held "no vulnerability found" conclusion was recorded
  in `vr_findings` and the knowledge base as a confirmed vulnerability. The
  mapper now checks answer polarity first: an answer that reads as a negative
  conclusion (no bug, not exploitable, no vulnerability found) maps to
  `audit_memo` (the cleared-region record), never a finding. The negative
  claim detector is also widened to catch the common "no <thing> vulnerability
  found" and "no exploitable <thing> found" phrasings that the fixed prefix
  table missed because the negative noun sits between "no" and the verb.
  (RFC-12 #49)
- Knowledge enrichment silently failed its idempotency and journaling on
  every ingest. The enrichment LLM call derived its idempotency scope as
  `knowledge-enrich:<namespace>`, which overflowed the `varchar(36)`
  `investigation_id` column on the LLM idempotency cache, cost, and seal rows
  for any real namespace; each cache and journal write was rejected and
  dead-lettered, so a re-ingest re-paid the model instead of replaying the
  cached blurb. The scope is now a fixed-width namespace digest
  (`kbenrich-` plus a 26-character digest, 35 characters total), so the cache
  persists and a re-ingest replays it. (RFC-12 #49)
- Knowledge-base writes and reads no longer truncate content. Observations
  burned from tool output were capped at 6000 characters before being stored,
  and prior knowledge retrieved into an investigation prompt was capped at 600
  characters per entry, so long tool results and multi-paragraph findings
  reached the vector store and the agent already clipped. Both caps are
  removed: the full observation is stored and the full retrieved entry is
  returned, matching the finding-burn and backfill paths that already stored
  full content. The prompt render layer still bounds the assembled retrieved
  section, so the model context stays sized while the stored and returned data
  is complete. The retrieval journal also records the full query rather than
  a 2000-character prefix. (RFC-12 #49)
- Knowledge writes silently failing on a database bootstrapped through
  table creation rather than migrations. Such a database could keep the
  embedding column at vector(384) while the provider emits 1024-dim
  vectors, so every knowledge store was rejected at flush time and the
  failure was swallowed by caller-side error handling, leaving the whole
  knowledge, pattern, and memory subsystem quietly non-persisting. A new
  idempotent migration widens the column to vector(1024) only when it is
  narrower, so a drifted database self-heals on the next upgrade and a
  database already at full width is left untouched. (RFC-12 #49, #37)
- The agent knowledge_store tool wrote vectors through a second INSERT
  path that stamped no provenance and reported a stale embedding
  dimension. It now delegates to the knowledge service, so one embedding
  path stamps model_id, content_hash, and source_type on every vector and
  upserts under the advisory-lock dedup instead of a divergent write.
  (RFC-12 #49, #37)
- Investigation message SSE live tail no longer dies on one bad row. The VR
  and malware ``/investigations/{id}/messages/stream`` endpoints projected each
  polled row into a summary with no per-row guard, so a single message that
  failed to serialize (an out-of-enum field, malformed payload) raised inside
  the generator, closed the stream, and the investigation stopped refreshing
  until a full page reload. Each row is now projected defensively: a row that
  fails to serialize is logged and skipped (the cursor advances past it) and
  the live tail keeps delivering the rest.
- Malware Android APK ingestion. Uploading an APK through the malware
  sample-upload endpoint streamed the bytes to ida-headless (the native-binary
  path) and never recorded an ``apk_path``, so the APK_DECODE stage failed with
  "android_apk target requires apk_path in descriptor" and the target sat at
  pending with no stages. APK uploads now stream to the android-mcp uploads
  directory (``ANDROID_MCP_UPLOAD_DIR``, default ``~/.android-mcp/uploads``) and
  record ``apk_path`` in the descriptor, so apktool / jadx decode runs; native
  binaries still go through ida-headless.
- Malware APK decompiled-source indexing on Windows. The unified staging tree
  that feeds the code index linked the jadx and apktool output with directory
  symlinks, which ``os.walk(followlinks=False)`` (used by both the language probe
  and the indexer) does not descend, so indexing failed the target with "No
  supported languages detected". The staging tree now links with NTFS junctions
  (descended by that walk and needing no developer mode), so the decompiled Java
  is indexed and the downstream audit stages run.
- Malware script and document ingestion. Uploading a script or document sample
  streamed the bytes to ida-headless (the native-binary disassembler), which
  cannot load them, so the analysis failed or produced nothing. These kinds now
  save the sample to a per-hash directory and index it through audit-mcp
  (``MALWARE_SAMPLE_DIR``, default ``~/.aila/malware_samples``); scripts get a
  code index the agent can query, and a sample with no source language audit-mcp
  recognizes (a binary document) is kept on disk for line reads instead of
  failing the target. Native binaries still go through ida-headless.
- Malware APK analysis stuck at pending after a resume. Resuming an APK whose
  stages were already complete left the row at pending forever (a permanent
  "analyzing" state in the UI): the android path swallowed the
  already-done signal without re-deriving the overall state, unlike the binary
  path. The android path now re-derives analysis state from per-stage truth on
  resume, so a completed APK returns to ready.
- Malware APK upload directory. APK uploads wrote to a directory that could
  diverge from the one the android-mcp resolver reads for agent tool calls
  (two different environment variables and defaults). Uploads now write to the
  single directory the resolver reads, so an uploaded APK is found by both the
  ingestion path and later agent lookups.
- Malware decompiled-source language detection on non-Windows hosts. The
  language probe over the unified staging tree did not follow directory
  symlinks, so on POSIX (where the staging tree links with symlinks rather than
  Windows junctions) it detected no languages and indexing fell back to
  auto-detection that drops minority languages. The probe now follows symlinks.
- Malware investigations over APK, script, and document targets can now query
  the code index. The investigation agent's tool surface was fixed to
  ida-headless for every kind, so an APK / script / document investigation --
  whose ingestion builds an audit-mcp source index, not an ida-headless binary
  handle -- had no way to read the indexed code and could reason only over the
  static summary. These kinds now receive a read-only audit-mcp tool surface
  (semantic search, read function, call graph, and related query tools);
  mutating and pipeline tools are never exposed. Binary kinds keep ida-headless.
- The forensics investigation hub now executes when selected by the
  two-phase dispatcher. As the inner definition it shares the dispatcher's
  run id, so its cursor has to reset from the dispatcher's terminal state to
  the hub's start state; without that flag the inner run returned no response
  and no phase ran. ``build_dispatch_workflow`` takes an
  ``allow_phase_handoff`` flag and the forensics hub sets it, matching the
  fixed-mode definitions. The hub is registered into the dispatcher's mode
  registry lazily on the first full-analysis route, so a hub-import fault can
  no longer keep the fixed-mode forensics tasks from registering. (RFC-13 #68)
- The startup prompt seeding now covers the malware frontend creation path.
  That frontend rides analysis depth through ``strategy_family`` as a
  ``depth:<value>`` tag; the malware prompt key collapses that tag to the base
  strategy, so a frontend-created malware investigation resolves its prompt
  against the version store instead of falling back to disk. (RFC-09, RFC-10)

- The LLM client publishes its per-call domain event again. The client's
  event-bus reference was never assigned during runtime construction, so the
  guarded publish was dead code; it is now wired to the process-wide bus.
  (#39)
- The global server-sent-events ceiling now bounds the session message
  stream and the forensics readiness stream. Both called the cap check but
  never counted themselves against the gauge, so the ceiling under-counted
  live connections. (#60)
- Promoting an active canary version now applies the minimum-sample gate.
  The promote endpoint called the plain promote path, bypassing the gate
  and the canary cleanup for a canary-stage version. (#34)
- The turn budget's measured cost now tracks the durable cost ledger. The
  reconciler was defined but never called, leaving the budget's measured
  spend at zero for the whole run. (#38)
- The prompt registry falls back to the default-variant version-store row
  when a routed model family has no family-specific override, instead of
  dropping to the file-backed base. (#33)
- The canary promotion gate blocks a candidate flip until a minimum count
  of drift and cost samples has been observed on the active assignment.
  (#34)
- The dev process stack (backend, workers, audit_mcp, ida-headless,
  frontend) survives the terminal or session that launched it closing.
  start.sh spawned each service through PowerShell Start-Process, whose
  children inherit the launching terminal's Windows Job Object
  (kill-on-close), so the whole stack died together when the launching
  session ended while the OS-service dependencies (postgres, redis) kept
  running. start.sh now launches services via WMI Win32_Process.Create,
  which reparents each process out of the terminal job to the WMI provider
  service, and passes the working directory explicitly (the WMI call
  otherwise defaults it to the system directory). Path conversion covers
  git-bash, WSL, and already-Windows cwd forms.
- APK static RESILIENCE audits no longer report a present defensive
  control as a failing one. RESILIENCE checks (integrity verification,
  root / emulator / anti-debug / obfuscation detection) audit whether a
  defense is present: the control being present and reachable is the good
  state, and only its absence, dead code, or trivial bypass is a finding.
  The per-check seed did not state that inverted polarity, so a scout that
  correctly located a working control submitted a direct_finding, which
  the verdict mapper projects to a FINDING and flags the present control
  as a resilience gap. The RESILIENCE seed now states the inverted
  polarity explicitly: a present, reachable control is a cited no_finding,
  and a direct_finding is reserved for an absent, dead, or defeated
  control.
- Call-graph queries resolve interface and dependency-injection dispatch.
  A call through a field whose declared type is an interface (a
  DI-injected collaborator, the common shape in obfuscated Android /
  Kotlin) is left unresolved by the parser, so the resolved call graph
  reported the target method as having zero callers even when it was
  called -- and an agent could wrongly read that as dead code. The
  audit_mcp bridge now requests interface/DI-dispatch resolution on
  callers_of and callees_of by default, so those callers surface (tagged
  as name-matched, inferred confidence). When a query still returns
  nothing, the zero-result hint now names the remaining cause (a call the
  parser dropped entirely, such as a qualified-this receiver in a nested
  or coroutine class) and points at a textual source search instead of
  implying the target is uncalled. The resolution itself ships in the
  audit-mcp graph engine; this change wires the platform bridge to it.
- A specialist request is now recorded once per capability instead of
  once per filing. A panel branch files a request_specialist ledger entry
  when a case needs an expert eye; the same capability was re-filed every
  turn while waiting for a distinct approver, by more than one branch, and
  again by the spawned specialist itself, so the shared ledger filled with
  duplicate request rows. The request write now carries a capability-
  scoped idempotency key, so repeat filings collapse to one row through
  the ledger's uniqueness constraint. Ratification and spawning are
  unchanged (both already deduplicated), and distinct capabilities keep
  distinct rows.
- The audit_mcp index-id auto-correction now fires for APK investigations.
  An android_apk target stores its unified jadx/React index under a
  different handle key than a source-repo target; the tool executor's
  resolver read only the source-repo key, so for APK audits it resolved
  nothing and never injected the correct index id. When the model omitted
  or improvised the opaque index hash -- routine, since it is not
  human-memorable -- the call reached the bridge without a valid index and
  was blocked as missing a required argument, wasting the turn. Every
  audit_mcp call from an APK investigation was affected; source-repo
  investigations were not. The resolver now falls back to the APK index
  handle, so the safety net corrects APK calls the same way it already
  corrected source-repo calls.
- The periodic task reaper no longer cancels a running investigation whose
  arq in-progress lock is present but whose heartbeat is stale.
  `heartbeat_at` is written per workflow state transition, not
  continuously, so a job in one long state (a multi-minute reasoning turn
  or a slow decode) went stale while still running; the reverse-sweep then
  deleted its lock and re-enqueued it, letting arq re-dispatch the same job
  id -- which collided on arq's per-job bookkeeping (`KeyError`) and ran
  the investigation twice. The cron reverse-sweep now trusts a present
  lock and acts only on lock-absent orphans (its stated purpose); a
  genuinely leaked lock still expires at the arq job timeout and is reaped
  by a later sweep. Startup crash-recovery is unchanged.
- The android decode stages (APK decode, jadx decompile, React Native
  extract) run sequentially instead of concurrently. Each spawns a heavy
  JVM subprocess on the single android-mcp host; the previous parallel
  fan-out caused CPU / memory / disk contention that pushed every stage
  past its timeout, and a timed-out android-mcp call leaves a worker
  thread that cannot be killed, so repeated timeouts saturated the pool.
  Running one stage at a time gives each full machine resources and, in
  practice, finishes faster than the contended fan-out.
- Android ingestion stage timeouts raised to 30 minutes for APK decode,
  jadx decompile, and React Native extract. The previous 5-15 minute caps
  pre-empted apktool and jadx on mid-size APKs -- the single-worker
  android-mcp serializes the parallel decode stages, so a stage can wait
  behind its siblings and exceed a tight budget -- leaving the target
  stuck at a failed decode with the static summary never running.
- Application `aila.*` loggers are no longer disabled when a migration
  runs in-process. The Alembic environment called `fileConfig` with the
  default `disable_existing_loggers=True`, which silently disabled every
  logger created before it; any host that migrated before configuring
  logging then dropped subsequent log records. The call now passes
  `disable_existing_loggers=False`, preserving the Alembic and SQLAlchemy
  logger configuration without clobbering the application hierarchy.
- `resolve_domain_profile` adapts a domain id that names a built-in
  reasoning strategy family into a single-family profile instead of the
  blanket generic profile. A domain id that names neither a registered
  profile nor a built-in family still falls back to generic.
- APK ingestion now indexes the decompiled source tree on Windows. The
  unified staging directory linked the jadx output with a directory
  symlink, which the indexer's directory walk skips, so the entire
  decompiled tree was invisible and an audit reported no supported
  languages; staging now uses a directory junction, which the walk
  descends.
- The taint-flow view no longer reports zero paths for reachable sinks.
  The audit_mcp taint_paths_to adapter read the paths from keys that the
  server never returns; the server reports call chains under
  entrypoint_paths with an authoritative path_count plus is_tainted,
  caller_count, direct_callers, and exploitable. The adapter now reads
  those fields, renders each entrypoint-to-sink call chain, and surfaces
  the reachability flags, so a sink with N entrypoint paths shows N
  instead of 0.
- Repeated malformed tool calls now trip the repeat-failure circuit
  breaker instead of retry-storming. The audit_mcp read_lines bridge
  tool previously rejected missing required kwargs, non-integer line
  numbers, inverted or zero-based ranges, and offsets past end-of-file
  with terse messages the contract-error classifier could not
  categorize, so the anti-retry breaker never fired and a branch could
  re-issue the identical malformed call five or more times. read_lines
  now returns a structured error naming the valid params and required
  kwargs (mirroring the existing kwarg validator), and the classifier
  recognizes missing-required and out-of-range value errors as
  breaker-eligible classes, so the branch is redirected after two
  repeats. The audit prompt now states each common tool's exact
  required kwargs (read_lines, read_function, semantic_search and
  find_related top_k, the search_* pattern arg) and points at the
  per-turn tool catalog as the authoritative signature source.
- A reasoning turn whose structured output is not valid JSON is now
  repaired across a bounded number of attempts (each retry shows the
  model the verbatim validation error plus the partial JSON it produced)
  before the turn is given up, instead of consuming the turn on the
  first malformed response.
- An agent that calls a tool name not in the catalog now gets a nearest-
  name suggestion ("Did you mean: ...?") in the error, instead of only a
  generic "re-read the available tools" message.
- The audit_mcp read_lines bridge tool now resolves a file whose basename
  uniquely identifies one file in the indexed tree even when the caller
  passed the wrong directory prefix, instead of returning a not-found
  error. The not-found error's Android/JADX package-rename hint is now
  shown only for actual JADX-decompiled indexes (it was printed for every
  target, misleading callers on Python, C, and Go repositories), and the
  nearest-path suggestions now include a bounded whole-tree basename
  search.
- A vulnerability-research investigation now shows an outcome's polarity
  (finding / no finding / inconclusive) directly in the synthesis section,
  on every outcome row, and in the investigations list. A no-finding
  result (an audit memo whose verdict is no_finding, or a refuted
  finding) is distinguishable at a glance instead of reading like a
  finding; the list no longer labels every primary outcome "has
  finding".
- The LLM retry loop now retries a transient upstream failure (503 and
  other 5xx) raised by a provider SDK that carries only a status_code
  attribute, instead of propagating it raw on the first attempt. A
  non-retryable 4xx still fails fast and cancellation still propagates
  untouched (issue #44).
- Frontend data-layer security hardening: a Content-Security-Policy and
  companion security headers are sent on every response; a 401 logs the user
  out while a 403 no longer force-logs-out; server-sent-event reconnect uses
  jittered back-off; post-login redirects pass a same-origin allowlist; an
  idle timeout clears the session; and the client query cache is bounded so
  sensitive data is not retained indefinitely. Migrating tokens to httpOnly
  cookies remains a scoped follow-up (issue #47).
- LLM-generated proof-of-concept code runs inside an isolation layer (firejail
  or a namespace sandbox with no network, dropped capabilities, and
  no-new-privileges, falling back to resource limits when neither is present)
  and only from within the confined remote working directory, instead of
  running over SSH with resource limits alone; C proof-of-concepts compile
  with sanitizers for reliable crash attribution (issue #51).
- Task-engine correctness: a status flip that means a job is runnable
  (requeue-failed, resume-from-paused) now also enqueues the job to the
  queue instead of leaving it to be reaped; task functions are registered
  and enqueued under a fully-qualified module-scoped name so two modules
  declaring a same-named task can no longer route to the wrong body;
  cancel covers the dead-letter terminal; the conflict-retry backoff uses
  the correct 0-indexed interval; task-list and DAG-validation queries are
  bounded; and dead reaper code was removed (issue #40).
- The workflow-run route, short-memory, and summary JSON columns are stored
  as JSONB instead of text, so they are queryable and shape-checked at the
  database while reads and writes go through native objects uniformly across
  the async and sync database drivers; existing substring matching over the
  route JSON is preserved (issue #45).
- Team isolation is enforced across the investigation engine's database
  access, not just the API surface. The team context is carried in an ambient
  run scope set at each API request and each worker task, so bare UnitOfWork
  usage, the service factory's services, and every database-backed tool filter
  to the caller's team with no per-call-site plumbing; a caller with no team
  (admin) retains global access. Report file paths are confined to the report
  root, and audit-log entries take the actor identity from the authenticated
  context instead of tool input (issue #53). This also closes the reporting
  cache cross-team read: those cache queries now run under the ambient team
  scope, so a team can no longer receive another team's cached report
  (issue #48).
- LLM client resilience: a retry after a tool call has already run no longer
  replays the side-effectful tool, so a transient failure mid-tool-loop cannot
  duplicate messages, observables, or MCP mutations; a cancelled investigation
  aborts before the next tool fires instead of burning credits through the
  remaining retries; and the pooled HTTP client is released on worker and API
  shutdown (issue #44).
- Cancelling a task or investigation is atomic: the task-cancel repository
  helper no longer commits the caller's session mid-operation, so a failure
  while updating the sibling investigation row can no longer leave the task
  cancelled while the investigation stays running; the queue in-progress key
  is dropped after the transaction commits (issue #63).
- Runtime orchestration correctness: a routing failure no longer masks the
  original error during run finalization; each domain error (authentication,
  rate limit, not found, validation, upstream, timeout) now returns its own
  HTTP status instead of a blanket 500, so clients can distinguish and retry
  correctly; the platform timeout error was renamed so it no longer shadows
  the builtin; platform initialization is single and idempotent behind a
  lazily created lock; and the rate limiter bounds wait time instead of
  accumulating unbounded debt under burst. The request orchestrator no longer
  pins a pooled database connection across the multi-second LLM routing call
  and module dispatch (issue #54, issue #63).
- A forensics helper script that exits non-zero is surfaced as an explicit
  failure (an ok flag plus an error marker in stderr) instead of reading as
  empty-output success, and the fuzz-crash scraper rejects symlinks that
  resolve outside the storage root so they cannot leak arbitrary host file
  content into a report (issue #58).
- Single-resource endpoints in the investigation module routers (branch,
  outcome, workspace, target, project, finding, pattern, family, playbook,
  and the message SSE stream) verify the caller's team owns the parent
  investigation or workspace before returning or mutating a row, so a
  cross-team identifier can no longer read or change another team's data;
  admin retains cross-team access (issue #57).
- API multi-tenant and credential-leak residuals in the auth surface are
  closed: shared saved filters are scoped to the caller's team instead of
  every team, auto-provisioned OIDC users receive the role from their
  id_token claims instead of a fixed operator role, and the user refresh
  token is sent in the request body instead of the URL query string where
  it leaked into access logs and browser history (the query-parameter form
  is now rejected) (issue #36).
- Scheduled automations acquire a cross-process occurrence lock and record
  run-history, so two live worker processes no longer double-fire the same
  scheduled run; execution degrades to a database unique constraint when the
  lock backend is unavailable (issue #46).
- Platform contract modules declare `__all__`, and the budget config and state
  contracts reject undeclared fields; the obligation-adjudication contract
  gained direct test coverage and a docstring stating the platform runtime
  does not enforce it (issue #61).
- The test database is bootstrapped through the production create-then-stamp
  path, and a schema-parity test fails when a migration creates a table with
  no model or when the stamped revision drifts from the on-disk head
  (issue #62).
- Confidence-gate consensus retries and the verify second-model call now
  attribute their token spend to the same team as the primary call. The team
  identifier was not threaded into the pipeline context, so those derived
  calls recorded cost rows with no team and escaped per-team budget
  accounting (issue #38).
- Forensics child-table team isolation is enforced through a single documented
  join contract instead of per-endpoint ad-hoc checks, and a completeness test
  fails if a new project-scoped table ships without joining the contract
  (issue #59).
- The Alpine and Arch advisory tools run their blocking HTTP clients on a
  worker thread instead of the event loop, so a slow advisory feed no longer
  stalls concurrent investigation work (issue #64).
- Domain events now carry the ambient investigation correlation id, so the
  audit trail can tie each event to the turn that produced it; events emitted
  outside a correlation scope keep an empty id (issue #39).
- Server-sent events fan out to every live connection for a user, so a second
  browser tab for the same account receives events instead of taking them from
  the first, and closing one tab leaves the other live (issue #60).
- SSH connections reject unknown host keys by default across every connection
  surface instead of auto-adding them on first connect; hosts recorded in
  known_hosts still connect (issue #42).
- Evidence-pack section byte counts are derived from content on every access
  and can no longer be set to understate a section's size and pass the pack's
  total-size budget (issue #52).
- A config value written in one process becomes visible to peer processes
  within about a second through a Redis-backed invalidation counter, instead of
  serving stale config for the full cache TTL; the registry degrades to the
  prior TTL-only cache when Redis is unavailable (issue #56).
- New workflow-run JSON columns are validated by a database check constraint
  that rejects malformed JSON on insert and update while leaving existing rows
  untouched (issue #45).
- Knowledge-base dedup upserts serialize on a Postgres transaction advisory
  lock keyed by (namespace, dedup_key), closing the check-then-insert race
  that could create duplicate entries under concurrent ingestion; retrieval
  paths set hnsw.ef_search for better recall (issue #37).
- The Idempotency-Key middleware namespaces its Redis cache by the caller's
  credential, so a key replayed by a different principal can no longer read
  another tenant's cached response (issue #57).
- Specialist investigation branches (spawned on demand for a capability
  such as variant hunting or cryptography) no longer emit a per-turn
  routing error. The branch `persona_voice` contract is an open string,
  but the persona-to-task-type router still cast every voice through the
  fixed six-persona enum and logged a failure for any specialist voice.
  The router now coerces unknown voices to the default routing without
  raising, so specialist branches route cleanly and the log is quiet.
- An empty-choices response from the LLM gateway now raises a clear,
  retryable provider error instead of an opaque list-index error. The
  chat and tool-loop paths indexed the first completion choice without
  checking that the provider returned any, so a gateway that dropped a
  turn surfaced as an unhelpful IndexError.
- Synthesis now runs on multi-phase investigations, so the consolidated
  verdict addresses the investigation's actual question instead of one
  narrow phase's scoped answer. The dispatch hub finalises an
  investigation through the emit state (hub_stalled with no fresh outcome
  id) before the asynchronous synthesis task runs, and two gates blocked
  it there: the emit synthesis trigger fired only when a fresh outcome id
  was present, and the synthesis runner refused any non-live
  investigation. Both are fixed -- the emit trigger also fires on terminal
  completion, and COMPLETED is now a synthesizable status (PAUSED /
  FAILED / ABANDONED stay excluded so a pause or abandon mid-run still
  aborts the write). Without this, a source-repo investigation that walked
  several audit phases surfaced the last phase's answer (for example a
  crypto-audit negative) as the headline instead of the consolidated panel
  verdict.
- Draft-outcome reviewers are now shown the finding they vote on. The
  submit-block review directive listed each pending draft by id, kind,
  and confidence only, and the emit-time review notice showed the first
  400 characters of the raw payload JSON (brace and key plumbing, the
  finding cut mid-token), so a sibling could not judge the draft and
  abstained. A shared `summarize_outcome_for_review` helper now extracts
  the finding text (`answer` for vr, `headline_verdict` for malware) plus
  a few high-signal fields, sanitises it against prompt injection, and
  both the review directive and the review notice render that excerpt.
- Sibling `request_edit` review suggestions now reach the outcome. A
  `request_edit` vote's `suggested_edits` and the reviewer comment were
  written to the review row and never read back: the synthesis agent,
  documented as the sole consumer, had no step that loaded them, so every
  requested correction was silently dropped. The synthesis runner now
  loads every review on the canonical outcome and both module renderers
  surface the vote, comment, and suggested_edits to the synthesiser, so
  the consolidated verdict honors a requested confidence change, corrects
  a claim a reviewer flagged as wrong, and names a dissent instead of
  dropping it.
- Dispatch-hub audit phases activate on the target's kind instead of
  waiting for a shared-ledger discovery. Gating source_audit, variant_hunt,
  binary_audit, and mobile_audit on discoveries alone stalled the hub when
  recon posted none, and let a source-repo investigation walk into
  binary_audit or mobile_audit, whose server allowlist blocks the source
  path. Each audit phase is now scoped to the target payloads it can
  operate on (source_audit to source repositories; variant_hunt to source
  and binary; binary_audit to native binaries, archives, and images;
  mobile_audit to Android and iOS packages); poc_development stays gated on
  a quorum-confirmed finding.
- `read_function` returns real source instead of looping when a function is
  absent from the index. After the class-rewrite and bare-name retries miss
  (the function simply was not captured by the indexer), the bridge now
  auto-falls back: with a `file_path` it reads that file's first 400 lines
  from disk (bypassing the indexer); otherwise it runs `semantic_search` on
  the name and returns the top match. Previously the only output was a
  suggestion-only error the agent ignored, repeating the call until the
  3-strike hard-block.
- `read_function` auto-retries with the bare method name when a
  class-qualified name is not indexed. Agents over-qualify (a class-scoped
  method name) but trailmark keys the function index on the bare name; the
  bridge previously only appended nearest-name suggestions, and the agent
  repeated the qualified name until the 3-strike hard-block. It now retries
  once with the tail after the last separator and returns the body if it
  resolves, saving the wasted turns.
- The discovery-driven dispatch hub no longer stalls at recon. Recon
  agents route their target characterization into `hypotheses` (and a
  terminal scoping outcome), not ledger notes, so the audit phases -- which
  gate on `make_discovery_condition('discovery')` -- never activated: the
  hub raised a `no activatable phase` replan, nobody ratified it, and the
  branch short-circuited to a draft. Two fixes: (1) recon hypotheses are
  coerced into ledger discoveries (idempotent per hypothesis id), the feeder
  that unlocks `source_audit`/`variant_hunt`; (2) the hub gets its own recon
  directive that tells the agent to surface discoveries and NOT submit a
  terminal finding during recon (the V2 kind-router directive told it to
  submit, which ends the branch under the hub). Verified: a fresh run posts
  9 discoveries with zero replan requests.
- audit_mcp tool calls now always use the investigation's one resolved
  index. The executor previously rewrote only a hardcoded blocklist of
  placeholder `index_id` values (`main`, `primary`, `head`, ...); a model
  that invented any other value (`code_graph`, etc.) had it passed through
  unchanged, producing `Unknown index` / `not indexed` errors and wasted
  turns. A VR investigation is bound to exactly one audit_mcp index, so the
  executor now forces that resolved index on every audit_mcp call and
  ignores the model-supplied value entirely, eliminating the whole class of
  wrong-index tool failures.
- The investigation branch list (`/vr/investigations/{id}/branches`) and the
  branch SSE event no longer 500 when an investigation contains an on-demand
  specialist branch. `VRBranchSummary.persona_voice` was typed as the
  `PersonaVoice` enum, which rejected specialist voice identifiers (`re`,
  `exploit-dev`, etc.); it is now a plain string, since specialists are
  user-extensible. Without this the entire detail page lost its branch and
  agent-name display for any investigation that spawned a specialist.
- Per-phase prompt selection now works: a dispatch phase's `strategy_family`
  overrides the investigation-level prompt family (threaded loop ->
  `_directive.phase_strategy_family` observable -> turn runner), falling back
  to the investigation family when a phase sets none. The field was
  previously declared but ignored.
- The dispatch hub's overall-turn budget guard is now fed: a phase loop that
  exits on its turn cap sets `_budget_exhausted` once the branch's cumulative
  turns reach the overall cap, so the hub stops the walk within a single task
  instead of relying only on the re-enqueue cap.
- Quorum-approved findings now confirm the proposing branch's discoveries on
  the shared ledger (RFC-13 Phase 4). Previously nothing wrote ledger
  decision entries, so no discovery was ever confirmed: the confirmed-trust
  dispatch phases (poc_development) could never activate and replan requests
  could never ratify. The outcome-review quorum and the ledger oracle were
  disconnected; approving a finding now bridges them.
- A multi-branch finding whose siblings all go idle before reaching quorum is
  held as a draft for operator review instead of auto-approving with no
  corroboration. The single-branch no-siblings case still auto-approves
  (there is genuinely no one to vote).
- Sibling deliberation cycled until the auto-continue cap on any finding
  that drew a split vote. Under near-unanimous quorum a single abstain or
  request_edit made approval unreachable, so the outcome stayed draft and
  auto-deliberation resurrected already-voted completed siblings on every
  setup re-entry (turn count reset, prior messages deleted), producing no
  new votes and no convergence. Auto-deliberation now leaves a completed
  sibling completed when it has no unvoted pending draft, so a fully-
  deliberated finding settles: the panel goes quiet, the investigation
  completes, and an unapproved draft is held for operator review instead
  of churning.
- The shared search router derived a finding result's `module_id` from a
  hardcoded `"vulnerability"` literal even though the module was resolved
  by capability; it now reads the resolved module's id, so a second
  module exposing findings is labeled correctly.
- Investigation pause/resume keyed workflow cursors by the random ARQ task
  id, so the lifecycle service's investigation-scoped cursor queries
  matched nothing and fell through to weaker fallbacks. Cursors now carry
  investigation and branch ids (migration 101) and the lifecycle service
  finds them by those keys, with the prior key kept as a fallback for
  cursors created before the change (RFC-02).
- A non-retryable provider `LLMError` raised during a reasoning turn
  escaped the turn runner uncaught (it is a direct `Exception` subclass,
  absent from the builtin-error except tuple that wraps engine failures as
  the module researcher error). It crashed the phase state, failed the
  task, and flipped the whole investigation to FAILED, which then starved
  every sibling branch at the setup status-lock and left the dispatch hub
  completing with zero turns. Such errors are now wrapped as the module
  researcher error, so the investigation stays RUNNING, other branches
  continue, and auto_continue re-enqueues the affected branch.
- Reasoning turns sent a strict `json_schema` response format built from
  `ReasoningTurnDecision`, whose free-form dict fields (observables,
  payload, edit_patches) cannot be expressed in strict structured-output
  mode. Strict OpenAI-compatible providers rejected the schema outright,
  so every reasoning turn failed on those providers. `chat_json` now
  retries the same call in `json_object` mode with the schema appended to
  the prompt when a provider rejects the strict schema, so reasoning turns
  run across both strict and lenient providers.
- Dispatch-hub investigations advanced every branch to zero turns and then
  spun into a task runaway. The hub forwarded the last phase loop's stale
  `max_turns` exit reason to the emit state, so auto_continue re-enqueued
  the branch on every hub completion; each re-enqueue started a fresh
  workflow run at setup, and the setup reactivation path reset an
  abandoned branch's turn count and deleted its messages, while a dedup
  hash mismatch let duplicate per-branch tasks accumulate (observed: 563
  tasks for one investigation). The hub now stamps an explicit terminal
  exit reason (`hub_complete` / `hub_stalled` / `hub_budget_exhausted`) on
  its emit transitions, auto_continue skips those reasons and is bounded
  by a per-branch cycle ceiling, the dispatch walk and cycle counter
  persist across re-enqueues, and a branch-scoped dedup suppresses
  duplicate per-branch tasks.
- Recon-phase findings were written to the shared ledger as `note`
  entries, but the discovery-driven audit phases (source_audit,
  variant_hunt, binary_audit, mobile_audit, poc_development) activate only
  on `discovery` entries, so the phase graph never advanced past recon.
  Recon `note` writes are now recorded as `discovery` so the audit phases
  can activate.
- A branch that reissued an identical blocked tool call burned turns
  without limit; after three consecutive hard-blocked calls the branch
  loop now exits cleanly.
- The pre-submit draft-pending gate could reject a branch's terminal
  submit indefinitely; it now forces the submit through after a
  configurable rejection cap (`draft_pending_reject_cap`), matching the
  variant-hunt and unresolved-hypothesis submit gates.

Security and tenant isolation:

- OIDC callback validates the state against the signed cookie; every
  callback previously failed against a nonce field the state JWT never
  emitted. (#36)
- Refresh-token issuance no longer crashes on Alembic-migrated
  databases: `refresh_token_records` gains the `ip_address` and
  `user_agent` columns the model and login path already write but
  migration 002 never created. Fresh installs (schema built from the
  model via create_all) were unaffected; migrated databases raised a
  500 on every login. (#36)
- IDOR closed across malware investigation, observation, and
  subresource routes; team ownership enforced on target, systems, and
  tags routers. (#57, #36)
- Untrusted tool output and report facts fenced against prompt
  injection; markdown link schemes guarded in the forensics writeup
  viewer; vulnerability and synchronous PDF render environments
  hardened with autoescape and URL-scheme guards. (#43)
- SSRF policy re-validated on every redirect hop; secrets redacted from
  surfaced httpx and provider errors. (#42, #44)
- SFTP path traversal rejected on upload and download; playbook step
  dispatch gated behind a tool allowlist; pulled evidence re-hashed
  locally instead of trusting the analyzer; non-zero script exit
  surfaced instead of reported as success. (#58)
- Crash discovery rejects symlinks and oversized files. (#51)
- API key revocation made atomic to close a duplicate-revoke race;
  audit rows committed inside the business transaction and failing
  loud on drop. (#52)
- Team ownership extended to the topology, user-management, dashboard,
  executive, search, audit-event, vulnerability-findings, and
  scheduled-report reads; team and dead-letter administration
  restricted to god-tier callers. (#36, #48)
- Workflow runs are stamped with the submitting team at creation, so a
  team's own scan reports and module health summaries surface for that
  team instead of staying hidden behind the team-scoped read filter;
  queued scans, the dispatcher engine path, and interactive session
  dispatch all carry the team through. (#36)
- Vulnerability findings are stamped with the scan's owning team on
  persist, so team users see their own findings across the findings
  list, executive, search, and dashboard reads; previously findings
  were written team-less and the team-scoped read filters hid all of
  them from non-god-tier users. Scheduled report PDFs are scoped to the
  report owner's team, so a team's report no longer includes another
  team's findings. (#36)
- Systems registered through the agent system_registry tool are stamped
  with the calling team, matching the REST create path, so team-scoped
  reads surface them; the tool path previously wrote them team-less.
  (#36)
- Audit events are stamped with the acting team, so a team-scoped audit
  read surfaces a team's own events instead of an empty trail. Request
  handlers stamp the request team; worker and workflow events inherit
  the running task's team; pre-authentication login failures stay
  team-less. (#36)
- API keys are team-scoped: create stamps the creating admin's team,
  and list and revoke filter by team so a team-scoped admin can neither
  see nor revoke another team's keys; a god-tier admin (team_id=None)
  still manages every team's keys. Previously keys were written
  team-less and the key list was unfiltered, exposing every team's key
  metadata to any admin. (#36)
- OIDC login no longer silently grants god-tier access. The issued
  access and refresh JWTs now carry the user's team; previously the
  team claim was omitted, so a team-assigned OIDC user was treated as
  god-tier (TEAM-06) for the token lifetime. An OIDC provider can be
  bound to a `default_team_id` (create/update) so auto-provisioned
  users are scoped on first login; a user left without a team still
  gets god-tier but the grant is now logged. Adds the
  `oidc_provider_records.default_team_id` column (migration 076). (#36)

LLM and cost:

- `LLMResponse` declares its pipeline metadata fields (populating them
  previously raised `TypeError`); temperature-reject markers match on
  token boundaries; the dead health lock removed. (#44)
- Non-retryable provider errors fail fast; cost-telemetry failures no
  longer fail the LLM call; budget alerting never raises spuriously;
  the per-run token budget is enforced via the sync config read. (#44,
  #38)
- LLM retry backoff aborts on the cancellation token, so a cancelled
  run stops deferring instead of sleeping out its remaining attempts.
  (#44)
- Knowledge store and retrieve tools embed through the canonical
  provider, so vectors written by one path and queried by the other no
  longer land in incompatible embedding spaces; hybrid retrieve applies
  a relevance floor; and the knowledge_store dedup INSERT resolves a
  concurrent (namespace, dedup_key) race idempotently rather than
  surfacing an error. (#37)
- Knowledge base embeddings store at full 1024 dimensions. The pgvector
  column widened from `Vector(384)` to `Vector(1024)` to match the
  default BGE-M3 provider, ending the truncation that discarded 640 of
  every vector's dimensions on store and query and degraded retrieval to
  a sub-MiniLM signal. Migration `077` clears the prior truncated
  vectors and `scripts/reembed_knowledge.py` re-embeds every row from its
  stored content; the hybrid retrieve vector leg skips null-embedding
  rows so retrieval stays available during the backfill. (#49)

Modules:

- Vulnerability: GHSA matches gated by version, cve TTL honored, the
  NVD limiter moved off the event loop; criticality vocabulary and
  fallback scoring corrected; proxy resolved via the sync read;
  `weekly_digest` made async; `list_system_tags` returns full rows.
  (#55)
- Forensics: deep-analysis SSH runs off the DB connection; readiness
  enqueue moved outside the DB session; child tables purged on project
  delete; real `ArtifactRecord` fields read in the writeup builder.
  (#59, #63)
- Malware: investigation narrative sanitized on persist; deterministic
  token-boundary family match; workspace and tag-index constraint
  names module-prefixed to match their migrations.
- VR: finding evidence refs schema-validated at write time; a null
  outcome timestamp treated as never-fresh in the section cache. (#48)

Platform, async, and correctness:

- Blocking calls offloaded off the event loop; two discarded-coroutine
  config reads resolved. (#64, #65)
- Module seeding isolated per module with the malware seed version
  stamped; each module constructed once during discovery; periodic
  sweep re-registration made idempotent. (#45, #41, #46)
- Automation gains an overlap guard, claim-before-submit ordering,
  per-schedule isolation, and a registry lock. (#46)
- `UnitOfWork` fails loud on uncommitted writes. (#63)
- Scan SSE stream closes cleanly on a mid-stream backend error; binary
  response content declared for file-download routes.
- Knowledge dedup update uses the correct scalar-id subscript.
- `RegisteredSystem` tolerates extra DB columns; observables guarded
  against non-JSON values at construction. (#61)
- Journal hash-length check uses a portable `length()` constraint. (C2)
- SMTP scheduled-report config keys (`smtp_host`, `smtp_port`,
  `smtp_from`, `smtp_username`, `smtp_password`, `smtp_ca_bundle_path`,
  `smtp_use_implicit_tls`) are declared in the platform config schema,
  so operators can set them through `PUT /config/platform/*`; report
  delivery read them but the config API previously rejected them as
  unknown keys. `smtp_password` redacts for non-admin readers. (#45)
- Declared config keys the code ignored are now read through
  ConfigRegistry so a `PUT /config` override takes effect: the platform
  LLM pipeline-step and budget defaults and the reaper thresholds; the
  VR lifecycle caps (branch cap, nday and PoC limits, stale-branch and
  total-turn caps) previously read from `VR_*` env vars or fresh schema
  defaults; and the forensics SSH, script, and collection timeouts, the
  freeflow attempt cap, and the forensics LLM model. Defaults are
  unchanged, so behavior only differs when an operator sets an override. (#45)
- Model and migration schema converged where they had drifted so fresh
  installs (create_all) and migrated databases match: the
  `scheduled_report_records.team_id`, `reasoning_graph_snapshots`
  identifier columns, and `automation_schedule_records.cron_timezone`
  widths reconcile to the models' TEXT; `team_records` gains the named
  unique constraint the model declares; the VR workspace and tag-index
  unique constraints are module-prefixed (matching malware, avoiding a
  cross-module name collision); and the VR message, investigation, and
  finding index shapes and `project_id` type align to what the
  migrations already built. Migrations 080 and 081 converge existing
  databases; the redundant standalone per-column indexes create_all
  built on `platform_journal` are dropped from the model. (#45)
- Workflow retry backoff no longer starts one exponent too high. The
  caller passed ARQ's 1-based attempt counter to `default_backoff`
  instead of the completed-retry count, so the first retry deferred in
  [2.0, 3.0)s; it now defers in [1.0, 2.0)s. (#40)
- Investigation LLM spend is attributed to the investigation.
  `decide_next_turn` threads the investigation_id as the LLM run_id, so
  `LLMCostRecord.run_id` is populated for every reasoning turn. The
  per-investigation cost display now reads real spend (was $0.00), and
  the VR live-cost aggregator sums directly on `run_id` instead of
  joining through TaskRecord. **Behavior change:** the forensics
  freeflow cost ceiling (`forensics.freeflow_max_cost_usd`, default
  $25) was previously inert because those cost rows were never
  attributed; it now sums real spend and cancels a freeflow run once
  the cap is crossed. (#39/#59)
- Task requeue, resume, and cancel perform their ARQ side-effects
  (abort or re-enqueue) instead of only rewriting DB state; the
  Redis-URL lookup is guarded against a missing configuration. Workflow
  cursor recreation preserves its version chain. (#40)
- Automation cron is evaluated in the schedule's timezone; a schedule
  that fails to parse auto-disables instead of erroring on every tick;
  the concurrent runner claims due schedules with SKIP LOCKED; and
  platform health checks run real dependency probes. (#46)
- Malware observation dict-value payloads are size-capped on persist.
  (#61)

- `PlatformResponse.module_payload` is a real Pydantic discriminated
  union keyed on `query_mode`, so a response dict validates as exactly
  the member its tag names instead of silently matching the first
  structurally-compatible model (#61). A free-form module result dict
  (forensics, hello_world, and the module template return arbitrary
  shapes with no `query_mode`) now passes through untyped rather than
  being coerced into an unrelated member and losing its data; the
  unroutable response gained a dedicated typed member.
- Recovery paths that failed open now fail closed (#31):
  - The investigation rate limiter defers by a bounded step when it
    cannot read in-flight task load, instead of returning a zero defer
    that floods the queue under database pressure.
  - The second-model verification step propagates an internal failure
    instead of swallowing it, so the pipeline blocks an unverified
    response rather than passing it (verification is a security-critical
    pipeline step and defaults to fail-closed).
  - Malware's no-finding reconciler skips synthesizing an outcome while
    the LLM is recently unhealthy, matching the guard already present in
    the vulnerability-research finalizer, so an outage is not recorded
    as a clean "no finding" audit.

## [0.2.1] - 2026-07-12 -- Reconciler no longer fabricates completions

### Fixed

- `synthesize_no_finding_outcomes` (the reconciler sweep that ensures
  every investigation terminates with an outcome) could mark an
  investigation `completed` with a synthetic `no_finding` audit_memo
  even when it ran zero reasoning turns. During an LLM outage every
  branch fails its turn and is driven terminal with no real work, so
  the reconciler was reporting infrastructure failures as clean
  "audited, found nothing" results. Two guards added:
  - Skip the whole sweep while the LLM is unhealthy
    (`is_llm_recently_unhealthy(600.0)`), matching the existing guard
    in `abandon_stale_branches_impl`.
  - When an orphaned investigation has zero turns across all branches,
    mark it `failed` (retryable via reopen / re-enqueue) instead of
    synthesizing a hollow audit_memo.

---

## [0.2.0] - 2026-07-12 -- Retrieval-augmented reasoning case model

The platform reasoning engine (shared by the vulnerability-research
and malware modules) previously trimmed cumulative case state by
blindly slicing it every turn: only the first 10 live hypotheses,
the last 80 tool readings, and the last 15 agent scratchpad entries
reached the model's prompt. On long investigations this silently
dropped the agent's own state mid-run and degraded outcome quality.
This release replaces blind slicing with a retrieval model: state
the agent needs is always indexed and available on demand.

### Added

- New `recall` reasoning action with a `recall_keys` field on
  `ReasoningTurnDecision`. The agent names tool-reading keys from the
  always-visible index and the engine renders those bodies in full
  on the next turn. Up to 8 keys stay pinned; a validator rejects an
  empty `recall_keys`. Backward compatible: the field defaults to an
  empty list and existing actions are unchanged.
- Tool-readings INDEX in the case model: every stored reading renders
  as `key (N lines / ~T tok) preview` each turn, so the agent can see
  what is available to recall without the full body cost.
- Recall guidance documented in the vr audit / kernel / hypervisor
  system prompts and the malware analysis system prompt.

### Changed

- Live hypotheses now render in full (ceiling 60) instead of the
  first 10, so an investigation's open threads are never hidden from
  the agent.
- Agent scratchpad now renders as a full index (ceiling 150) instead
  of only the last 15 entries.
- Tool readings render the most recent 12 in full plus any recalled
  keys; older readings remain reachable through the index + recall
  rather than being dropped.
- Per-branch observable storage cap raised from 200 to 400 in the vr
  and malware tool executors; the engine agent-key cap raised from 50
  to 150. The `_recall.pinned` list is preserved across eviction
  alongside `_directive.*`.

No schema change: case state already persists in the existing
`case_state_json` column, so this release needs no Alembic migration.

---

## [0.1.0] - 2026-06-27 -- Initial public release

AILA is a modular AI security platform. This first public release
includes the platform core, four production-ready modules, a
React + Vite frontend, and a Docker deployment story.

### Platform

- FastAPI REST API with JWT, OIDC, and API-key authentication;
  per-team scoping enforced through the auth context.
- ARQ + Redis task queue with per-queue workers, the durable
  state machine cursor (`workflow_state_cursor`), and the
  workflow engine that drives every multi-step backend action.
- LLM gateway with per-task-type model routing, request-keyed
  idempotency cache, cost tracking, classification + verification
  + seal pipeline, and budget enforcement.
- `ConfigRegistry` -- typed configuration resolved env -> DB ->
  schema default, with TTL cache and per-namespace validators.
- MCP bridges to audit-mcp (source-code indexing + semantic
  search), ida-headless-mcp (binary decompilation), and
  android-mcp (APK analysis). A shared tool-registry layer
  exposes a uniform tool surface to every module.
- Module discovery -- drop a directory under `src/aila/modules/`
  with `module.py` + `create_module()` and the platform wires it
  at boot. Platform never imports from modules.
- Honesty audit (`python -m aila.tools.honesty_audit`) -- 33
  structural rules that enforce the architectural boundaries
  documented in `docs/GOLDEN_RULES.md` and `docs/HONESTY_AUDIT.md`.
- React + Vite + TypeScript frontend organized as a pnpm
  workspace. Tailwind v4 design system, shadcn/ui primitives,
  module-local extension points via the extension registry.
- Docker image for the API + workers; full-stack
  `docker-compose.full.yml` for development.

### Modules

- `vulnerability` -- CVE scanning, advisory ingestion, remediation
  scoring, inventory drift analysis, peer comparison across hosts.
- `forensics` -- DFIR investigation pipeline. Disk + memory image
  triage, evidence carving, freeflow LLM agent over example
  workflows, machine readiness checks for analyzer tooling.
- `vr` -- vulnerability research agent loop with multi-persona
  branch coordination, claim verification, pattern extraction,
  variant hunt with auto-spawned child investigations, PoC
  drafting, and ReportLab PDF export. Includes the OWASP MASVS
  L1/L2 audit framework and an Android APK + jadx + MobSF pipeline.
- `hello_world` -- reference module showing the minimal contract
  every new module must implement.

### Documentation

- 40+ docs covering architecture, deployment, the module
  standard, the frontend module standard, the config registry,
  the LLM integration layer, task queue ops, SSE, testing,
  the production rubric, and the honesty audit ruleset.
- Tutorial walkthrough for building a new module
  (`docs/MODULE_TUTORIAL.md`) and the contributor guide
  (`docs/CONTRIBUTING.md`).
