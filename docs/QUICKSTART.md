# AILA Quickstart

Run the FastAPI API, React console, PostgreSQL, Redis, and ARQ workers on a development machine. For upgrades, Compose topology, and the supported static production console, use [DEPLOYMENT.md](DEPLOYMENT.md). The full Compose file's current Vite container uses Node.js 20 and does not meet the workspace's Node.js 22.22.0 minimum; do not treat that container as a supported frontend path.

## Prerequisites

| Requirement | Current contract |
|---|---|
| Python | 3.11 or newer, from `pyproject.toml` |
| Node.js | 22.22.0 or newer |
| pnpm | 10.30.0 or newer; the root manifest selects pnpm 10.30.3 through Corepack |
| Docker | Docker Engine/Desktop with the Compose v2 plugin for the supplied infrastructure |
| Make | Optional convenience wrapper; every operational Make target can also be run directly |
| Windows launcher | Git Bash plus PowerShell; use `start.sh`, not `start-linux.sh` |
| LLM-backed features | An OpenAI-compatible provider credential, model, base URL, and pricing configuration |

The supplied development Compose file provides PostgreSQL 16 with pgvector and Redis 7. Do not expose its development credentials or database ports beyond a trusted machine.

## Install

From a new checkout:

```bash
python -m venv .venv
```

Activate `.venv` with `source .venv/bin/activate` on Linux/macOS or `source .venv/Scripts/activate` in Git Bash. Then:

```bash
python -m pip install --upgrade pip
python -m pip install -e ".[dev]"
corepack enable
corepack prepare pnpm@10.30.3 --activate
pnpm install
```

`make install` runs the editable Python install, Corepack enablement, and `pnpm install`. It does not create or activate a virtual environment.

The pnpm workspace installs the single `@aila/shell` SPA and its shared config/tooling packages. Module UIs live in that shell; there are no separate module frontend applications.

## Configure

Create the repository-root environment file:

```bash
cp .env.example .env
```

At minimum, replace the development placeholders deliberately:

```dotenv
AILA_DATABASE_URL=postgresql+asyncpg://postgres:changeme@127.0.0.1:5432/aila
AILA_PLATFORM_REDIS_URL=redis://127.0.0.1:6379/0
AILA_JWT_SECRET_KEY=<stable-random-secret>
AILA_ADMIN_PASSWORD=<first-boot-admin-password>
AILA_CORS_ORIGINS=http://localhost:3000
OPENAI_API_KEY=<provider-key>
AILA_PLATFORM_LLM_DEFAULT_MODEL=<model-id>
AILA_PLATFORM_LLM_BASE_URL=<openai-compatible-api-root>
```

Generate a local JWT secret with `python -c "import secrets; print(secrets.token_hex(32))"`. Keep it stable across API replicas and restarts. `AILA_ADMIN_PASSWORD` is required only when the database has no users; startup fails closed if neither a user nor that variable exists. Remove the bootstrap password after the admin account is created.

The default pricing policy requires finite, non-negative prompt and completion prices for every configured model. Add both keys for the selected model:

```dotenv
AILA_PLATFORM_LLM_COST_PER_1K_PROMPT_<MODEL_SLUG>=<usd-per-1k>
AILA_PLATFORM_LLM_COST_PER_1K_COMPLETION_<MODEL_SLUG>=<usd-per-1k>
```

The model slug is the lowercase model ID with runs of characters other than letters, digits, `.`, `_`, and `-` replaced by `_`. Zero is valid for a deliberately free model. If cost enforcement is not wanted, explicitly set `AILA_PLATFORM_LLM_REQUIRE_CONFIGURED_PRICING=false` instead of leaving an accidental unpriced configuration.

Python startup, the CLI, `db_init.py`, and Alembic load the repository `.env` with `override=True`: values in that file replace same-named inherited process variables. The launcher scripts also load `.env` into their shell. See [ENV_VARS.md](ENV_VARS.md) for transport-specific precedence and the full variable groups.

## Create fresh development infrastructure

```bash
make dev-up
make db-init
```

`make dev-up` starts only PostgreSQL and Redis. Both bind to loopback on ports 5432 and 6379, use health checks, and keep named volumes. The PostgreSQL initialization script enables `vector` only when a new data volume is initialized. Redis runs with append-only file persistence.

For a host-managed database instead, create an empty PostgreSQL database, install and enable pgvector with `CREATE EXTENSION IF NOT EXISTS vector;`, set `AILA_DATABASE_URL`, and start Redis separately.

### What `db_init` actually does

`python scripts/db_init.py` is a fresh/bootstrap helper, not an upgrade command:

