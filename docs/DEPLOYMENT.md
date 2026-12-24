# Deployment Guide

How to deploy AILA in production with FastAPI, ARQ worker, and Redis.

---

## Architecture Overview

```
                                +-------------------+
                                |   Redis / Memurai |
                                |   (ARQ queues +   |
                                |    SSE streams)   |
                                +---------+---------+
                                          |
         +-----------+           +--------+---------+
 Clients>|  Reverse  |---------->|  FastAPI server  |
         |   proxy   |           |  (aila serve)    |
         +-----------+           +--------+---------+
                                          |
                                +---------+---------+
                                |   PostgreSQL 16   |
                                |    + pgvector     |
                                +---------+---------+
                                          |
                                +---------+---------+
                                |   ARQ workers     |
                                | one per queue:    |
                                |  default, vr,     |
                                |  vulnerability,   |
                                |  forensics        |
                                +-------------------+
```

Three process classes:
1. **FastAPI server** -- serves REST API, submits tasks to Redis. One or more replicas.
2. **ARQ workers** -- execute background tasks (`platform.handle`, scans, VR investigations). One worker per queue; concurrency scales by spawning N workers per queue (see `WORKER_COUNT_<QUEUE>`).
3. **Redis / Memurai** -- ARQ broker, idempotency cache, SSE progress streams, and JWT `jti` revocation checks. Redis 6+ on Linux; Memurai 3+ on Windows. Protected requests fail closed with 503 when the revocation check cannot reach Redis.

The compose files in `infra/utilities/` cover the deployment shapes:
- `docker-compose.yml` -- dev infra only: PostgreSQL (with pgvector) + Redis. Used by `make dev-up` for local development where the operator runs the API, workers, and frontend on the host.
- `docker-compose.full.yml` -- base full stack: PostgreSQL + Redis + API + one worker container per queue + frontend (Vite dev server). It publishes no host ports; the API and frontend are `expose`d for a reverse proxy or load balancer.
- `docker-compose.full.dev.yml` -- development override that adds localhost publications (API `8000`, frontend `3000`, PostgreSQL `127.0.0.1:5432`, Redis `127.0.0.1:6379`) to the base file.
- `docker-compose.console.yml` -- opt-in TLS console/API proxy. Nginx serves the built SPA on `https://<host>:3080` and proxies the API and SSE on `https://<host>:8000`.

Run Compose from `infra/utilities/` and pass the repo-root `.env` with `--env-file`. That file supplies both container environment and Compose `${...}` interpolation:

```bash
# Production-shaped base (behind a reverse proxy / LB; no host ports)
docker compose --env-file ../../.env -f docker-compose.full.yml up --build -d

# Development (adds localhost ports)
docker compose --env-file ../../.env \
  -f docker-compose.full.yml -f docker-compose.full.dev.yml up --build
```

`AILA_DATABASE_URL` and `AILA_PLATFORM_REDIS_URL` default to the in-cluster endpoints (`postgres:5432` and `redis:6379`) when unset. Set either in `.env` to point the API and every worker at an external PostgreSQL or Redis instead. `AILA_API_HOST` and `AILA_API_PORT` are fixed container settings.

By default, `audit-mcp` builds from `https://github.com/project-lambda-zero/audit-mcp.git#14bb8dd5d4d11b1b891ff8af707daad2f1c0d127` and uses the image tag `aila/audit-mcp:14bb8dd5d4d11b1b891ff8af707daad2f1c0d127`. `AUDIT_MCP_BUILD_CONTEXT` and `AUDIT_MCP_IMAGE` are explicit overrides; set them only to a separately reviewed source snapshot or image.

Service commands and replica counts are overridable without fixed container names, so each worker service can be scaled with `docker compose up --scale worker-<queue>=N`.

---

## Prerequisites

- Python 3.11+
- Docker Engine (for `make dev-up` / the compose files) OR a managed PostgreSQL 16 with the pgvector extension
- Redis 6+ (Linux) or Memurai 3+ (Windows)
- pnpm 10.x (`corepack enable && corepack prepare pnpm@10.30.3 --activate`) for the frontend
- SSH access to target systems (for vulnerability scanning)
- OpenAI-compatible LLM provider (OpenRouter / OpenAI / Anthropic via OpenAI-compatible endpoint)

---

## 1. Install AILA

```bash
git clone <repo-url>
cd AILA
pip install -e ".[dev]"          # backend + dev deps
corepack enable && pnpm install  # frontend pnpm workspace
```

---

## 2. Redis Setup

### Linux

```bash
# Install Redis
sudo apt install redis-server  # Debian/Ubuntu
sudo pacman -S redis            # Arch

# Start Redis
sudo systemctl enable redis
sudo systemctl start redis

# Verify
redis-cli ping  # Should return PONG
```

### Windows (Memurai)

Memurai is a Redis-compatible server for Windows.

1. Download from https://www.memurai.com/
2. Install with the MSI installer
3. Memurai runs as a Windows service automatically

```powershell
# Verify
memurai-cli ping  # Should return PONG
```

