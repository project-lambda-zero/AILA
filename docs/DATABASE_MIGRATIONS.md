# Database Bootstrap and Migrations

AILA uses PostgreSQL with pgvector, asyncpg at runtime, psycopg for synchronous/Alembic access, SQLModel models, and one shared Alembic revision chain. Fresh bootstrap and existing-database upgrade are different procedures.

## Layout and configuration

```text
src/aila/
├── alembic.ini
├── alembic/
│   ├── env.py
│   └── versions/
└── ...
scripts/db_init.py
```

Run Alembic from `src/aila/` or pass `-c src/aila/alembic.ini`. `alembic/env.py` loads the repository `.env`, imports platform and module model packages, and converts `AILA_DATABASE_URL` from asyncpg to psycopg. Set one PostgreSQL URL; do not maintain a second migration-only URL.

```bash
cd src/aila
alembic heads       # repository head(s), resolved from this checkout
alembic current     # revision(s) recorded by the configured database
alembic history     # chain metadata
```

This guide deliberately does not name a current head. Operational commands always resolve `head` from the checked-out migration tree.

## Fresh database bootstrap

Ensure the database is empty, pgvector is installed, and the `vector` extension is enabled. The supplied PostgreSQL image installs pgvector and its first-volume initialization script runs `CREATE EXTENSION IF NOT EXISTS vector`.

Then run:

```bash
make db-init
# equivalent:
python scripts/db_init.py
```

### Exact behavior

The bootstrap script:

1. Loads `.env` and requires `AILA_DATABASE_URL`.
2. Reads the current repository head offline through Alembic's `ScriptDirectory`.
3. Attempts to read one revision from `alembic_version`; a missing/unreadable version store is treated as uninitialized by the helper.
4. Imports the platform, event, evidence, vulnerability, VR, malware, forensics, and pentest DB model packages.
5. Always executes `SQLModel.metadata.create_all()`, including when the database is already stamped at head. Existing tables are not altered; missing registered tables can be created.
6. Compares the stored revision with the repository head. When they differ, including when no revision exists, it runs `alembic stamp head` without executing the migration sequence.
7. Leaves an already-matching revision untouched after the `create_all()` pass.

This is not a fast no-op and not an existing-database upgrader. On a populated database behind head, it can create only missing tables and then mark migrations as applied without performing their column changes, constraints, backfills, or other DDL. Do not use it as an upgrade or as a generic repair for schema drift.

The `001` baseline is an empty stamp for historical installations, so running only `alembic upgrade head` is not the supported way to materialize every table in a brand-new database. Use the explicit fresh bootstrap path above.

## Upgrade an existing database

1. Confirm the target URL and take a restorable PostgreSQL backup plus matching keyring/material backups.
2. Review migrations between the database revision and repository head, including data backfills, destructive changes, lock behavior, and required external services.
3. Stop old API/worker writers unless the specific changes have a separately validated rolling-upgrade contract.
4. Apply the chain:

   ```bash
   make migrate
   # equivalent:
   cd src/aila && alembic upgrade head
   ```

5. Compare `alembic current` with `alembic heads`, inspect application logs, and run focused migration/application checks before resuming traffic.

