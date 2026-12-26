# Environment Variables

AILA uses two configuration mechanisms: environment-backed infrastructure `Settings` and schema-backed `ConfigRegistry` values. This guide covers both, plus launcher, Compose, external-service, and optional integration variables. The registered schemas remain the source of truth for every runtime-tunable field.

## Loading and precedence

### Repository `.env`

The API, CLI, migration environment, and `scripts/db_init.py` call `load_project_env()`. It locates the checkout root and loads `.env` using `python-dotenv` with `override=True`.

**A value in `.env` replaces the same-named inherited process variable.** This is intentionally different from libraries that preserve an already-exported value. Remove or edit the file entry when testing a one-off shell override. Changes require a new process; running processes do not watch the file.

`start.sh` and `start-linux.sh` also load `.env` into their shells before spawning children. The Windows launcher copies simple `KEY=VALUE` entries into detached child commands. The Linux launcher forces its eight worker-health tracks after loading `.env`.

Compose is separate: `--env-file` supplies interpolation, `env_file:` supplies container variables, and an explicit Compose `environment:` entry wins over `env_file:`. The full stack also sets in-cluster database/Redis defaults through `environment:`.

### ConfigRegistry resolution

For a registered key `namespace.key`, the environment name is:

```text
AILA_<UPPERCASE_NAMESPACE>_<UPPERCASE_KEY>
```

Resolution is environment, then PostgreSQL row, then schema default. An environment value masks, rather than deletes, the DB value. See [CONFIG_REGISTRY.md](CONFIG_REGISTRY.md).

## Core infrastructure and API

| Variable | Default/behavior | Purpose |
|---|---|---|
| `AILA_DATABASE_URL` | Required; no usable default | PostgreSQL runtime URL. Bare `postgresql://` is normalized to `postgresql+asyncpg://`; SQLite is rejected. Alembic switches to psycopg. |
| `AILA_PLATFORM_REDIS_URL` | Schema default empty; worker CLI otherwise has a loopback fallback | Redis for ARQ, health keys, SSE/progress, invalidation, and revocation. Configure it explicitly for every deployment. |
| `AILA_JWT_SECRET_KEY` | Random 32-byte hex value per process when unset | HS256 token signing. Set one stable high-entropy value on every API replica. |
| `AILA_ADMIN_PASSWORD` | Unset | Creates `admin` only when no user exists; startup fails if both are absent. Remove after bootstrap. |
| `AILA_BOOTSTRAP_KEY` | Unset | Optional initial admin API key only when no API keys exist. Remove after bootstrap. |
| `AILA_CORS_ORIGINS` | Localhost/127.0.0.1 ports 3000, 4173, and 5173 | Comma-separated exact browser origins. Add the TLS console origin when applicable; avoid wildcard credentials. |
| `AILA_API_HOST` | `127.0.0.1` | Default API bind host when `aila serve --host` is absent. |
| `AILA_API_PORT` | `8000` | Default API port when `--port` is absent. |
| `AILA_REPORT_DIR` | `<repo>/reports` | Report output directory. Relative paths resolve from the repository root; `~` is rejected. |
| `AILA_SECRET_KEYRING_PATH` | `<repo>/data/secrets/keyring.json` | Encryption keyring file. Use durable, access-controlled storage and back it up. |
| `AILA_SECRET_ACTIVE_KEY_VERSION` | `v1` | Key version used for new encryption; retain old versions needed for decryption. |
| `AILA_TIMEOUT` | `20` seconds | Slim infrastructure HTTP timeout setting. Distinct from `platform.request_timeout_seconds` and provider-specific timeouts. |
| `AILA_OIDC_COOKIE_SECURE` | `true` | OIDC state-cookie Secure policy. Values `0`, `false`, `no`, and `off` disable it for deliberate local HTTP development. |
| `AILA_MAX_REQUEST_BYTES` | 200 MiB | API request-body ceiling; invalid/nonpositive values fall back to the default. |
| `AILA_ENV` | `development` | API metadata and log mode. Values outside dev/development/local/test select JSON logs. |
| `AILA_JSON_LOGS` | `false` | CLI `--json-logs` environment equivalent. |
| `AILA_REPORT_FILE_RETENTION_DAYS` | `90` | Retention input for file-backed report cleanup. |

