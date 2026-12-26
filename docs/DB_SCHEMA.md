# Database Schema Reference

This is the domain-level guide to AILA persistence. It intentionally does not reproduce every column, index, default, or generated Python representation. The SQLModel classes and Alembic revisions are authoritative for that detail.

## Contents

- [Database guide index](database/README.md): bootstrap, migration, and maintenance workflow.
- [Platform and identity persistence](database/platform.md): users, teams, sessions, secrets, ICUHUB, configuration, and fleet metadata.
- [Execution and control-plane persistence](database/execution.md): tasks, workflows, artifacts, events, LLM audit, prompts, evaluation, and MCP.
- [Module-owned persistence](database/modules.md): vulnerability, VR, malware, forensics, pentest, hello_world, and the template scaffold.

Related contracts:

- [Database migrations](DATABASE_MIGRATIONS.md)
- [Security model](SECURITY_MODEL.md)
- [Data protection and redaction](DATA_PROTECTION.md)

## Storage model

AILA uses PostgreSQL with SQLModel and SQLAlchemy. Runtime database access is asynchronous through asyncpg; Alembic and synchronous CLI paths use psycopg. SQLite is not a supported production backend.

PostgreSQL also provides the `pgvector` extension for `knowledgeentryrecord`. Knowledge rows combine a 1024-dimensional vector, a generated full-text search vector, model provenance, and content hashes. The extension must exist before knowledge tables or indexes are created.

Redis is operational infrastructure, not the durable replacement for these tables. It carries ARQ queue state, token revocation entries, cache invalidation, SSE and progress streams, locks, and other ephemeral coordination. Task, workflow, session, and domain outcomes remain queryable in PostgreSQL.

## Domain map

| Domain | Primary tables | Guide |
|---|---|---|
| Accounts and credentials | `user_records`, `apikeyrecord`, `refresh_token_records`, `oidc_provider_records` | [Platform](database/platform.md#identity-and-authentication) |
| Teams and memberships | `team_records`, `team_member_records`, plus `team_id` on scoped models | [Platform](database/platform.md#teams-and-resource-scope) |
| Conversation sessions | `session_records`, `session_turn_records`, `session_message_records` | [Platform](database/platform.md#conversation-sessions) |
| Governed chat interactions | `session_operation_records`, `session_question_records` | [Platform](database/platform.md#governed-operations-and-questions) |
| Chat attachments | `session_attachment_records`, `session_attachment_chunk_records` | [Platform](database/platform.md#attachments) |
| Personal ICUHUB links | `icuhub_account_links`, `icuhub_connection_metadata` | [Platform](database/platform.md#icuhub-metadata) |
| Secrets and configuration | `secretrecord`, `configentryrecord`, `providerconfigrecord` | [Platform](database/platform.md#secrets-and-configuration) |
| Background work | `taskrecord`, `automation_schedule_records`, `automation_run_records` | [Execution](database/execution.md#tasks-and-automation) |
| Durable workflows | `workflowrunrecord`, `workflow_state_cursor`, `workflow_state_transitions` | [Execution](database/execution.md#workflow-execution) |
| Reports and artifacts | `reportartifactrecord`, `artifactrecord`, `evidence_artifact` | [Execution](database/execution.md#artifacts-and-evidence) |
| Durable events and journals | `platform_event_streams`, `platform_event_outbox`, `platform_journal`, `platform_journal_deadletter` | [Execution](database/execution.md#events-ledgers-and-journals) |
| LLM accounting and audit | `llm_cost_records`, `llm_idempotency_cache`, `auditsealrecord`, `auditeventrecord` | [Execution](database/execution.md#llm-persistence) |
| Knowledge and reasoning | `knowledgeentryrecord`, `knowledge_entry_edges`, `reasoning_graph_snapshots`, `investigation_ledger` | [Execution](database/execution.md#knowledge-and-reasoning) |
| Prompts and agent lifecycle | `prompt_versions`, `prompt_aliases`, `prompt_alias_changes`, `lifecycle_*`, `eval_*` | [Execution](database/execution.md#prompts-lifecycle-and-evaluation) |
| MCP catalog and audit | `mcp_server_instances`, `mcp_approval_change_log`, `mcp_call_log` | [Execution](database/execution.md#mcp-persistence) |
| Module records | `vulnerability` tables and `vr_*`, `malware_*`, `forensics_*`, `pentest_*` tables | [Modules](database/modules.md) |

## Cross-cutting invariants

### Ownership boundaries

Platform tables live under `src/aila/storage/` or a platform subsystem. Feature-module tables live under `src/aila/modules/<module>/`. Modules do not import each other's persistence models. Shared task, cursor, event, artifact, secret, and lifecycle behavior belongs to platform services.

`TeamScopedMixin` adds an indexed nullable `team_id`. The ORM listener filters SELECT statements for models with that column when a non-global team context is active. It does not turn every table into PostgreSQL row-level security, and it does not replace authorization checks in handlers. The personal ICUHUB tables are the explicit exception: their migrations enable and force owner-based PostgreSQL RLS.

### Identity and execution ownership

A user's home team, the effective resource team for one request, and platform-administrator identity are separate concepts. Session, task, automation, and operation rows retain the ownership and execution references needed to reproduce that distinction. `taskrecord.owner_user_id`, `execution_user_id`, and `icuhub_grant_id` are nullable because historical, API-key, and system work has no personal execution principal.

### Workflow consistency

`workflowrunrecord` describes a run, `workflow_state_cursor` is its current optimistic-versioned position, and `workflow_state_transitions` is the append-only transition history. The cursor's `run_id` is the task execution id, not automatically an investigation or branch id. Nullable investigation and branch join keys support lifecycle queries.

Task status, cursor state, and ARQ/Redis execution state are separate observations. Recovery code must reconcile them rather than treating one as proof of all the others.

### Content versus descriptors

- `reportartifactrecord` stores filesystem paths for report bundles, not report bytes.
- `artifactrecord` can store text or structured bodies inline.
- `evidence_artifact` stores encrypted-chunk descriptors; evidence bytes live in the configured evidence store.
- Session attachment rows store object keys, hashes, parse state, and text chunks; the original attachment bytes are outside these rows.
- ICUHUB rows contain grant references and display metadata, never vendor credential values or ICUHUB bearer tokens.

Do not assume a `*_json` name implies one physical type. Older models use serialized text, while newer workflow, session, event, and domain models also use PostgreSQL JSONB. Read the model and migration before writing SQL or a new consumer.

## Bootstrap and upgrades

For a new development database:

```bash
make db-init
# Equivalent:
python scripts/db_init.py
```

For an existing deployment:

```bash
make migrate
# Equivalent:
cd src/aila && alembic upgrade head
```

Inspect revisions without relying on a documentation snapshot:

```bash
cd src/aila
alembic current
alembic heads
```

`db_init.py` imports the platform and production module models, calls `SQLModel.metadata.create_all`, and stamps head when the current revision differs. It currently runs `create_all` on every invocation. Runtime construction also calls `SchemaRegistry.create_all` for registered tables with `checkfirst` behavior. Neither path alters existing columns or constraints, so neither is a substitute for Alembic upgrades.

See the [database guide index](database/README.md) for the safe operating procedure and authoring checklist.
