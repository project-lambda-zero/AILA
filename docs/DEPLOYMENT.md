# Deployment and Operations

AILA deployment consists of a FastAPI API, a separately built React console, PostgreSQL with pgvector, Redis, and queue-specific ARQ workers. Optional audit-mcp, ICUHUB, and sandbox infrastructure have separate trust and lifecycle boundaries.

## Prerequisites and production inputs

- Python 3.11+ for host installations.
- Node.js 22.22.0+ and pnpm 10.30.0+ for a host frontend build; Corepack selects the root manifest's pnpm 10.30.3.
- Docker Engine with Compose v2 for the supplied container topology.
- PostgreSQL with pgvector and Redis. The supplied images use PostgreSQL 16 and Redis 7.
- Stable JWT signing secret, first-boot admin password, exact CORS origins, persistent secret-keyring storage, and explicitly configured LLM model/pricing.
- `pg_dump` and `pg_restore` on any host or container where the CLI backup/restore commands will run.

Do not use the development database password, expose unauthenticated Redis, or rely on a per-process generated JWT secret. See [ENV_VARS.md](ENV_VARS.md) and [CONFIG_REGISTRY.md](CONFIG_REGISTRY.md).

## Runtime topology

```mermaid
flowchart LR
    B[Browser] --> C[Host Vite or static Nginx console]
    B --> A[FastAPI API]
    A --> P[(PostgreSQL + pgvector)]
    A --> R[(Redis)]
    A --> W[Ten queue-specific ARQ worker tracks]
    W --> P
    W --> R
    W --> M[Optional MCP and LLM services]
```

The ten full-stack worker tracks are:

| Track | Primary work |
|---|---|
| `default` | Platform automation and shared tasks |
| `vr` | Vulnerability-research execution |
| `vulnerability` | Vulnerability inventory, analysis, and findings |
| `forensics` | DFIR evidence and investigation workflows |
| `malware` | Static malware analysis |
| `pentest` | Assessment and live-campaign planning/admission |
| `pentest_runtime` | Fenced pentest runtime actions |
| `forensics_readiness` | Analyzer readiness and tool preparation |
| `reporting` | VR and vulnerability report rendering |
| `sessions` | Durable conversation operations |

One worker process executes one job at a time. Add processes or Compose replicas to increase concurrency. Every process must receive the same database, Redis, JWT, keyring, provider, trust, and shared-path configuration appropriate to its work.

## Compose layers

Run the following commands from `infra/utilities/`. Pass the repository-root `.env` explicitly with `--env-file ../../.env`.

| File | Purpose |
|---|---|
| `docker-compose.yml` | Development-only PostgreSQL and Redis, loopback host ports, health checks, and named volumes |
| `docker-compose.full.yml` | Full API, audit-mcp, PostgreSQL, Redis, Vite frontend, and ten worker services; no host ports published |
| `docker-compose.full.dev.yml` | Adds development ports to the full stack; API 8000 and frontend 3000, PostgreSQL/Redis on loopback |
| `docker-compose.console.yml` | Adds TLS Nginx for the prebuilt static console and API/SSE proxy; used with the full base |
| `docker-compose.full.icuhub.yml` | Optional separate ICUHUB database, migration job, API, and worker; not an AILA startup dependency |
| `docker-compose.sandbox-host.yml` | Optional privileged, disposable nested-DinD acceptance host behind an explicit profile; not part of production full stack |

The full base file supplies in-cluster database and Redis defaults when their URLs are unset. Explicit `.env` URLs override those defaults. Compose `environment:` entries override values supplied by `env_file:`; `--env-file` also drives `${...}` interpolation.

### Disposable sandbox-host live acceptance

Use only an authorized, disposable Linux VM with Docker Engine, Docker Compose, cgroup v2, and permission to run privileged nested DinD. The container registers binfmt handlers and affects the VM kernel; it never mounts the production host's Docker socket. Set `AILA_SANDBOX_SSH_PUBLIC_KEY` to the operator public key and keep the matching private key outside the repository. The default SSH binding is `127.0.0.1:2222`; use `AILA_SANDBOX_SSH_BIND` and `AILA_SANDBOX_SSH_PORT` to change it deliberately.