Do not put real credentials in documentation, shell history, repository files, or image build arguments.

## LLM and intelligence providers

| Variable | Purpose |
|---|---|
| `OPENAI_API_KEY` | Credential for the configured OpenAI-compatible LLM provider |
| `AILA_PLATFORM_LLM_DEFAULT_MODEL` | Default model ID |
| `AILA_PLATFORM_LLM_BASE_URL` | Provider API root |
| `AILA_PLATFORM_LLM_DEFAULT_MAX_TOKENS` | Default completion-token ceiling |
| `AILA_PLATFORM_LLM_TIMEOUT_SECONDS` | Per-call LLM HTTP timeout through ConfigRegistry |
| `AILA_PLATFORM_LLM_MAX_RETRIES` | Provider retry budget |
| `AILA_PLATFORM_LLM_RETRY_BASE_DELAY_S` / `AILA_PLATFORM_LLM_RETRY_MAX_DELAY_S` | Retry backoff bounds |
| `AILA_PLATFORM_LLM_STRUCTURED_JSON_MAX_ATTEMPTS` | Structured-output correction budget |
| `AILA_LLM_MODELS_REJECTING_TEMPERATURE` | Comma-separated model substrings for which the client omits temperature |
| `AILA_PLATFORM_LLM_MODEL_<TASK_TYPE>` | Per-task model override |
| `AILA_PLATFORM_LLM_MAX_TOKENS_<TASK_TYPE>` | Per-task completion ceiling |
| `AILA_PLATFORM_LLM_COST_PER_1K_PROMPT_<MODEL_SLUG>` | Prompt/input USD per 1,000 tokens |
| `AILA_PLATFORM_LLM_COST_PER_1K_COMPLETION_<MODEL_SLUG>` | Completion/output USD per 1,000 tokens |
| `AILA_PLATFORM_LLM_REQUIRE_CONFIGURED_PRICING` | Defaults to true; startup rejects configured models without a valid price pair |
| `NVD_API_KEY` | Optional NVD credential used by vulnerability intelligence |
| `GITHUB_TOKEN` | Optional GitHub advisory API token |
| `HTTP_PROXY` / `HTTPS_PROXY` | Direct outbound proxy environment used by vulnerability HTTP providers |

A pricing model slug is lowercase and replaces runs of characters outside `[A-Za-z0-9._-]` with `_`. Prices must be finite and non-negative; zero explicitly represents a free model. Per-team budgets and per-task pipeline controls use additional dynamic ConfigRegistry families declared in `src/aila/platform/config.py`.

## Runtime ConfigRegistry groups

Prefix a field with `AILA_`, its namespace, and its uppercase field name. Examples:

| Environment variable | Effective key |
|---|---|
| `AILA_PLATFORM_WORKER_HEALTH_TRACKS` | `platform.worker_health_tracks` |
| `AILA_PLATFORM_OTEL_ENABLED` | `platform.otel_enabled` |
| `AILA_PLATFORM_SANDBOX_BACKEND` | `platform.sandbox_backend` |
| `AILA_VULNERABILITY_NVD_MIN_INTERVAL_SECONDS` | `vulnerability.nvd_min_interval_seconds` |
| `AILA_VR_AUDIT_MCP_URL` | `vr.audit_mcp_url` |
| `AILA_MALWARE_REA_MCP_URL` | `malware.rea_mcp_url` |
| `AILA_FORENSICS_COLLECTION_TIMEOUT_SECONDS` | `forensics.collection_timeout_seconds` |
| `AILA_PENTEST_MAX_ACTIVE_ASSESSMENTS_PER_TEAM` | `pentest.max_active_assessments_per_team` |