1. It loads `.env` and requires `AILA_DATABASE_URL`.
2. It imports the platform and module model packages so their tables are present in `SQLModel.metadata`.
3. It always runs `metadata.create_all()`, even when the database already reports the current Alembic head. This creates missing tables but does not alter existing tables.
4. If `alembic_version` differs from the repository head, or is absent, it stamps that head without executing the intervening migrations. If the revision already matches, it does not stamp again.

Consequently, use it for an intentionally fresh/bootstrap database only. It is not a fast no-op and must not be used to upgrade a populated database that is behind on migrations. Existing deployments use `make migrate`. The `backend`, `worker`, `worker-vuln`, `worker-forensics`, `worker-vr`, and `dev-all` Make paths invoke this bootstrap themselves, so do not mistake those convenience paths for an existing-database upgrade procedure. Details are in [DATABASE_MIGRATIONS.md](DATABASE_MIGRATIONS.md).

## Start services

### Windows: full launcher

```bash
bash start.sh
```

`start.sh` starts the API on port 8000, Vite on port 3000, optional audit-mcp when its checkout exists, and these ten worker queues:

```text
default vr vulnerability forensics malware pentest pentest_runtime
forensics_readiness reporting sessions
```

It uses the Windows selector event loop and does not enable API hot reload. Logs and PID files are under `.run/`. Useful commands are:

```bash
bash start.sh status
bash start.sh restart
bash start.sh stop
bash start.sh restart-backend
bash start.sh restart-frontend
bash start.sh restart-workers
bash start.sh restart-worker vr
bash start.sh restart-audit-mcp
```

Set `WORKERS` to a space-separated subset for a partial deployment and `WORKER_COUNT_<QUEUE>` for replicas. Defaults are one process per queue except `vr=5`, `pentest=2`, and `pentest_runtime=2`.

### Linux/macOS launcher

```bash
./start-linux.sh
./start-linux.sh stop
```

This launcher intentionally differs from Windows. It enables API hot reload, writes logs and PIDs under `/tmp`, does not start audit-mcp, and starts only eight queues:

```text
default vulnerability forensics pentest pentest_runtime
forensics_readiness reporting sessions
```

It does not start `vr` or `malware`; launch those separately when their dependencies are configured. It forces its health-track list to those same eight queues after loading `.env`.

### Manual processes

After preparing the database, use separate terminals:

```bash
python -m aila serve --host 0.0.0.0 --port 8000 --reload
pnpm dev
python -m aila worker -q default
```

Start any additional queue with `python -m aila worker -q <queue>`. Each process has `max_jobs=1`; scale by adding processes. The only queue-specific Make targets are `worker` (default), `worker-vr`, `worker-vuln`, and `worker-forensics`.

`make dev-all` is another development-only supervisor. It runs `dev-up` and `db_init`, then starts the API, frontend, and only `default`, `vulnerability`, `forensics`, and `vr` workers. It is not equivalent to either full launcher.

## Verify

```bash
curl http://127.0.0.1:8000/health
curl http://127.0.0.1:8000/status
```

Open `http://localhost:3000` and sign in as `admin` with the first-boot password. `/health` returns an envelope; inspect `data.status` and `data.checks`, not only HTTP status. The health handler returns HTTP 200 even for a degraded or unhealthy dependency result. `/status` reports package version and API-process uptime under `data`.

For local quality checks:

```bash
make test
make check
make frontend-build
```

`make check` runs Ruff, honesty, liveness, liveness-guard, Python compilation, and workspace TypeScript checks. It does not include the production frontend build, which is why `frontend-build` is listed separately.

## Optional analysis dependencies

- VR source targets use audit-mcp at `AUDIT_MCP_URL`; Android APK targets additionally use android-mcp at `ANDROID_MCP_URL`.
- Binary VR and malware use REA plus reverser-belt. Both default to per-process MCP stdio children. Configure `REA_MCP_COMMAND` and install `reverser_belt_mcp` into AILA's Python environment, or use their explicitly supported remote HTTP URL settings.
- REA's Ghidra provider needs a locally provisioned Ghidra installation and JDK, exposed through `GHIDRA_INSTALL_DIR`, `JAVA_HOME`, and `REA_ANALYSIS_PROVIDER=ghidra`.
- These are external operator prerequisites. The base Python/pnpm install does not install their repositories, SDKs, decompilers, or scanners.

Next: [configuration reference](CONFIG_REGISTRY.md), [environment variables](ENV_VARS.md), and [deployment and recovery](DEPLOYMENT.md).
