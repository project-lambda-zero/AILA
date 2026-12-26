<p align="center">
  <img src="assets/aila-logo.svg" alt="AILA monogram" width="160" />
</p>

# AILA: AI Lab Assistant

AILA is a modular AI security platform for vulnerability management, vulnerability research, malware analysis, DFIR, and authorized penetration testing. It combines a FastAPI backend, durable ARQ workers, PostgreSQL with pgvector, Redis, and one React console.

The backend requires Python 3.11 or newer. The frontend uses React 19, Vite 8, and TypeScript 6 in a pnpm workspace. The supported release line is `0.6.x`.

## Current modules

| Package | Purpose | Console |
|---|---|---|
| `vulnerability` | Host inventory, advisory and CVE analysis, scoring, remediation, reports, and network views | Vulnerability management pages |
| `vr` | Source, binary, and Android vulnerability research with multi-agent investigations, findings, fuzzing artifacts, disclosures, and reports | Workspaces, targets, investigations, and research artifacts |
| `malware` | Static malware triage, unpacking, configuration extraction, reverse engineering, durable observations, and playbooks | Workspaces, targets, investigations, evidence, and knowledge |
| `forensics` | Project-scoped DFIR evidence intake, disk/memory/network/log/binary analysis, investigations, examiner panels, and writeups | DFIR projects and project detail |
| `pentest` | Native AI assessments and explicitly scoped live campaigns with fenced sandbox execution | Agent Endpoint Tests, campaigns, and live settings |
| `hello_world` | Minimal synchronous reference implementation | Not exposed in the console |

`src/aila/modules/_template/` is the authoring scaffold. Leading-underscore packages are not discovered as runtime modules. Production modules are discovered automatically; there is no central registration list to edit.

## Architecture at a glance

- **One SPA:** `frontend/` is `@aila/shell`. Every production module page, wizard, and settings surface lives in this application. There are no module-owned frontend packages.
- **API:** `src/aila/api/` provides FastAPI routes, authentication, RBAC, team scoping, middleware, OpenAPI, metrics, and SSE transport integration.
- **Platform:** `src/aila/platform/` owns runtime assembly, module discovery, shared tools and contracts, MCP, LLM services, workflows, tasks, events, and shared services.
- **Modules:** `src/aila/modules/` owns domain contracts, tools, workflows, persistence models, reports, and optional API routes. Modules do not import each other.
- **Persistence and execution:** SQLModel and Alembic use PostgreSQL with pgvector. Separate ARQ worker processes consume Redis-backed queues so module workloads can scale independently.
- **Optional integrations:** Source and binary analysis use MCP services, including `audit_mcp`, `android_mcp`, `rea`, and `reverser_belt`. ICUHUB is a separate optional integration for personal, user-authorized connector access.

See [HLD](docs/HLD.md) for system boundaries, [LLD](docs/LLD.md) for internal contracts, and [Topology](docs/TOPOLOGY.md) for listeners, workers, and trust zones.

## Quickstart

### Prerequisites

- Python 3.11+
- Node.js 22.22.0+ and pnpm 10.30.0+, with Corepack
- Docker with Compose for the supplied development infrastructure, or PostgreSQL with pgvector and Redis 7+
- An OpenAI-compatible provider configuration for LLM-backed features
- Module-specific external tools only when the corresponding workflows need them

### Install and initialize

```bash
git clone https://github.com/project-lambda-zero/AILA.git
cd AILA
python -m venv .venv
source .venv/bin/activate        # Windows PowerShell: .venv\Scripts\Activate.ps1
pip install -e ".[dev]"
corepack enable
pnpm install
cp .env.example .env             # Replace placeholders and generate real secrets
make dev-up                      # PostgreSQL 16 with pgvector and Redis 7
make db-init                     # Fresh database only: create schema and stamp head
```

For an existing database, use `make migrate` instead of `make db-init`. Set `AILA_DATABASE_URL`, `AILA_PLATFORM_REDIS_URL`, and `AILA_JWT_SECRET_KEY`. On first boot, set a strong `AILA_ADMIN_PASSWORD`; remove it after the initial administrator is created. Never commit `.env` or real credentials.