`platform.worker_health_tracks=auto` resolves to module-declared tracks. That automatic set does not include `sessions`; a full ten-queue deployment can set an explicit comma-separated list. Partial deployments must list only tracks expected to have heartbeats.

Runtime reads may be cached for up to 60 seconds, with Redis invalidation on writes. Some workflows and services intentionally snapshot values at setup or construction, so not every edit changes in-flight work.

## MCP and analysis transports

| Variable | Default/meaning |
|---|---|
| `AUDIT_MCP_URL` | `http://127.0.0.1:18822` in the server specification |
| `AUDIT_MCP_TIMEOUT` | Per-call audit-mcp timeout override, default 300 seconds |
| `ANDROID_MCP_URL` | `http://127.0.0.1:18823` |
| `ANDROID_MCP_TIMEOUT` | Per-call Android timeout override, default 1800 seconds |
| `ANDROID_MCP_UPLOADS_DIR` | Optional server-side upload directory override |
| `ANDROID_SDK_ROOT` / `ANDROID_HOME` | Existing SDK selection; the Windows launcher otherwise probes common install locations |
| `REA_MCP_COMMAND` | Stdio argv, shlex-split; default `rea mcp` unless a launcher supplies its own default |
| `REA_MCP_URL` | HTTP(S) URL selects a remote REA instance instead of stdio |
| `REA_TIMEOUT` | REA call timeout override |
| `REVERSER_BELT_MCP_COMMAND` | Stdio argv override; default uses the current Python interpreter and `reverser_belt_mcp.server` |
| `REVERSER_BELT_MCP_URL` | HTTP(S) URL selects a remote reverser-belt instance |
| `REVERSER_BELT_TIMEOUT` | Reverser-belt call timeout override |
| `REVERSER_BELT_PENDING_POLL_TIMEOUT` / `REVERSER_BELT_PENDING_POLL_INTERVAL` | Pending-call polling bounds |
| `GHIDRA_INSTALL_DIR` / `JAVA_HOME` | REA Ghidra-provider installations |
| `REA_ANALYSIS_PROVIDER` | REA provider selection, normally `ghidra` for the supplied launcher |

Use forward slashes in Windows stdio command overrides because the factory shlex-splits the command. REA and reverser-belt open local target paths; a remote server must have appropriate access to the binary. The old IDA headless HTTP endpoint is not part of the current transport specification.

## Windows and POSIX launcher variables

| Variable | Effect |
|---|---|
| `WORKERS` | Windows space-separated queue list; defaults to all ten queues |
| `WORKER_COUNT_<QUEUE>` | Windows per-queue process count; non-alphanumeric queue characters become `_` |
| `BACKEND_PORT` / `FRONTEND_PORT` | Windows listener ports, defaults 8000/3000 |
| `AUDIT_MCP_PORT` | Windows audit-mcp listener, default 18822 |
| `AILA_START_FRONTEND` / `AILA_START_AUDIT_MCP` | Windows `1`/`0` service toggles |
| `AUDIT_MCP_DIR` | Windows audit-mcp checkout, default `../audit-mcp` |
| `AUDIT_MCP_WORKERS` | Windows audit-mcp worker count passed as a CLI flag |
| `AUDIT_MCP_REFRESH_ONLY` | Optional index selector for `refresh-audit-mcp` |

Windows defaults are one worker per queue except `vr=5`, `pentest=2`, and `pentest_runtime=2`. `start-linux.sh` instead hardcodes ports 8000/3000, enables reload, starts eight queues, and does not consume the Windows `WORKERS` pool or audit-mcp launch controls.

## Compose, TLS, trust, and shared storage

