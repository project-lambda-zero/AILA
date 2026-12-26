# AILA Runtime Topology

[Documentation index](README.md) | [High-level design](HLD.md) | [Low-level design](LLD.md) | [Data flows](DATA_FLOW.md) | [Communication matrix](COMMATRIX.md)

## Scope

This is the verified listener, process, queue, trust-zone, and egress inventory for the current deployment assets. Ports below come from application configuration, launchers, or Compose files. A configured default URL does not mean the corresponding external service is bundled or running.

## Network listeners

| Listener | Default bind and port | Exposure by deployment shape | Source |
|---|---|---|---|
| FastAPI/uvicorn | `127.0.0.1:8000` from `Settings`; launchers/full Compose override host to `0.0.0.0` | Full base uses internal `expose: 8000`; full development publishes `8000:8000`; static overlay terminates HTTPS on host port 8000 and proxies to `api:8000`. | [config.py](../src/aila/config.py), [full Compose](../infra/utilities/docker-compose.full.yml), [development override](../infra/utilities/docker-compose.full.dev.yml) |
| Vite development console | `0.0.0.0:3000` | Direct local process or full Compose internal listener; full development publishes `3000:3000`. There is no Vite API proxy. | [vite.config.ts](../frontend/vite.config.ts) |
| Vite preview | `0.0.0.0:4173` | Only when `pnpm preview` is explicitly run; not started by the full stack. | [vite.config.ts](../frontend/vite.config.ts) |
| Static Nginx console | HTTPS `3080`, configurable host publication through `AILA_CONSOLE_PORT` | `docker-compose.console.yml` publishes the port and serves `frontend/dist`; requires the PEM certificate chain/key and exact console origin in CORS. | [console overlay](../infra/utilities/docker-compose.console.yml), [console.conf](../infra/utilities/nginx/console.conf) |
| Static Nginx API/SSE proxy | HTTPS `8000`, configurable host publication through `AILA_API_TLS_PORT` | Same overlay; forwards to internal API HTTP 8000 with buffering disabled and 3600-second proxy read/send timeouts. | [console.conf](../infra/utilities/nginx/console.conf) |
| PostgreSQL | Container/internal `5432` | Infra-only and full development publish `127.0.0.1:5432`; full base has no host publication. | [infra Compose](../infra/utilities/docker-compose.yml) |
| Redis | Container/internal `6379` | Infra-only and full development publish `127.0.0.1:6379`; full base has no host publication. AOF is enabled in both base files. | [infra Compose](../infra/utilities/docker-compose.yml) |
| audit-mcp | HTTP `127.0.0.1:18822` in AILA default config; Windows launcher binds `127.0.0.1`; Compose binds `0.0.0.0:18822` internally | Full base internal `expose` only. The Windows launcher starts it from a separate checkout when enabled. Not started by `start-linux.sh`. | [server_specs.py](../src/aila/platform/mcp/server_specs.py), [start.sh](../start.sh) |
| android-mcp | Default URL `http://127.0.0.1:18823` | Separately provisioned; no listener is created by the current Compose files or launchers. | [server_specs.py](../src/aila/platform/mcp/server_specs.py) |
| Optional ICUHUB API | Container `0.0.0.0:8080`, internal `expose: 8080` | Only `docker-compose.full.icuhub.yml`; no host port is published by that overlay. Its public HTTPS origin is operator-supplied. | [ICUHUB overlay](../infra/utilities/docker-compose.full.icuhub.yml) |
| Optional ICUHUB PostgreSQL | Container/internal `5432` | Separate `icuhub-postgres` service and volume; no host publication in the overlay. | [ICUHUB overlay](../infra/utilities/docker-compose.full.icuhub.yml) |

REA and `reverser_belt` have no default network listener. Each AILA API/worker process spawns its own stdio children. Configuring an HTTP(S) URL changes them to external remote MCP clients; the remote port is then operator-defined. The retired IDA headless service is not part of the current topology.

The browser computes its AILA API origin as the current page protocol and hostname on port 8000. Development therefore uses cross-origin HTTP from 3000 to 8000. The static overlay preserves the same split-origin shape with HTTPS 3080 and HTTPS 8000. `VITE_API_BASE_URL` present in full Compose is not read by the current client source.

## Functional process topology

### Local development

```mermaid
flowchart LR
    Browser[Browser] --> Vite[Vite :3000]
    Browser --> API[Uvicorn/FastAPI :8000]
    API --> PG[(PostgreSQL :5432)]
    API --> Redis[(Redis :6379)]
    API --> Auto[In-process automation supervisor]
    API --> Stdio1[Per-process stdio MCP children]
    Workers[One or more ARQ processes per queue] --> PG
    Workers --> Redis
    Workers --> Stdio2[Per-process stdio MCP children]
    Workers --> Audit[Optional audit-mcp :18822]
    Workers --> Ext[External LLM, MCP, SSH and vendor services]
    API --> Audit
    API --> Ext
    Browser -. direct CORS .-> Hub[Optional external ICUHUB]
    API --> Hub
```