From `infra/utilities/`, build and recreate the profile-gated host:

```bash
docker compose --env-file ../../.env -f docker-compose.sandbox-host.yml \
  --profile sandbox-host-disposable up --build --force-recreate -d
```

Wait for its health check, configure a dedicated `known_hosts` file from the recreated host key, and run the real smoke test from the repository root with an immutable DinD image digest:

```bash
PYTHONPATH=src python tools/pentest/smoke_live_oci.py \
  --host 127.0.0.1 --user aila --port 2222 \
  --private-key /secure/operator/aila_sandbox_key \
  --known-hosts /secure/operator/aila_sandbox_known_hosts \
  --dind-image docker@sha256:<64-hex-image-digest> \
  --cgroup-parent "${AILA_SANDBOX_CGROUP_PARENT:-system.slice}" \
  --output build/pentest-live-acceptance.json
```

Live acceptance remains incomplete until this command passes against the recreated host and the evidence file has been reviewed. Static tests and a healthy Compose container are not substitutes. Remove the privileged host, its volume, and pulled inner images afterward:

```bash
cd infra/utilities
docker compose --env-file ../../.env -f docker-compose.sandbox-host.yml \
  --profile sandbox-host-disposable down -v
```

**Frontend support limitation:** the root manifest requires Node.js 22.22.0 or newer, but `docker-compose.full.yml` currently runs its Vite frontend in `node:20-bookworm-slim`. That container does not satisfy the declared frontend engine requirement and is not a supported production console path as shipped. This limitation applies wherever the full base or its development/ICUHUB layers start `frontend`. Use a host-built static console with the Nginx overlay and `--scale frontend=0` for the supported production path. Do not describe the Vite container as supported until its image is updated and the resulting frontend is verified. The API, database, Redis, audit-mcp, and worker services do not depend on that frontend image.

### Fresh full-stack bootstrap

The base image entrypoint does not initialize or migrate the database. Perform that step explicitly before starting the application fleet:

```bash
cd infra/utilities
docker compose --env-file ../../.env -f docker-compose.full.yml \
  up -d --build postgres redis audit-mcp

# Fresh AILA database only
docker compose --env-file ../../.env -f docker-compose.full.yml \
  run --rm --no-deps --build --entrypoint python api scripts/db_init.py

docker compose --env-file ../../.env -f docker-compose.full.yml \
  up -d --build --scale frontend=0
```

The final command deliberately disables the Node.js 20 Vite service. Build and serve the static console through the supported Nginx procedure below.

`db_init.py` always creates missing tables from current SQLModel metadata and stamps the repository head whenever the stored revision differs. It does not run pending migrations. Never substitute it for an upgrade of a populated database.

### Existing installation upgrade

1. Take and verify a database backup; include the keyring and persistent artifact data.
2. Stop old API and worker writers, or follow a separately validated backward-compatible rolling-migration plan.
3. Apply the current migration chain:

   ```bash
   cd infra/utilities
   docker compose --env-file ../../.env -f docker-compose.full.yml \
     run --rm --no-deps --build --entrypoint alembic \
     api -c /app/src/aila/alembic.ini upgrade head
   ```

4. Recreate the API, workers, and console with the same reviewed source/image set.
5. Inspect `/health`, worker logs, and migration revision before admitting traffic.

For host installations, `make migrate` is the equivalent upgrade command. Do not pin operational runbooks to a revision ID; query the checked-out chain with `cd src/aila && alembic heads`. See [DATABASE_MIGRATIONS.md](DATABASE_MIGRATIONS.md).

### Development full stack

The full development layers inherit the same unsupported Node.js 20 Vite image. Keep that service disabled and run Vite on a host that satisfies the declared Node.js requirement:

```bash
docker compose --env-file ../../.env \
  -f docker-compose.full.yml -f docker-compose.full.dev.yml \
  up --build --scale frontend=0

# In a separate terminal on the Node.js 22.22.0+ host
pnpm dev
```