| Variable | Purpose |
|---|---|
| `AILA_TLS_CERT_FILE` / `AILA_TLS_KEY_FILE` | Required absolute host PEM paths for the Nginx console overlay |
| `AILA_CONSOLE_PORT` / `AILA_API_TLS_PORT` | Nginx host publications, defaults 3080/8000 |
| `AUDIT_MCP_IMAGE` / `AUDIT_MCP_BUILD_CONTEXT` | Reviewed audit-mcp image/source overrides for the full Compose stack |
| `AILA_ENTERPRISE_CA_HOST_DIR` | Host directory mounted at `/etc/aila/ca`, default `./certs` |
| `AILA_ENTERPRISE_CA_DIR` | Container CA import directory, default `/etc/aila/ca` |
| `AILA_GIT_CA_FILE` | Explicit Git/HTTP CA bundle path inside the container |
| `AILA_GIT_CREDENTIAL_FILE` / `AILA_GIT_ASKPASS` | Server-owned Git credential store or executable askpass program |
| `AILA_VR_SOURCE_STAGING_DIR` / `AILA_VR_AUDIT_MCP_CLONE_DIR` | Shared VR source and clone paths |
| `AILA_MALWARE_SOURCE_STAGING_DIR` | Shared malware source path |
| `AILA_SANDBOX_*` | Disposable sandbox-host acceptance settings; the privileged profile is explicit |

The browser API client currently uses the page scheme/hostname and port 8000. Setting `VITE_API_BASE_URL` does not change that behavior.

## Optional sandbox and telemetry configuration

Sandbox controls are ConfigRegistry fields under `platform`: `sandbox_backend`, SSH destination fields, resource/output ceilings, backend binary paths, and Firecracker image paths. `sandbox_backend=none` is the default. Supported backends are `nsjail`, `firecracker`, and `oci`; there is no unisolated local fallback.

For OpenTelemetry, install the `otel` extra and an operator-selected SDK/exporter, configure standard `OTEL_*` exporter settings, then set `AILA_PLATFORM_OTEL_ENABLED=true`. AILA emits spans but does not configure an exporter.

## Optional ICUHUB deployment

AILA's own deployment client uses `AILA_ICUHUB_*` ConfigRegistry fields: `BASE_URL`, `CLIENT_ID`, `CLIENT_SECRET_REF`, `CALLBACK_URL`, `LINK_RETURN_URL`, `REQUEST_TIMEOUT_S`, `MAX_RESPONSE_BYTES`, and `MAX_ARCHIVE_BYTES`. There is deliberately no plaintext `AILA_ICUHUB_CLIENT_SECRET` variable. Prefer the authenticated admin provisioning route, which stores the client secret in `SecretStore` and persists only its reference.

The separate Compose overlay consumes ICUHUB-owned settings, including:

- Required distinct URL-safe `ICUHUB_APP_DB_PASSWORD` and `ICUHUB_MIGRATION_DB_PASSWORD`.
- Absolute host files `ICUHUB_KEK_HOST_FILE`, `ICUHUB_CONSUMER_OAUTH_SIGNING_KEY_HOST_FILE`, and `ICUHUB_CONSUMER_OAUTH_CLIENT_SECRET_HOST_FILE`.
- Exact `ICUHUB_PUBLIC_BASE_URL`, `ICUHUB_CONSUMER_OAUTH_ISSUER`, and `ICUHUB_AILA_ORIGIN` origins.
- Consumer client ID, JSON redirect URI array, and scopes.
- Optional OIDC, local-account, SMTP, throttling, image/source, and trust settings listed in `.env.example` and the overlay.
- `DEPLOY_ICUHUB_HEALTH_TIMEOUT`, a positive integer deadline in seconds for the combined installer.

Use HTTPS outside explicit loopback development and keep browser, API, and worker origin resolution consistent. Never disable TLS verification. Migration safety and installer commands are covered in [DEPLOYMENT.md](DEPLOYMENT.md).