`infra/utilities/docker-compose.yml` starts only PostgreSQL and Redis. API, workers, frontend, audit-mcp, stdio MCP children, and all external integrations are host processes or separately operated services.

### Full Compose base and development override

```mermaid
flowchart TB
    subgraph Compose[aila-full network]
        Frontend[Vite frontend, internal :3000]
        API[FastAPI API, internal :8000]
        Audit[audit-mcp, internal :18822]
        PG[(PostgreSQL, internal :5432)]
        Redis[(Redis, internal :6379)]
        W1[worker-default]
        W2[worker-vr]
        W3[worker-vulnerability]
        W4[worker-forensics]
        W5[worker-malware]
        W6[worker-pentest]
        W7[worker-pentest-runtime]
        W8[worker-forensics-readiness]
        W9[worker-reporting]
        W10[worker-sessions]
        Files[Shared data, report, backup and source volumes]
    end
    Browser[Browser through operator proxy or development publications] --> Frontend
    Browser --> API
    API --> PG
    API --> Redis
    API --> Audit
    W1 --> PG
    W2 --> PG
    W3 --> PG
    W4 --> PG
    W5 --> PG
    W6 --> PG
    W7 --> PG
    W8 --> PG
    W9 --> PG
    W10 --> PG
    W1 --> Redis
    W2 --> Redis
    W3 --> Redis
    W4 --> Redis
    W5 --> Redis
    W6 --> Redis
    W7 --> Redis
    W8 --> Redis
    W9 --> Redis
    W10 --> Redis
    API --> Files
    W1 --> Files
    W2 --> Files
    W3 --> Files
    W4 --> Files
    W5 --> Files
    W6 --> Files
    W7 --> Files
    W8 --> Files
    W9 --> Files
    W10 --> Files
```

The base publishes no fixed host ports. Place API and frontend behind an operator reverse proxy/load balancer. `docker-compose.full.dev.yml` adds host API/frontend ports and loopback PostgreSQL/Redis publications. API and workers share the same backend image and volumes; each worker overrides the command with its queue.

The Compose frontend currently has a runtime-version mismatch: [package.json](../package.json) requires Node `>=22.22.0`, but its service image is `node:20-bookworm-slim`. Do not treat the Vite frontend as verified until the image is updated and its install/build/startup path is verified. For production, use a prebuilt `frontend/dist` with the static Nginx overlay and scale `frontend=0`; this limitation does not apply to the backend/worker image.

### Static console overlay

```mermaid
flowchart LR
    Browser[Browser] -->|HTTPS :3080| Nginx[Nginx static console]
    Browser -->|HTTPS :8000 API and SSE| TLS[Nginx API proxy]
    TLS -->|HTTP api:8000| API[FastAPI]
    Nginx --> Dist[Read-only frontend/dist]
    API --> Data[PostgreSQL, Redis, workers and external services]
```

Build `frontend/dist`, layer `docker-compose.console.yml` over the full file, and scale the Vite `frontend` service to zero. The overlay does not replace workers, database, MCP, or migrations. TLS key material and the console CORS origin are operator inputs.

### Optional combined ICUHUB shape

The ICUHUB overlay adds `icuhub-postgres`, one-shot `icuhub-migrate`, `icuhub-api`, and `icuhub-worker`. ICUHUB has its own database and key files. AILA's browser calls the operator-published ICUHUB origin directly for connector management; AILA API/workers call it for authorization-code exchange, token brokering, invalidation, and MCP execution. The overlay states that the pinned upstream runtime is unreleased and does not certify the combined live stack.

## Queue and worker inventory

These ten queue names are the complete set started by full Compose and the Windows default launcher.

| Queue | Current work | Full Compose | Windows `start.sh` default count | `start-linux.sh` |
|---|---|---:|---:|---:|
| `default` | Platform work and scheduled automation dispatch | 1 | 1 | 1 |
| `vr` | VR ingestion, investigation, fuzz, synthesis, verification and related tasks | 1 | 5 | Not started |
| `vulnerability` | Vulnerability scans, analysis and CVE explanation | 1 | 1 | 1 |
| `forensics` | Forensics intake, analysis, investigation and writeup | 1 | 1 | 1 |
| `malware` | Malware ingestion, investigation, synthesis and playbooks | 1 | 1 | Not started |
| `pentest` | Assessments, campaign preflight/planning/admission and supporting tasks | 1 | 2 | 1 |
| `pentest_runtime` | Native runtime probes and fenced live actions | 1 | 2 | 1 |
| `forensics_readiness` | Analyzer readiness and offline preparation | 1 | 1 | 1 |
| `reporting` | Declared PDF/report generation | 1 | 1 | 1 |
| `sessions` | Durable chat turn execution and session recovery | 1 | 1 through generic fallback | 1 |