### Connection URL

Set the Redis URL in ConfigRegistry:

```bash
# Via environment variable
export AILA_PLATFORM_REDIS_URL=redis://localhost:6379

# Or via API
curl -X PUT http://localhost:8000/config/platform/redis_url \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"value": "redis://localhost:6379"}'
```

---


## 3. PostgreSQL Setup

`docker-compose.yml` brings up `pgvector/pgvector:pg16` with the `vector` extension
pre-installed (`infra/postgres-init/` runs on first volume creation). For managed
PostgreSQL (RDS, Cloud SQL, Aurora, etc.), enable the `vector` extension manually:

```sql
CREATE EXTENSION IF NOT EXISTS vector;
```

Then point `AILA_DATABASE_URL` at the production database (`postgresql+asyncpg://`
scheme -- the asyncpg driver is required at runtime; Alembic uses psycopg via the
transparent driver swap in `src/aila/alembic/env.py`).

Bootstrap a brand-new database (creates every table, stamps Alembic head):

```bash
make db-init                 # one-time, fresh database only
```

Apply migrations on subsequent updates:

```bash
make migrate                 # or: cd src/aila && alembic upgrade head
```

---

## 4. Environment Variables

Set these before starting the server. See `docs/ENV_VARS.md` for full reference.

### Required for Production

```bash
# JWT signing secret -- MUST be set, otherwise tokens invalidate on restart
export AILA_JWT_SECRET_KEY=$(python -c "import secrets; print(secrets.token_hex(32))")

# Database on persistent storage
export AILA_DATABASE_URL=postgresql+asyncpg://aila:STRONG_PW@db.internal:5432/aila

# Redis for task queue + SSE
export AILA_PLATFORM_REDIS_URL=redis://redis.internal:6379/0

# Report output directory + secret keyring (persistent volume)
export AILA_REPORT_DIR=/data/aila/reports
export AILA_SECRET_KEYRING_PATH=/data/aila/secrets/keyring.json

# CORS origins (your frontend URL -- exact match, never `*`)
export AILA_CORS_ORIGINS=https://aila.example.com

# First-boot admin user (remove from env after the admin user exists)
export AILA_ADMIN_PASSWORD=$(openssl rand -base64 24)

# LLM provider
export OPENAI_API_KEY=sk-...
export AILA_PLATFORM_LLM_BASE_URL=https://api.openai.com/v1
export AILA_PLATFORM_LLM_DEFAULT_MODEL=gpt-4o
```

### Optional

```bash
# Listen on all interfaces (default 127.0.0.1)
export AILA_API_HOST=0.0.0.0
export AILA_API_PORT=8000

# Per-queue worker concurrency (start.sh / non-docker only -- docker-compose.full.yml
# scales by replicating the worker-<queue> service)
export WORKER_COUNT_VR=5
export WORKER_COUNT_VULNERABILITY=1
export WORKER_COUNT_FORENSICS=1
export WORKER_COUNT_FORENSICS_READINESS=1
export WORKER_COUNT_REPORTING=1
export WORKER_COUNT_SESSIONS=1

# Expected worker heartbeats for health checks. The default covers all ten
# full-stack queues; partial deployments must list only the queues they run.
export AILA_PLATFORM_WORKER_HEALTH_TRACKS=default,vr,vulnerability,forensics,malware,pentest,pentest_runtime,forensics_readiness,reporting,sessions

# Structured JSON logs (ELK / Datadog / CloudWatch)
export AILA_JSON_LOGS=1
```

The full env reference -- including the platform `ConfigRegistry` namespace and the
VR / audit-mcp dev knobs -- lives in [`docs/ENV_VARS.md`](ENV_VARS.md).

### Alternate AILA + ICUHUB deployment

The existing AILA-only Compose configuration remains the default. The alternate configuration adds a separately pinned ICUHUB API, worker, migration job, and PostgreSQL database without adding ICUHUB as an AILA startup dependency:

```bash
# Fresh combined installation. Initializes AILA and migrates both databases.
./scripts/deploy_icuhub.sh --fresh

# Subsequent combined upgrade. Applies current AILA and ICUHUB migrations.
./scripts/deploy_icuhub.sh --upgrade
```

The driver uses `infra/utilities/docker-compose.full.yml` plus `infra/utilities/docker-compose.full.icuhub.yml`. To inspect the merged configuration without starting services:

```bash
docker compose --env-file .env \
  -f infra/utilities/docker-compose.full.yml \
  -f infra/utilities/docker-compose.full.icuhub.yml config
```

Copy `.env.example` to `.env` and complete the commented **Alternate AILA + ICUHUB Compose deployment** block. Required inputs include two distinct URL-safe database passwords, a persistent 32-byte KEK file, the consumer OAuth signing private key, the consumer client-secret file, and exact AILA/ICUHUB origins. Use HTTPS outside explicit loopback testbeds. Secret files must be readable by container UID `10001`; the ICUHUB file KEK must not be group/other-readable. Keep all generated material outside the repository and mount it read-only.