The Compose override publishes API port 8000 and retains the development database credentials. Host Vite supplies frontend port 3000. This override is not a production exposure policy. An alternative is the prebuilt static Nginx console below; do not start the Compose `frontend` service until its Node.js image is updated and verified.

### Scaling and inspection

```bash
docker compose --env-file ../../.env -f docker-compose.full.yml ps
docker compose --env-file ../../.env -f docker-compose.full.yml logs -f api worker-vr
docker compose --env-file ../../.env -f docker-compose.full.yml \
  up -d --scale worker-vr=5
```

Scale only services intended for replication. Named volumes provide sharing on one Docker host, not across hosts. Multi-host cells need shared storage and a common secret/key-management design.

## Static Nginx console option

The base frontend service runs Vite in a Node.js 20 image that does not meet the current workspace engine requirement. The supported production console path is a host-built static bundle served by Nginx with the base Vite service disabled:

1. Build on a host with the declared Node/pnpm prerequisites:

   ```bash
   corepack enable
   pnpm install --frozen-lockfile
   pnpm --filter @aila/shell run build
   ```

2. Provision a PEM certificate chain and private key outside the repository, then set `AILA_TLS_CERT_FILE` and `AILA_TLS_KEY_FILE` to absolute host paths.
3. Set `AILA_CORS_ORIGINS` to the exact console origin, including `https` and port 3080 when used.
4. Start the full base plus console overlay with Vite disabled:

   ```bash
   cd infra/utilities
   docker compose --env-file ../../.env \
     -f docker-compose.full.yml -f docker-compose.console.yml \
     up -d --scale frontend=0
   ```

Nginx serves `frontend/dist` read-only on TLS port 3080 and proxies API/SSE on TLS port 8000. The console derives its API origin from the browser's scheme and hostname at port 8000; `VITE_API_BASE_URL` is not consumed by the current client. The supplied proxy disables buffering/caching and uses long read/send timeouts for streams. Do not also expose a conflicting plaintext API listener.

The Nginx configuration includes CSP, HSTS, frame denial, nosniff, and referrer headers. Its SPA fallback serves `index.html` for unknown non-file paths.

## Host launcher operations

Windows Git Bash uses `start.sh`; Linux/macOS uses `start-linux.sh`. Neither launcher replaces migration review.

| Behavior | Windows `start.sh` | `start-linux.sh` |
|---|---|---|
| API | Uvicorn with selector `asyncio` loop, no reload | `aila serve --reload` |
| Workers | All ten queues | Eight queues; no `vr` or `malware` |
| audit-mcp | Optional sibling checkout launch | Not launched |
| State/logs | `.run/` PID and log files | `/tmp/aila*` |
| Control | Start/status/stop, full and per-service restart | Start and stop |

Use explicit worker commands for any omitted queue. Set `AILA_PLATFORM_WORKER_HEALTH_TRACKS` to the queues actually expected in a partial host deployment. The default `auto` value derives module-declared tracks and does not include `sessions`; the Linux launcher supplies its own eight-track list.

## Health, metrics, and logs

### Health

```bash
curl http://127.0.0.1:8000/health
curl http://127.0.0.1:8000/status
curl -H "Authorization: Bearer $ADMIN_JWT" \
  http://127.0.0.1:8000/health/comprehensive
```

- `/health` is public and returns HTTP 200 from its handler even when dependencies fail. Parse `data.status` (`healthy`, `degraded`, or `unhealthy`) and `data.checks`. Database, Redis, and worker checks are critical; module checks are bounded individually.
- Worker health reads ARQ per-replica health-check keys. A track is live while at least one replica has a fresh key.
- `/status` is public and reports version and uptime under `data`.
- `/health/comprehensive` requires an admin bearer token and performs bounded Redis, worker, module, external HTTP, and managed-system probes.

An HTTP 200 alone is liveness of the API handler, not proof that the deployment is ready for work.

### Metrics and telemetry

`GET /metrics` is a mounted Prometheus ASGI endpoint. It exposes HTTP, LLM, task/reaper, SSE, error, and resilience series. The mount has no application authentication dependency, so restrict its network exposure at the reverse proxy or service network.

