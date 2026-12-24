# Database Guide

This index connects AILA's domain-level schema guides and defines the database maintenance workflow. For exact columns, constraints, indexes, and defaults, read the referenced SQLModel class and its Alembic revisions.

## Contents

| Guide | Scope |
|---|---|
| [Schema overview](../DB_SCHEMA.md) | Storage architecture, domain map, and cross-cutting invariants |
| [Platform and identity](platform.md) | Accounts, teams, sessions, secrets, ICUHUB, configuration, fleet and user metadata |
| [Execution and control plane](execution.md) | Tasks, workflows, artifacts, events, LLM accounting, prompts, evaluation, knowledge, and MCP |
| [Module-owned persistence](modules.md) | Vulnerability, VR, malware, forensics, pentest, reference module, and template models |
| [Migration operations](../DATABASE_MIGRATIONS.md) | Alembic commands and migration authoring conventions |

## Prerequisites

- PostgreSQL with the `pgvector` extension available.
- `AILA_DATABASE_URL` configured for the target database.
- Database permissions appropriate to the operation. Application runtime access and migration ownership are separate operator concerns.
- A protected backup before destructive or substantial production migrations.

The development Compose initialization enables `vector` when a fresh PostgreSQL volume is initialized. Existing volumes require an explicit extension check.

## Bootstrap a new database

```bash
python scripts/db_init.py
```

The script imports production platform and module models, creates missing tables from SQLModel metadata, and stamps the current Alembic head when needed. It is not an upgrade mechanism for an existing schema: `create_all` does not add or change columns in existing tables.

The script currently executes `create_all` even when the database is already stamped at head. Do not interpret its revision stamp as proof that arbitrary model edits were migrated.

## Upgrade an existing database

```bash
cd src/aila
alembic upgrade head
```

Useful inspection commands:

```bash
cd src/aila
alembic current
alembic heads
alembic history
```

The current head is deliberately not copied into these guides. Use `alembic heads` in the checkout being deployed.

## Runtime initialization

`init_db()` requires a populated `SchemaRegistry` in production and calls `create_all` only for registered tables. This check-first initialization creates missing tables; it does not reconcile an existing table with changed model definitions. Alembic owns schema evolution.

When adding a production module with persistence:

1. Define its SQLModel records under that module.
2. Register the records through the module's schema-registration path.
3. Import the module model package from both `scripts/db_init.py` and `src/aila/alembic/env.py` so bootstrap and migration metadata see it.
4. Add an Alembic revision for every table, column, constraint, index, or data migration.
5. Prefix constraint names with the module or table domain to avoid PostgreSQL schema-wide name collisions.

## Verification

Use focused checks against an isolated database:

```bash
cd src/aila
alembic check
alembic current
```

Run the migration tests or module persistence tests that cover the change. Never point test bootstrap fixtures at a development or production database: the repository's test fixture can drop and recreate the test schema.

For model consumers, verify:

- team scoping and global-admin behavior;
- owner and execution-user attribution where personal work is involved;
- JSON serialization matches the declared text or JSONB column;
- restart and retry behavior for task and workflow records;
- secret and token values are absent from documentation, logs, and examples.

## Backup and restore

The CLI uses PostgreSQL custom-format dumps:

```bash
python -m aila backup-db [destination]
python -m aila restore-db <source>
```

These commands require the PostgreSQL client binaries in the execution environment. A database dump alone does not preserve the external secret keyring, report files, evidence objects, or other filesystem state. Back up and restrict those components according to their own sensitivity and recovery requirements.