External OIDC is optional. For self-service local accounts, enable `ICUHUB_LOCAL_AUTH_ENABLED`, `ICUHUB_SIGNUP_ENABLED`, and optionally `ICUHUB_RECOVERY_ENABLED`; all are disabled by default. **Settings > Connectors** immediately renders the live connector catalog from anonymous static summary/manifest metadata; no account or browser token is required to browse it. Personal connections, credentials, and execution remain grant-protected. Signup, signin, verification, recovery, and connection consent render inside AILA only after an explicit account action or emailed capability, using direct credentialed JSON requests to ICUHUB with the request Origin restricted to the exact `ICUHUB_AILA_ORIGIN`; users are not redirected to ICUHUB's API-hosted HTML pages. Cross-site HTTPS browser sessions use `SameSite=None; Secure` cookies. Same-host loopback HTTP across different ports uses `SameSite=Lax` without `Secure`, with non-Secure cookie names that omit the Secure-only `__Host-` prefix; exact-origin credentialed CORS and POST Origin/CSRF validation still apply. Hosted ICUHUB HTML remains Lax. Cross-site HTTP is rejected: use HTTPS or a same-origin/same-site reverse proxy instead of disabling browser cookie protections. Signup and recovery require `ICUHUB_SMTP_HOST`, `ICUHUB_SMTP_PORT`, `ICUHUB_SMTP_FROM`, and the selected SMTP security mode. Configure SMTP username/password through ICUHUB secret references when authentication is required. Enterprise browser login instead uses the independent `ICUHUB_OIDC_BROWSER_*` client settings and its own read-only secret-file mount; the existing OIDC bearer-validation settings remain available for deployments that need them.

`ICUHUB_PUBLIC_BASE_URL` and `ICUHUB_CONSUMER_OAUTH_ISSUER` must use the same externally reachable ICUHUB origin. HTTPS is required outside explicit loopback testbeds. The origin must work from users' browsers, the AILA API, and every AILA worker because AILA uses one `base_url` for server-side and browser-direct calls. `ICUHUB_AILA_ORIGIN` is the exact console origin. Register the exact callback in `ICUHUB_CONSUMER_OAUTH_CLIENT_REDIRECT_URIS`; the template includes the colon-form scopes required by the pinned ICUHUB runtime.

For a directly hosted loopback testbed, use `http://localhost:8080` for both ICUHUB origin settings, `http://localhost:3000` for `ICUHUB_AILA_ORIGIN`, and `http://localhost:3000/me/integrations/icuhub/callback` in the registered callback array. Different ports are same-site only when the scheme and hostname also match; do not mix `localhost` with `127.0.0.1` for the cookie flow. Every browser, API, and worker must resolve the configured endpoint to the intended ICUHUB listener.

For private-CA HTTPS, authenticate the root certificate out of band, configure the TLS reverse proxy with a server certificate whose SAN matches the ICUHUB hostname, and install the root in each user's OS/browser trust store for browser-direct requests. Configure Python AILA and ICUHUB HTTP clients with `SSL_CERT_FILE=/absolute/path/to/ca-bundle.pem` (or a hashed `SSL_CERT_DIR`) in their actual process environments; the bundle must contain every required root. AILA Compose imports `.pem`/`.crt` files from `AILA_ENTERPRISE_CA_HOST_DIR` and its entrypoint exports `SSL_CERT_FILE`; use a Compose override to mount the bundle and set the variable for ICUHUB containers. Certificate and hostname verification stay enabled. Never use `verify=False`, `CERT_NONE`, or a browser certificate-warning bypass as a substitute for trust configuration.

The overlay pins ICUHUB source to commit `d4cf72c87e6894435a135b06c7bed22c2940d0f8`. `ICUHUB_IMAGE` and `ICUHUB_BUILD_CONTEXT` allow a prebuilt internal image or reviewed source override. ICUHUB `main` and tag `v0.0.1` are design-only and cannot be used. This upstream runtime is unreleased, and its current CI is not green; configuration rendering and health checks do not constitute upstream release, live IdP, or vendor acceptance.

Fresh mode is only for new database volumes. Upgrade mode handles already-initialized installations at revision `0008` or later. A populated ICUHUB database from before migration `0006`, and any database at `0006` or `0007` whose owner-map and inspection stages cannot be proven, must instead follow the upstream staged owner-map and credential-rewrap procedure; the driver refuses to automate that unsafe direct-head path. Missing, multiple, or unknown migration revisions also fail closed. AILA and ICUHUB migration chains remain independently owned.

The combined worker runs ICUHUB's direct REST/MCP queue worker without Kafka relay. RFC business-event delivery is not part of this installer. After startup, provision AILA's consumer through the authenticated admin route below, then link an ordinary user under **Settings > Connectors**.

To stop the combined stack without deleting persistent data, run `docker compose --env-file .env -f infra/utilities/docker-compose.full.yml -f infra/utilities/docker-compose.full.icuhub.yml down`. To return to AILA-only while preserving the ICUHUB database, stop `icuhub-api`, `icuhub-worker`, and `icuhub-postgres`, then start the base file normally. Do not use `down -v` as a rollback; it deletes persistent volumes.