The complete environment and optional MCP setup are in [Quickstart](docs/QUICKSTART.md) and [Environment variables](docs/ENV_VARS.md).

### Run the development services

Use separate terminals:

```bash
uvicorn aila.api.app:app --host 0.0.0.0 --port 8000 --reload
pnpm dev                          # Console on http://localhost:3000
python -m aila worker             # Default ARQ queue
```

Start additional workers for the queues used by enabled workflows:

```text
vr  vulnerability  forensics  malware  pentest  pentest_runtime
forensics_readiness  reporting  sessions
```

The console is on port `3000`, the API and OpenAPI UI are on port `8000`, and API health is available at `/health`. On Windows, use the repository launcher or pass `--loop asyncio` to uvicorn. Production and Compose options are covered in [Deployment](docs/DEPLOYMENT.md).

## Quality commands

```bash
make check                       # Ruff, honesty, liveness, liveness guard, compile, TypeScript
make test                        # Backend tests, excluding live E2E modules
make security-scan               # pip-audit and Bandit
pnpm --filter @aila/shell run lint
pnpm --filter @aila/shell test
pnpm --filter @aila/shell run build
```

Run focused tests for changed behavior as well. Some database fixtures require the development PostgreSQL service; `tests/test_e2e*.py` requires additional live infrastructure. See [Test guide](docs/TEST_GUIDE.md) and [Contributing](CONTRIBUTING.md).

## Security and authorization boundary

Use AILA only against systems and data you are authorized to assess. Samples, repositories, model output, evidence, and tool responses must be treated as untrusted input. Live pentest actions require explicit scope and run through the module's admission and sandbox controls; they are not a general host-shell facility.

The API authenticates users or API keys and applies role and team checks. PostgreSQL, Redis, MCP endpoints, LLM providers, SSH targets, and vendor services are separate trust dependencies. Protect their credentials and network paths, and do not expose development Compose services as a production perimeter.

Personal ICUHUB connections belong to the signed-in real user. Account Connect and reauthorization use full authorization with explicit connection selection. Vendor passwords, tokens, and client secrets are submitted directly from the browser to ICUHUB using fresh per-call bearer tokens; AILA stores grant identifiers and nonsecret connection metadata, not those vendor secrets. See [ICUHUB onboarding](docs/ICUHUB_SELF_SERVICE_ONBOARDING.md) and [Security model](docs/SECURITY_MODEL.md).

Report suspected vulnerabilities privately through [GitHub Security Advisories](https://github.com/project-lambda-zero/AILA/security/advisories/new), as described in [Security policy](SECURITY.md). Do not open a public issue containing exploit details, secrets, or private target data.

## Documentation

Start with the [documentation index](docs/README.md). The core design set is:

| Document | Scope |
|---|---|
| [High-level design](docs/HLD.md) | System context, components, quality attributes, and deployment view |
| [Low-level design](docs/LLD.md) | Component contracts, workflows, persistence, recovery, and extension points |
| [Data flow](docs/DATA_FLOW.md) | Chat, reasoning, ICUHUB, ingestion, task, and artifact flows |
| [Topology](docs/TOPOLOGY.md) | Network listeners, worker queues, trust zones, and egress |
| [Technical product design](docs/TECHNICAL_PRODUCT_DESIGN.md) | Users, use cases, product surfaces, requirements, and limitations |
| [Communication matrix](docs/COMMATRIX.md) | Producers, consumers, protocols, payloads, authentication, and reliability |

Operational references include [Quickstart](docs/QUICKSTART.md), [Deployment](docs/DEPLOYMENT.md), [Task queue operations](docs/TASK_QUEUE_OPS.md), and [Configuration registry](docs/CONFIG_REGISTRY.md). Extension authors should read [Module standard](docs/MODULE_STANDARD.md), [Module tutorial](docs/MODULE_TUTORIAL.md), and [Frontend module standard](docs/FRONTEND_MODULE_STANDARD.md).

## Community and license

- [Contributing](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security policy](SECURITY.md)
- [Changelog](CHANGELOG.md)

AILA is licensed under [AGPL-3.0](LICENSE). Contributions are accepted under the same terms.