For the full Compose stack, use the one-shot migration command in [DEPLOYMENT.md](DEPLOYMENT.md#existing-installation-upgrade). The normal API image entrypoint does not automatically migrate or bootstrap the database.

`make backend` and the queue-specific Make worker targets invoke `db_init` as a convenience dependency. On an existing populated deployment, perform `make migrate` and start the API/workers directly rather than treating those convenience targets as migration-safe upgrade commands.

## Runtime table creation versus migrations

Production runtime initialization uses `SchemaRegistry.create_all_with_connection()` for tables explicitly registered by discovered modules. This is an idempotent, check-first table existence pass. It does not add or change columns, indexes, constraints, or data in existing tables.

The fresh `scripts/db_init.py` metadata pass is another intentional bootstrap mechanism. Neither behavior removes the migration requirement. Every persistent schema change that must reach an existing installation needs an Alembic migration in `src/aila/alembic/versions/`; do not add runtime raw `CREATE TABLE`, ad hoc DDL, or a new create-all fallback.

## Author a migration

### 1. Update and register the model

Change the platform model or the owning module's `db_models/` package. Keep table ownership and naming module-scoped. Ensure the model is imported by both:

- `src/aila/alembic/env.py`, so migration metadata includes it.
- `scripts/db_init.py`, so fresh metadata bootstrap includes it.

The module must also register its table classes through the normal module/schema registration path used by runtime initialization.

### 2. Resolve the parent and create the file

```bash
cd src/aila
alembic heads
```

Create `src/aila/alembic/versions/<NNN>_<area>_<description>.py` using the repository's next sequence number and set `down_revision` to the actual parent revision. Keep one linear chain unless a branch is deliberately reviewed and merged with an explicit Alembic merge revision.

Write explicit PostgreSQL DDL. Alembic autogeneration is not proof of correctness for SQLModel type changes, indexes, constraints, backfills, or destructive operations; review every operation against the models and current database.

### 3. Implement upgrade and downgrade deliberately

```python
"""Add a nullable priority to task records."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "<NNN>_taskrecord_priority"
down_revision = "<actual-parent-revision>"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "taskrecord",
        sa.Column("priority", sa.Integer(), nullable=True),
    )
    op.create_index(
        "ix_taskrecord_priority",
        "taskrecord",
        ["priority"],
    )


def downgrade() -> None:
    op.drop_index("ix_taskrecord_priority", table_name="taskrecord")
    op.drop_column("taskrecord", "priority")
```

Use the actual parent and revision IDs, not the placeholders above. Preserve existing data with nullable/add/backfill/validate phases when required. A downgrade must describe a real reversal or explicitly follow the repository's reviewed handling for irreversible data changes; never hide data loss behind an untested command.

### 4. Follow PostgreSQL and repository constraints

- PostgreSQL constraint names are unique per schema, not merely per table. Prefix named constraints with the owning module/area.
- Use explicit server defaults and bounded backfills where appropriate; do not call application business logic from migrations.
- Keep migrations append-only after any environment has applied them. Fix an applied migration with a new migration.
- Coordinate concurrent authors so two files do not claim the same parent or sequence without an intentional merge.
- Put schema model changes and their migration in the same reviewed change.
- Keep secrets, private target details, and environment-specific paths out of migration files.

### 5. Verify on representative PostgreSQL data

At minimum, apply from the intended parent to head, inspect the resulting objects/data, and run focused tests covering the changed behavior. Where downgrade is supported, test downgrade then re-upgrade on disposable data. Test large backfills and lock-sensitive operations at representative scale before production.

Useful inspection commands are:

```bash
cd src/aila
alembic current
alembic heads
alembic history --verbose
alembic check
```

`alembic check` compares metadata with the database and can expose drift, but its result still requires review because intentional bootstrap/runtime registration and PostgreSQL-specific DDL can need interpretation.

## Offline SQL and controlled rollback

Offline SQL generation is available through the same environment:

```bash
cd src/aila
alembic upgrade head --sql
```

Review the selected start/end revisions for an existing installation rather than assuming the generated script is the desired partial deployment. Offline generation still requires `AILA_DATABASE_URL` because the environment uses it to select the PostgreSQL dialect/URL.

A rollback is a database operation, not a source rollback. Prefer restoring a tested backup for destructive or data-rewriting changes. If using `alembic downgrade <revision>`, stop incompatible application processes and verify every intervening downgrade first. Never use `down -v` on Compose volumes as a rollback mechanism.

## Restore and revision alignment

`python -m aila restore-db <archive>` restores a custom-format dump with `pg_restore --clean --if-exists --no-owner`. The archive includes its own `alembic_version`. Restore matching secret/keyring material separately, compare restored current with the target code's heads, then run `make migrate` only when intentionally moving that restored database forward. Full commands and destructive-restore precautions are in [DEPLOYMENT.md](DEPLOYMENT.md#backup-and-restore).

## Troubleshooting

| Symptom | Action |
|---|---|
| `AILA_DATABASE_URL must be set` | Create/fix repository `.env`; remember it overrides inherited shell values. |
| `Can't locate revision` | Ensure the database and migration files come from compatible source snapshots; restore missing history rather than inventing a stamp. |
| Multiple heads | Reconcile concurrent migration branches with a reviewed merge revision before upgrading. |
| Current differs from heads after bootstrap | Inspect the actual revisions and schema. Do not rerun `db_init` as a shortcut around pending migrations. |
| Existing table/column drift | Write a reviewed corrective migration; `create_all()` will not alter existing objects. |
| Fresh database lacks tables | Use `db_init`, confirm every owning model package is imported, and verify pgvector initialization. |
| Relation already exists during upgrade | Stop and determine how the unrecorded object was created. Do not blindly `stamp head`, which only changes version bookkeeping. |

Related: [quickstart](QUICKSTART.md) and [deployment/backup/restore](DEPLOYMENT.md).