### Personal ICUHUB integration client

ICUHUB integration is optional, but users see `not_configured` until one deployment client is fully configured. A god-tier admin provisions AILA's own confidential consumer client with:

```http
PUT /admin/integrations/icuhub/client
Content-Type: application/json
Authorization: Bearer <god-tier-user-token>

{
  "base_url": "https://icuhub.example.com",
  "client_id": "<registered-client-id>",
  "client_secret": "<deployment-client-secret>",
  "callback_url": "https://aila.example.com/me/integrations/icuhub/callback",
  "link_return_url": "https://aila.example.com/"
}
```

`GET /admin/integrations/icuhub/client` returns the nonsecret configuration and whether a credential reference exists, never the client secret. `callback_url` must exactly match the redirect registered for the AILA consumer client in ICUHUB. `link_return_url` is the AILA console URL that can reopen Settings; the callback adds `settings=icuhub` and a `linked` or `link_failed` outcome marker. All three URLs require HTTPS outside loopback development and reject embedded credentials, queries, and fragments.

The API stores the deployment client secret in `SecretStore` and stores only its `SecretRecord` id as `icuhub.client_secret_ref`. The other values live in the `icuhub` ConfigRegistry namespace. Environment overrides follow the standard `AILA_ICUHUB_<FIELD>` mapping documented in [`ENV_VARS.md`](ENV_VARS.md); a plaintext client-secret environment variable is not supported. This credential authenticates the AILA deployment to ICUHUB only. It is not a vendor credential, service-account fallback, or substitute for a user's grant.

After configuration, an ordinary signed-in user opens **Settings > Connectors** and chooses **Create or link ICUHUB account**. ICUHUB hosts local signup, email verification, login, and optional recovery, or the configured enterprise OIDC login. Local signup creates a pending account only; verifying the email creates the personal ICUHUB tenant and user identity. This does not create an AILA account, and ICUHUB passwords, verification/recovery tokens, and vendor secrets never transit AILA.

The initial authorization creates a management-only grant with no selected connections or execution scopes. After the callback, the user creates the first personal connection through the browser-direct connector UI, then completes a second explicit consent to grant execution scopes for that exact connection. Later connections also require full reauthorization. The callback requires the same live AILA user session. Users can authorize supported vendors, rotate credentials, reauthorize connections, and revoke the grant. API-key callers cannot link an account or use personal connector settings.

The browser talks directly to ICUHUB for the connector catalog, full manifests, connection management, and secrets. The AILA API handles account-link state, grant metadata, and fresh browser-token issuance only. Configure the reverse proxy and ICUHUB CORS policy for the exact AILA browser origin; do not proxy vendor secrets through AILA.

Migration `179_icuhub_personal_links` creates the owner-protected grant and nonsecret metadata tables. Migration `180_icuhub_execution_identity` adds nullable task and schedule identity fields. Apply both with `make migrate`; migration 180 intentionally leaves historical identity fields null rather than guessing an owner.

Offline tests, mocked vendor responses, and PostgreSQL migration proofs do not certify live Jira or GitLab behavior. Live acceptance requires separate retained evidence against authorized vendor tenants, including OAuth enrollment and callback handling, permitted operations, refresh coordination, revocation, and the intended on-premises network policy. Private on-premises DNS names are rejected unless the ICUHUB connection has an explicit `private_hosts` policy.

### Optional remote OCI sandbox

The OCI backend executes an immutable caller-supplied image on a remote Linux host through the existing `SandboxService` and SSH transport. The generic backend does not select tool images; the live pentest module owns its fixed runtime reference.

```bash
export AILA_PLATFORM_SANDBOX_BACKEND=oci
export AILA_PLATFORM_SANDBOX_SSH_HOST=sandbox.internal
export AILA_PLATFORM_SANDBOX_SSH_USER=aila-sandbox
export AILA_PLATFORM_SANDBOX_OCI_BIN=docker
```

The SSH identity must be unprivileged and allowed to run the selected Docker or Podman binary. Pre-pull the module's approved live `image@sha256:<digest>` on that host; the current pentest reference is `ghcr.io/project-lambda-zero/aila-pentest@sha256:af654f2b355aa5edf5c2236f87c954ca224603daa29641df6884212c4247b2c0` (tag `0.6.144-arm64`, ARM64-only). Execution never pulls an image automatically. Runs use that identity's numeric UID/GID inside the container, an owner-only workspace, a read-only root filesystem, dropped capabilities, no-new-privileges, and explicit CPU, memory, PID, timeout, and output ceilings.