Set `AILA_ENV=production` for JSON application logs. The CLI also accepts `--json-logs` / `AILA_JSON_LOGS`. Aggregate API and every worker log; a healthy API cannot reveal a worker that failed before heartbeat publication.

OpenTelemetry is opt-in. Install the `otel` extra plus an operator-selected SDK/exporter, configure the OTLP environment, and enable `platform.otel_enabled`. AILA does not install an exporter itself.

## Backup and restore

### What to back up

- PostgreSQL, including `alembic_version`.
- The secret keyring at `AILA_SECRET_KEYRING_PATH` and any external KMS/file-KEK material.
- Evidence/data, reports, and backup volumes. In the full Compose stack these include `aila_data`, `aila_reports`, `aila_backups`, `vr_source_staging`, and `malware_source_staging` as required by retention policy.
- Configuration needed to recreate TLS, private CA trust, and server-owned Git credentials, stored separately from dumps with appropriate access control.

Redis AOF is enabled in the supplied stack, but Redis is not the system of record for PostgreSQL content or encryption keys.

### Create a database archive

```bash
python -m aila backup-db backups/aila-before-upgrade.dump
```

Without a destination, the CLI creates a timestamped custom-format file under `backups/`. It invokes `pg_dump --format=custom` against `AILA_DATABASE_URL` with a 300-second subprocess timeout. The CLI does not provide a Make target or upload/encryption lifecycle; protect and copy the resulting file using operator-owned storage.

### Restore

A restore is destructive to objects present in the target database. Stop API/worker writers and verify the archive and target URL before running:

```bash
python -m aila restore-db /secure/path/aila-before-upgrade.dump
```

The command runs `pg_restore --clean --if-exists --no-owner` against the configured database with a 600-second timeout. It drops/recreates objects represented by the archive; it is not a point-in-time WAL recovery tool. Restore matching keyring material separately, verify the restored Alembic revision, then apply any intentionally newer migrations before restarting services. Test restores on isolated infrastructure regularly.

## Optional combined ICUHUB deployment

The combined installer uses the full base and ICUHUB overlay, including the base Vite `frontend` service. It therefore inherits the Node.js 20 engine mismatch described above and is not a complete supported production-console procedure while that image remains unchanged. The installer does not apply the static Nginx console overlay. Use the separately documented host-built static console for supported production frontend delivery, or update and verify the combined frontend image before claiming that path.

```bash
./scripts/deploy_icuhub.sh --fresh
./scripts/deploy_icuhub.sh --upgrade
./scripts/deploy_icuhub.sh --down
```

`--fresh` refuses an existing ICUHUB volume and bootstraps AILA. `--upgrade` requires the existing volume, checks ICUHUB migration safety, runs AILA Alembic through head, then migrates ICUHUB. `--down` preserves volumes. The script requires a populated `.env`, readable absolute secret-file paths, and a reachable Docker daemon. `DEPLOY_ICUHUB_HEALTH_TIMEOUT` controls its positive-integer health deadline in seconds.

This path has staged migration restrictions for older ICUHUB databases. Follow the pinned upstream runbook when the installer refuses an unsafe direct-head upgrade; never infer connection owners or repeat a credential-rewrap stage blindly. The combined stack requires separate live identity-provider and vendor acceptance.

## Operational checklist

- [ ] Fresh bootstrap and existing-database migration paths were not confused.
- [ ] All intended worker queues have live replicas and matching health tracks.
- [ ] JWT, database, Redis, CORS, provider, and model-pricing settings are deliberate.
- [ ] First-boot admin/API-key bootstrap variables were removed after account provisioning.
- [ ] Database, keyring, evidence, reports, and configuration backups have tested restore procedures.
- [ ] Static console/API origins, certificate names, CORS, SSE proxy behavior, and metrics exposure were verified.
- [ ] API and worker logs show the same deployed source set; workers were recreated after Python changes.
- [ ] Optional MCP, sandbox, private Git, CA, and ICUHUB prerequisites were independently validated.