Workers have no HTTP listener. `WORKER_COUNT_<QUEUE>` controls Windows counts, with non-alphanumeric queue characters converted to underscores. Linux/macOS uses one process for each queue it starts and omits VR and malware, so those tasks remain queued unless separately started. It also omits audit-mcp, uses reload-enabled API mode, and writes logs/PIDs under `/tmp`.

Windows `start.sh` uses uvicorn `--loop asyncio`, does not enable reload, supports per-service restart, and writes under `.run`. Its audit-mcp launch is optional. These launcher differences are current behavior; operators must not infer queue coverage from the full Compose inventory when using `start-linux.sh`.

## Trust zones

| Zone | Members | Required controls |
|---|---|---|
| Untrusted clients | Operator browsers and API clients | TLS at the production edge, allowed CORS origins, bearer/session authentication, CSRF for cookie mutations, request/body limits, and team-aware authorization. |
| Edge/static zone | Nginx console and API/SSE proxy, or development Vite | Protect TLS key files, preserve SSE streaming, restrict published ports, and do not expose Vite as the production console. |
| AILA application zone | FastAPI, automation supervisor, ARQ workers, stdio MCP children | Separate service identity, least-privilege filesystem and egress, shared-path consistency, no inbound worker listeners, and per-process resource limits. |
| Data zone | AILA PostgreSQL, Redis, keyring, source/sample/attachment/report/evidence volumes | Network restriction, backups, keyring ACLs, volume ACLs, PostgreSQL/Redis authentication where deployed outside local development, and retention policy. |
| Analysis execution zone | audit-mcp, android-mcp, remote REA/reverser_belt, SSH analyzers, PoC/fuzz/sandbox runtimes | Explicit operator provisioning, tool isolation, target scoping, credential references, and separate administrative failure domains. |
| External vendor zone | LLMs, ICUHUB, connector vendors, advisories, LiteLLM, search/notification/SIEM services | HTTPS where supported, scoped credentials, egress allowlists, data-disclosure review, timeout/retry policy, and independent availability assumptions. |

`/metrics` is mounted without the authenticated router dependency. Restrict it at the edge/network layer. Public `/health` and `/status` are operational surfaces; comprehensive health requires admin authorization.

## Egress inventory

| Initiator | Destination and protocol | Payload/purpose | Port rule |
|---|---|---|---|
| Browser | AILA HTTP(S), REST and SSE | Auth, module/session requests, event replay | Current API origin port 8000; console 3000/4173 or static 3080 |
| Browser | ICUHUB HTTP(S) CORS JSON | Account/consent, connection management, inline credential values with fresh scoped bearer tokens | Operator-configured origin; no AILA fixed remote port |
| API/workers | PostgreSQL asyncpg/psycopg | Durable queries and mutations | 5432 in supplied Compose; otherwise database URL |
| API/workers | Redis TCP | ARQ, idempotency, revocation, health, wakeups, locks, invalidation | 6379 in supplied Compose; otherwise Redis URL |
| API/workers | audit-mcp and android-mcp HTTP | Tool catalog/calls and analysis results | Defaults 18822 and 18823; URL-configurable |
| API/workers | Remote MCP streamable HTTP | Optional remote REA/reverser_belt, generic catalog servers, personal ICUHUB | Operator-configured URL; stdio defaults have no port |
| API/workers | Configured LLM/LiteLLM/provider HTTP(S) | Prompts, completions, model discovery and validation | Provider/base-URL configured; no embedded listener |
| API/workers | Advisory and intelligence HTTP(S) | OSV, distribution advisories, NVD, EPSS, CISA KEV and related lookups | Vendor URL configured/defaulted by owning service; no AILA listener |
| Workers/API services | Managed systems, analyzers, fuzz/PoC/sandbox hosts over SSH/SFTP | Inventory, evidence/tools, file transfer, fenced execution | Per-system configuration; no universal fixed port assumed |
| Pentest runtime | Approved targets and native runtime/OCI services | Scoped assessment and live action traffic | Target/action manifest and deployment configuration |
| Module services | Search, OAST, webhooks, SMTP, SIEM and connector vendors | Planner search, callbacks, notifications, exports and vendor operations | Integration-specific operator configuration |

No egress destination should be inferred as installed or enabled from its client code alone. Health surfaces distinguish configured/unavailable dependencies, and an external call's acceptance does not prove target-side completion.

## Related operational references

- [DEPLOYMENT.md](DEPLOYMENT.md) for setup and production controls.
- [ENV_VARS.md](ENV_VARS.md) for endpoint and launcher configuration.
- [TASK_QUEUE_OPS.md](TASK_QUEUE_OPS.md) for queue operations and reconciliation.
- [MCP_ARSENAL.md](MCP_ARSENAL.md) and [vr/02_BINARY_RE_MCP.md](vr/02_BINARY_RE_MCP.md) for tool transports.
- [ICUHUB_SELF_SERVICE_ONBOARDING.md](ICUHUB_SELF_SERVICE_ONBOARDING.md) for connector prerequisites and account flow.