Network-disabled runs use `--network none`. Every networked OCI run requires an exact `SandboxEgressPolicy`; there is no shared unrestricted bridge setting. The remote host must provide Docker or Podman bridge networking, `ip`, `nft`, `timeout`, and `conntrack-tools`. Executable discovery covers bin and sbin locations even when a non-login SSH PATH omits `/usr/sbin` and `/sbin`. Pre-provision exact absolute-path passwordless `sudo -n` rules for the sandbox identity covering only `nft`, `ip`, the bounded `conntrack` event collector, and `kill` for that collector's per-run PID. AILA creates one bridge per run, verifies its expected interface, allows only the policy's resolved IP/CIDR and port/protocol destinations, drops other forwarding and bridge-to-host input, and removes the table and bridge afterward. Missing tools, privilege, bridge verification, or firewall installation fails closed. Exact resolved hostname-to-IP mappings also become container `--add-host` entries, so name resolution and firewall identity share the same bindings.

#### Reproducible disposable nested-DinD host

`tools/pentest/acceptance/Dockerfile` and its entrypoint are the reusable host artifact used by CI and by `infra/utilities/docker-compose.sandbox-host.yml`. The compose service is behind the `sandbox-host-disposable` profile, binds SSH to loopback by default, and never mounts the production host Docker socket. Use it only on an authorized disposable Linux VM: privileged nested DinD and QEMU binfmt registration affect the VM kernel. Supply an immutable `AILA_SANDBOX_BINFMT_IMAGE=image@sha256:<digest>` for production-shaped acceptance. The inner Docker volume is disposable; remove it explicitly with `down -v`.

Every start fails before SSH readiness unless all of these pass: root-owned mode-0440 sudoers, deterministic non-root home and shadow state, valid authorized-key installation and modes, effective sshd policy, enabled binfmt, a non-threaded domain cgroup beneath the configured parent, all four sudo command classes, and an actual non-root inner container with PID/memory/CPU limits. The outer launch must use both `cgroupns: host` and the same `cgroup_parent` exposed as `ACCEPT_CGROUP_PARENT`. The default `system.slice` suits Docker's systemd cgroup driver; use `/docker` for cgroupfs. If the outer VM or container quota is smaller than an action's request, lower `AILA_PLATFORM_SANDBOX_PIDS_LIMIT`, `AILA_PLATFORM_SANDBOX_MEM_MB`, `AILA_PLATFORM_SANDBOX_VCPU`, or the module's per-action limits to fit the parent; never bypass the cgroup checks.

From `infra/utilities`, recreate the disposable host:

```bash
export AILA_SANDBOX_SSH_PUBLIC_KEY="$(cat /path/to/id_ed25519.pub)"
export AILA_SANDBOX_BINFMT_IMAGE='tonistiigi/binfmt@sha256:<64-hex-digest>'
docker compose -f docker-compose.sandbox-host.yml \
  --profile sandbox-host-disposable up --build --force-recreate -d
docker compose -f docker-compose.sandbox-host.yml \
  --profile sandbox-host-disposable ps
```

Then run the real remote acceptance from the repository root, with a trusted host-key entry and an immutable DinD reference:

```bash
PYTHONPATH=src python tools/pentest/smoke_live_oci.py \
  --host 127.0.0.1 --port 2222 --user aila \
  --private-key /path/to/id_ed25519 --known-hosts /path/to/known_hosts \
  --runtime docker --cgroup-parent "${AILA_SANDBOX_CGROUP_PARENT:-system.slice}" \
  --dind-image 'docker@sha256:<64-hex-digest>' \
  --output live-oci-smoke.json
```

The smoke independently launches nested DinD with the host cgroup namespace and parent, executes a limited inner container before target readiness, then proves positive and denied-port OCI execution. Static/script tests do not start Docker or create cgroups. Live acceptance remains incomplete until this command passes against a freshly recreated Linux host and its JSON plus host logs are retained. Finish with `docker compose -f infra/utilities/docker-compose.sandbox-host.yml --profile sandbox-host-disposable down -v`.

Live pentest actions use one module-curated immutable image and fixed argv; planners cannot supply images, commands, targets, or firewall policy. OCI connectivity is never treated as campaign authorization. There is no local Docker fallback and no Docker socket mount. The runtime force-removes its named container after completion, cancellation, callback failure, or transport failure.

---

## 5. Start the FastAPI Server

### Using the CLI

```bash
aila serve
```

This runs `uvicorn aila.api.app:app` with the host and port from Settings.

### Using uvicorn directly

```bash
uvicorn aila.api.app:app --host 0.0.0.0 --port 8000 --loop asyncio
```

On Windows the `--loop asyncio` flag is required: uvicorn's default Proactor loop
leaks IOCP socket handles on abnormal exit and the port appears owned by a
phantom PID until reboot. The selector loop closes sockets cleanly. On Linux the
default loop is already fine; the flag is harmless either way.

For multi-replica deployments (or multi-worker uvicorn), point every replica at
the same Redis and PostgreSQL and share `AILA_JWT_SECRET_KEY`. PostgreSQL
absorbs concurrent writes from many backend processes without per-row
contention.

### First Start

