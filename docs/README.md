# AILA documentation

This index covers the current `dev` implementation. Runtime prompts, skills, seeded knowledge, and wordlist data are functional inputs and are documented by their owning guides rather than duplicated here.

## Start here

- [Project overview](../README.md): capabilities, architecture summary, installation, and verification.
- [Quickstart](QUICKSTART.md): a local backend, console, infrastructure, and workers.
- [Deployment](DEPLOYMENT.md): production topology, Compose overlays, startup, backup, and recovery.
- [Contributing](../CONTRIBUTING.md): branch flow, change requirements, and review gates.
- [Technical product design](TECHNICAL_PRODUCT_DESIGN.md): users, product surfaces, requirements, acceptance, and limits.

## Architecture and design

- [High-level design](HLD.md): system context, component boundaries, quality attributes, and deployment view.
- [Low-level design](LLD.md): internal contracts, state, identity, recovery, and extension points.
- [Data flow](DATA_FLOW.md): context and flow diagrams for chat, reasoning, integrations, evidence, and artifacts.
- [Network and functional topology](TOPOLOGY.md): listeners, processes, queues, trust zones, and egress.
- [Communication matrix](COMMATRIX.md): protocols, payloads, identity, reliability, and recovery by communication path.
- [Architecture guide](ARCHITECTURE.md): package responsibilities and cross-cutting design constraints.
- [Platform internals](PLATFORM_INTERNALS.md): request construction, dispatch, runtime, and service boundaries.

## Configuration and operations

- [Environment variables](ENV_VARS.md): infrastructure settings and representative module overrides.
- [Configuration registry](CONFIG_REGISTRY.md): schema registration, resolution, caching, and administration.
- [Database migrations](DATABASE_MIGRATIONS.md): fresh bootstrap, upgrades, authoring, and rollback constraints.
- [Database schema](DB_SCHEMA.md): persistence domains and model ownership.
- [Task queue operations](TASK_QUEUE_OPS.md): worker tracks, lifecycle, heartbeats, retries, and recovery.
- [Workflow guide](WORKFLOW_GUIDE.md): definitions, handlers, JSON-safe inputs, and transitions.
- [Durable state-machine design](DURABLE_STATEMACHINE_DESIGN.md): cursors, idempotency, concurrency, and terminal states.
- [SSE guide](SSE_GUIDE.md): event streams, authentication, clients, and disconnect behavior.
- [Chat operations](CHAT_OPERATIONS.md): governed discovery, confirmation, secure inputs, and delivery.

## Security and data

- [Security model](SECURITY_MODEL.md): identity, authorization, teams, cookies, secrets, and sandbox boundaries.
- [Data protection](DATA_PROTECTION.md): classification, redaction, retention, and external data controls.
- [ICUHUB self-service onboarding](ICUHUB_SELF_SERVICE_ONBOARDING.md): account linking, direct credentials, consent, and connection management.
- [API errors](API_ERRORS.md): response envelopes, error codes, correlation, and redaction.
- [OpenAPI conventions](OPENAPI_NOTES.md): schema and router documentation practices.
- [Honesty audit](HONESTY_AUDIT.md): structural-dishonesty rules and operator workflow.

## Engineering

- [Golden rules](GOLDEN_RULES.md): ownership and correctness invariants.
- [Pitfall guide](PITFALL_GUIDE.md): verified implementation and operations failure modes.
- [Test guide](TEST_GUIDE.md): backend and frontend test stacks, fixtures, and focused commands.
- [Production rubric](PRODUCTION_RUBRIC.md): release evidence and readiness gates.
- [LLM integration](LLM_INTEGRATION.md): clients, structured output, budgets, cost, pipelines, evaluation, and lifecycle.
- [MCP integrations](MCP_ARSENAL.md): built-in servers, native sessions, middleware, adapters, and external instances.
- [Frontend module standard](FRONTEND_MODULE_STANDARD.md): shell registration, typed APIs, pages, styling, and tests.
- [AI-first frontend design](AI_FIRST_FRONTEND_DESIGN.md): workstreams, chat, windows, and interaction model.
- [Agent Endpoint Test UI](AGENT_ENDPOINT_TEST_UI.md): endpoint checks, discovery, authorization, execution, and results.

## Module authoring

- [Module standard](MODULE_STANDARD.md): normative package, ownership, and registration contracts.
- [Package and protocol](module-standard/01-package-and-protocol.md)
- [Capabilities, tools, and contracts](module-standard/02-capabilities-tools-and-contracts.md)
- [Workflows, tasks, and reasoning](module-standard/03-workflows-tasks-and-reasoning.md)
- [HTTP, configuration, and persistence](module-standard/04-http-configuration-and-persistence.md)
- [Shell, security, and verification](module-standard/05-shell-security-and-verification.md)
- [Module tutorial](MODULE_TUTORIAL.md): build and verify a module from the scaffold.
- [Template README](../src/aila/modules/_template/README.md): disconnected scaffold contents and activation steps.
- [Hello World README](../src/aila/modules/hello_world/README.md): minimal synchronous reference module.

## Module guides

- [Vulnerability research](vr/README.md): investigations, reasoning, MCP tools, findings, PoC, evaluation, and reports.
- [VR installation](VR_INSTALLATION_GUIDE.md): source and binary-analysis dependencies.
- [VR toolchain](VR_MODULE_TOOLCHAIN.md): server configuration and agent-visible operations.
- [VR frontend](vr/08_FRONTEND_UX.md): workstreams, investigation pages, and operator controls.
- [Binary reverse engineering MCP](vr/02_BINARY_RE_MCP.md): `rea` and `reverser_belt` process and target binding.
- [MASVS operations](MASVS_AUDIT.md): mobile assessment controls and evidence.
- [VR evaluation suites](../src/aila/modules/vr/eval_suites/README.md): benchmark manifests, provisioning, and scoring.
- [Malware](../src/aila/modules/malware/README.md): static sample analysis, outcomes, playbooks, and exclusions.
- [Forensics](forensics/README.md): evidence intake, analysis lanes, examiner panel, artifacts, and write-ups.
- [Pentest](pentest/README.md): native assessments, LiteLLM sources, live campaigns, evidence, and acceptance.
- [Pentest acceptance](pentest/MANUAL_ACCEPTANCE.md): controlled live verification.
- [OAST sessions](pentest/OAST_SESSIONS.md): durable callback admission and evidence.
- [SIEM attribution](pentest/SIEM_ATTRIBUTION.md): scoped event markers and integration limits.
- [Toolchain provenance](pentest/TOOLCHAIN_PROVENANCE.md): images, tools, pins, and license evidence.
- [Wordlist packs](pentest/WORDLIST_PACKS.md): pack parsing, rendering, provenance, and admission.
- [ARTEX reuse](pentest/ARTEX_REUSE.md): applicable attribution and reuse decisions.

## Package guides and release history

- [LLM package](../src/aila/platform/llm/README.md): maintainer-oriented package contracts.
- [Fuzz reporter](../tools/aila_fuzz_reporter/README.md): sidecar setup, authentication, retries, and deduplication.
- [Disposable pentest labs](../tools/pentest/labs/README.md): authorized local targets and evidence collection.
- [Pentest third-party notices](../tools/pentest/THIRD_PARTY_NOTICES.md): licensing and artifact notices.
- [Vendored oxlint rule provenance](../tools/oxlint/anti-slop/vendor/eslint-stylistic/UPSTREAM.md): upstream source and local adaptations.
- [Changelog archive](changelog/README.md): complete release history in linked, bounded files.