On first start:
1. `make db-init` (or the container entrypoint when using `docker-compose.full.yml`) creates every SQLModel-registered table and stamps Alembic at the current head (check it with `cd src/aila && alembic heads`).
2. If `AILA_ADMIN_PASSWORD` is set and no `UserRecord` row exists, the lifespan hook creates the `admin` user with that password (argon2id-hashed). When neither condition is met, startup raises `RuntimeError` to refuse an unprotected admin account.
3. If `AILA_BOOTSTRAP_KEY` is set and no `ApiKeyRecord` row exists, an admin API key is created from the bootstrap value.
4. The platform discovers and loads every installed module (`default`, `vr`, `vulnerability`, `forensics`, plus `hello_world` as the reference).

After first start, remove `AILA_ADMIN_PASSWORD` (and `AILA_BOOTSTRAP_KEY` if set) from the environment.

---

## 6. Start the ARQ Workers

Each module owns a queue; one worker process drains one queue. The CLI takes a
`-q` flag:

```bash
python -m aila worker -q default
python -m aila worker -q vr
python -m aila worker -q vulnerability
python -m aila worker -q forensics
python -m aila worker -q forensics_readiness
python -m aila worker -q reporting
python -m aila worker -q sessions
python -m aila worker -q pentest
python -m aila worker -q pentest_runtime
```

The Make targets (`make worker`, `make worker-vr`, `make worker-vuln`, and
`make worker-forensics`) wrap the same calls and also bring
up the dev infra (`make dev-up`) + run `make db-init` if needed.

Workers process:
- Vulnerability scans submitted via `POST /vulnerability/analyze`
- Forensics investigations submitted via `POST /forensics/...`
- VR investigations dispatched from the VR module
- VR investigation PDF, VR MASVS PDF, and vulnerability PDF rendering on the `reporting` queue (the POST submit returns 202 with `task_id`)
- Analyzer-machine readiness checks and offline tool preparation on the `forensics_readiness` queue (202 with `task_id`)
- AI pentest assessments and live campaign admission on `pentest`; assessment runtime and fenced live actions on `pentest_runtime`
- Cross-cutting platform tasks on the `default` queue (cron automation, report explanations, etc.)
- Durable conversation turns, operator-question continuations, and cancellation fencing on the `sessions` queue (message submission returns 202)

Worker behavior:
- Heartbeat every 30s (`AILA_PLATFORM_HEARTBEAT_INTERVAL_S`)
- Worker-side zombie reaper at 3300s (`AILA_PLATFORM_REAPER_ZOMBIE_THRESHOLD_S`); DB-side stale-heartbeat reaper at 86400s (`AILA_PLATFORM_REAPER_HEARTBEAT_THRESHOLD_S`)
- Checkpoint / resume for long-running tasks
- Per-call LLM idempotency cache (`llm_idempotency_cache` table) -- retries replay the cached response instead of paying for Claude again

### Scaling

Spawn more workers per queue when one is not enough:

```bash
WORKER_COUNT_VR=5 bash start.sh        # 5 vr workers, plus 1 each on every other queue in WORKERS
```

`start.sh` reads `WORKER_COUNT_<QUEUE>` for every entry in `WORKERS` and spawns
that many workers, recording each under `.run/worker-<queue>-<i>.pid` so `stop`
can tree-kill them. The `docker-compose.full.yml` deployment scales by
replicating the per-queue worker service:

```bash
cd infra/utilities
docker compose --env-file ../../.env -f docker-compose.full.yml up -d --scale worker-vr=5
```

### Compose shared storage

`api` and every `worker-<queue>` service mount the same named volumes: `aila_data` at `/app/data`, `aila_reports` at `/app/reports`, and `aila_backups` at `/app/backups`. The image creates those paths owned by uid/gid `10001` (`aila`).

Named volumes are single-host storage. Within one Docker host, all replicas share the volumes. A multi-host cell requires shared storage mounted at the same three paths on every host, plus shared key management (KMS or a common keyring) for the secret material in `/app/data/secrets` and `AILA_SECRET_KEYRING_PATH`. Per-host named volumes give each host separate data, reports, and backups.

### Without Redis

Redis is required. When `AILA_PLATFORM_REDIS_URL` is empty or the broker is
unreachable, `TaskQueue.submit()` raises `WorkerUnreachableError` (HTTP 503
through the standard envelope pipeline). The previous in-process synchronous
fallback was removed in Phase 178 (D-19) because it blocked the event loop,
defeated retries and checkpoints, and created orphan DB records.

---

## 7. Authenticate

Two paths to a JWT -- pick whichever fits your environment.

### Username + password

The first-boot bootstrap creates the `admin` user from `AILA_ADMIN_PASSWORD`.
Trade those credentials for a JWT:

```bash
curl -X POST http://localhost:8000/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username": "admin", "password": "..."}'
# -> { "data": { "access_token": "eyJ...", "refresh_token": "eyJ..." } }
```

Dev credentials on a fresh checkout are `admin` / `admin` (see `.env.example`).
Change the password (and rotate the refresh tokens) before exposing the
deployment to the network.

### API key (machine clients, CI)

Mint an API key -- once via the CLI for the first admin key, then via the API
for everything else:

```bash
# First key, from the host
aila create-api-key --role admin --label "ops-team"

# Subsequent keys via the API (requires admin JWT)
curl -X POST http://localhost:8000/auth/keys \
  -H "Authorization: Bearer $ADMIN_JWT" \
  -H "Content-Type: application/json" \
  -d '{"role": "operator", "label": "ci-pipeline"}'
```

Exchange the raw key for a JWT:

```bash
curl -X POST http://localhost:8000/auth/token \
  -H "Content-Type: application/json" \
  -d '{"api_key": "aila_sk_..."}'
```

The raw key is displayed once and never stored. Save it securely.

---

## 8. Reverse Proxy

### Console and API over TLS

The console overlay uses the versioned Nginx serving configuration rather than
relying on CSP `<meta>` tags. Build the SPA, provide the PEM certificate chain
and private key, then start the overlay while disabling the Vite development
server:

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm --filter @aila/shell run build

export AILA_TLS_CERT_FILE=/secure/path/aila.crt
export AILA_TLS_KEY_FILE=/secure/path/aila.key
cd infra/utilities
docker compose --env-file ../../.env \
  -f docker-compose.full.yml -f docker-compose.console.yml \
  up -d --scale frontend=0
```

The console is `https://<host>:3080`; the API and SSE remain on
`https://<host>:8000`, matching the browser client's port-specific API origin.
Set `AILA_CORS_ORIGINS` to the exact console origin, for example
`https://console.example.com:3080`. The TLS certificate must be valid for that
hostname.

`nginx/console.conf` emits `Content-Security-Policy` (including
`frame-ancestors 'none'`), `X-Frame-Options: DENY`, and HSTS on console
responses, including errors. Its CSP `connect-src 'self' https: wss:` preserves
the API and secure streaming connections. The API listener forwards all routes
to `api:8000` with `proxy_buffering off`, caching disabled, and a 3600-second
read/send timeout so SSE is not buffered or recycled by the proxy.

For a custom load balancer, retain the same two origins and security headers.
Do not expose the backend's plaintext port 8000 alongside the TLS listener.

Key SSE settings:
- `proxy_buffering off` -- prevents nginx from buffering SSE events
- `proxy_read_timeout 3600s` -- long timeout for SSE connections
- `X-Accel-Buffering: no` is set by AILA on SSE responses

---

## 9. Production Checklist

- [ ] `AILA_JWT_SECRET_KEY` set to a stable 64-char hex string
- [ ] `AILA_DATABASE_URL` points to managed PostgreSQL 16 with pgvector
- [ ] `AILA_PLATFORM_REDIS_URL` points to managed Redis 6+ / Memurai 3+
- [ ] `AILA_ADMIN_PASSWORD` set on first boot, removed afterwards
- [ ] `AILA_CORS_ORIGINS` matches the exact frontend origin(s); never `*`
- [ ] `AILA_BOOTSTRAP_KEY` only set during initial API-key bootstrap, then removed
- [ ] `AILA_SECRET_KEYRING_PATH` on secure, backed-up storage
- [ ] If personal integrations are enabled, the ICUHUB deployment client, exact callback, console return URL, browser CORS origin, and migrations 179 and 180 are configured
- [ ] Live vendor acceptance is claimed only where authorized live-tenant evidence exists; offline and mock proofs remain separate
- [ ] `AILA_API_HOST=0.0.0.0` (when exposing beyond localhost via a reverse proxy)
- [ ] All required workers running (one per queue, scaled via `WORKER_COUNT_<QUEUE>` or compose replicas)
- [ ] Reverse proxy configured with SSE-friendly settings (`proxy_buffering off`, long read timeout)
- [ ] Postgres backup + WAL archiving in place
- [ ] Log aggregation configured (`AILA_JSON_LOGS=1`)

---

## 10. Monitoring

### Health Checks

```bash
curl http://localhost:8000/health
curl -H "Authorization: Bearer $ADMIN_JWT" \
     http://localhost:8000/health/comprehensive
```

Per-check status is `up` / `down` / `degraded`. The top-level `status` field rolls
them up to `healthy` / `degraded` / `unhealthy`. `unhealthy` fires when any
critical check (database, primary subsystems) is `down`. Use `/health/comprehensive`
for the admin-only deep probe across every module.

### Task Queue Status

```bash
# List tasks
curl -H "Authorization: Bearer $JWT" http://localhost:8000/tasks

# Filter by status
curl -H "Authorization: Bearer $JWT" "http://localhost:8000/tasks?status=failed"
```

### Audit Trail

```bash
curl -H "Authorization: Bearer $JWT" http://localhost:8000/audit/events
```

`AuditEventRecord` is append-only; no UPDATE statements run against it. Use the
audit trail to reconstruct who triggered what across modules.

---

## 11. Private Git and Enterprise CA Trust

The backend and audit-mcp images accept non-secret enterprise trust anchors at
startup. This is a deployment-wide input: configure it for the API and every
worker as well as audit-mcp, not only for the container where a TLS failure
was first observed.

### Trust-anchor capture and installation

1. Capture the server chain:

   ```bash
   openssl s_client -servername git.example.test \
     -connect git.example.test:443 -showcerts </dev/null
   ```

2. With the PKI owner, authenticate the certificate fingerprint out of band.
   Save the issuing/root anchor, not the leaf server certificate, as
   `certs/internal-root-ca.pem`. Prefer a root CA; pin an issuing intermediate
   only when that is the explicit trust policy.
3. Mount the host directory read-only at `/etc/aila/ca` for API, workers, and
   audit-mcp. The image entrypoints import all `.pem`/`.crt` files using
   `update-ca-certificates`, persist Git `http.sslCAInfo`, and export the
   trusted bundle to OpenSSL/curl/Python/Node consumers. The entrypoint then
   drops to the unprivileged service account before starting the server.
4. Recreate every affected container. Startup fails if a configured CA
   directory or explicit bundle is absent; an empty default directory is
   valid for public-CA-only deployments.
5. Verify from audit-mcp after configuring its server-owned credentials:

   ```bash
   git ls-remote https://git.example.test/acme/widgets.git HEAD
   ```

   `clone_repo` reports an untrusted chain as `error_kind=tls_ca_untrusted`;
   `authentication_failed` and `ref_unavailable` are distinct outcomes.

For rotation, add the new anchor beside the old one and recreate all affected
containers. Verify internal Git and other internal HTTPS clients, then remove
the old anchor and recreate again. This provides an overlap window. Never use
`sslVerify=false`, an `insteadOf` rewrite, or a one-time interactive
`git config` command as a substitute for rotation.

### Server-owned Git credentials

Do not put usernames/tokens in `repo_url` or target descriptors. Mount a
mode-0600 Git credential store and set `AUDIT_MCP_GIT_CREDENTIAL_FILE` on
audit-mcp (or `AILA_GIT_CREDENTIAL_FILE` for local Git/report fetches in the
backend image). Store entries are per host and use percent-encoded
username/token values. An executable askpass program can instead be selected
with `AUDIT_MCP_GIT_ASKPASS` / `AILA_GIT_ASKPASS`. SSH keys and known-hosts
are likewise provisioned outside MCP kwargs. Credential prompts are disabled.

Only clone URLs are accepted. Known GitHub, GitLab, and Bitbucket browse forms
return `url_form_invalid` before subprocess execution. Branch, tag, `HEAD`,
and full 40-hex commit refs use the same explicit fetch + detached-checkout
path, and successful clone results carry `resolved_ref`.

### Shared source staging

The API, VR worker, and audit-mcp mount the same `vr_source_staging` volume at
`/data/vr-sources`. audit-mcp sets
`AUDIT_MCP_CLONE_DIR=/data/vr-sources/git-clones`; VR reporting uses that same
path. The API, malware worker, and audit-mcp likewise mount
`malware_source_staging` at `/data/malware-sources`, and the backend sets
`AILA_MALWARE_SOURCE_STAGING_DIR=/data/malware-sources`. Do not copy
container-local paths between services without these shared mounts. When using
the standalone audit-mcp Compose project, create the volumes with
`docker volume create vr_source_staging` and
`docker volume create malware_source_staging` before startup.

Production checklist additions:

- [ ] Internal root/issuing anchors mounted at `/etc/aila/ca` on every API,
      worker, and audit-mcp replica, with an authenticated fingerprint
- [ ] Rotation and post-rotation clone verification completed
- [ ] Git credentials mounted as a server-owned store/askpass, never in URLs
- [ ] `vr_source_staging` mounted at `/data/vr-sources` on API, VR workers,
      and audit-mcp
- [ ] `malware_source_staging` mounted at `/data/malware-sources` on API,
      malware workers, and audit-mcp

---

## Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| Tokens invalid after restart | `AILA_JWT_SECRET_KEY` not set | Set a stable 64-char hex secret |
| SSE / task endpoints return "Redis not configured" | `AILA_PLATFORM_REDIS_URL` empty | Point at a real Redis URL |
| Tasks stay in `queued` | No worker draining the queue | Start the matching `python -m aila worker -q <queue>` (or scale the compose service) |
| 503 on module endpoints | Platform init failed | Check server logs for `RuntimeError`; usually missing `AILA_ADMIN_PASSWORD` on first boot |
| `relation "X" does not exist` | Module's tables never created | Run `make db-init` (one-time) so SQLModel creates the missing tables; `make migrate` does not back-fill module DDL |
| `AILA_ADMIN_PASSWORD is required` at startup | First boot with no admin user and no env var | Set `AILA_ADMIN_PASSWORD`, start once, remove the env var |
| Phantom port owner on Windows after a crash | uvicorn ran without `--loop asyncio` | Restart with `--loop asyncio` (or `bash start.sh restart-backend`) |

---

*Last updated: 2026-12-16. Current Alembic head: `182_llm_pricing_status`.*
