# Contributing to AILA

Thank you for improving AILA. Contributions include code, tests, documentation, bug reports, and feature proposals. Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).

AILA is licensed under [AGPL-3.0](LICENSE). By contributing, you agree that your contribution is licensed under the same terms.

## Before you start

- Search existing issues and pull requests for related work.
- Use a [bug report](.github/ISSUE_TEMPLATE/bug_report.md) for reproducible defects and a [feature request](.github/ISSUE_TEMPLATE/feature_request.md) for proposed behavior.
- Do not include credentials, tokens, private evidence, customer data, or sensitive target details in public issues or pull requests.
- Report suspected vulnerabilities privately through [GitHub Security Advisories](https://github.com/project-lambda-zero/AILA/security/advisories/new), following [SECURITY.md](SECURITY.md). A public issue is not a private disclosure channel.

For substantial architecture or contract changes, discuss the problem and acceptance criteria in an issue before implementation.

## Development environment

Required tools:

- Python 3.11+
- Node.js 22.22.0+, Corepack, and pnpm 10.30.0+
- Docker with Compose for the supplied PostgreSQL 16/pgvector and Redis 7 development services, or equivalent host services
- An OpenAI-compatible provider for LLM-backed behavior
- Additional module-specific tools only for workflows that require them

Set up a checkout:

```bash
git clone https://github.com/project-lambda-zero/AILA.git
cd AILA
python -m venv .venv
source .venv/bin/activate        # Windows PowerShell: .venv\Scripts\Activate.ps1
pip install -e ".[dev]"
corepack enable
pnpm install
cp .env.example .env
```

Replace every placeholder needed by your work with locally generated values. Set `AILA_DATABASE_URL`, `AILA_PLATFORM_REDIS_URL`, `AILA_JWT_SECRET_KEY`, and, on first boot only, a strong `AILA_ADMIN_PASSWORD`. Remove the bootstrap password after administrator creation. Never commit `.env`.

Initialize a fresh database or migrate an existing one:

```bash
make dev-up
make db-init       # Fresh database only: create schema and stamp Alembic head
make migrate       # Existing database: apply pending migrations
```

See [Quickstart](docs/QUICKSTART.md) for service startup, optional MCP installation, worker queues, and verification URLs. See [Deployment](docs/DEPLOYMENT.md) for production-shaped deployment.

## Make a focused change

1. Cut a short-lived `feat/*` or `fix/*` branch from `dev`, or commit directly to `dev` only when that is the established maintainer workflow. Do not commit feature work directly to `main`.
2. Read the contracts and tests around the behavior you are changing.
3. Keep the change scoped. Reuse existing patterns and remove code made obsolete by a clean cutover.
4. Add or update deterministic tests for consumer-visible behavior and edge cases. Do not replace behavioral assertions with mocks that only prove wiring.
5. Update affected user or operator documentation and relative links.
6. Run focused tests first, then the applicable quality gates below.

### Architecture rules

- Platform code owns shared infrastructure and does not import module internals, except for module discovery and worker bootstrap registration.
- Modules own domain logic and never import other modules.
- Cross-boundary data uses explicit Pydantic contracts. Multi-step execution uses named workflow states.
- Database schema changes require an Alembic migration in the same commit. No ad hoc runtime DDL.
- Module-scoped configuration uses `ConfigRegistry`, not new direct `os.getenv` reads.
- Avoid compatibility shims, dead code, silent exception handling, fake managers, fabricated results, and forwarding-only abstractions.

### Python style

Use four-space indentation, type annotations on public functions, Google-style docstrings where they add contract information, and `__all__` in public modules and `__init__.py` files. Catch specific exception types. Do not commit TODO or FIXME placeholders.

### Frontend style

`frontend/` is the single `@aila/shell` SPA. All module pages and wizards live there; do not create per-module frontend packages. Register navigation in `frontend/src/console/nav.ts` and every corresponding page in `frontend/src/console/pages/registry.tsx`. Put typed API calls in `frontend/src/api/` and use TanStack Query for server state.

Use strict TypeScript, functional React components, the `@/*` alias, existing Tailwind/shadcn patterns, and Vitest for frontend tests. Declare every bare import in `frontend/package.json`, reference shared versions through pnpm catalogs, and regenerate the lockfile with `pnpm install` rather than editing it manually.

## Verification

Run checks appropriate to the changed files, plus focused tests that demonstrate the new behavior:

```bash
make check                       # Ruff, honesty, liveness, liveness guard, compile, TypeScript
make test                        # Backend tests, excluding live E2E modules
make security-scan               # pip-audit and Bandit
pnpm --filter @aila/shell run lint
pnpm --filter @aila/shell test
pnpm --filter @aila/shell run build
```

The default backend command excludes `tests/test_e2e.py` and `tests/test_e2e_live.py`; live E2E tests require their documented external systems. Some ordinary storage and API fixtures require PostgreSQL. Do not claim a live integration was exercised when a test used mocks.

For UI changes, include the pages or flows exercised and relevant accessibility checks. For worker changes, identify the queues exercised. For migrations, describe fresh-database and upgrade validation separately.

## Pull requests

Use the [pull request template](.github/PULL_REQUEST_TEMPLATE.md). Include:

- The problem, observable change, and scope.
- Linked issues using `Closes #N` where applicable.
- Exact verification performed and any checks not run.
- Migration, security, privacy, deployment, and documentation impact.
- Screenshots or recordings for visual changes, with sensitive data removed.

Use an imperative Conventional Commit subject of at most 72 characters, such as `fix(forensics): preserve evidence ordering`. Explain why in the body rather than listing the diff.

Reviewers may request changes to correctness, ownership boundaries, tests, security, accessibility, or documentation. Address the root cause rather than suppressing a check or narrowing an assertion.

## Releases

`main` represents reviewed released state and `dev` is the integration branch. Releases use the `0.6.x` line and default to a patch bump; do not change the minor or major line without explicit operator authorization.

A release updates the synchronized version sites and [CHANGELOG.md](CHANGELOG.md) together, then follows the reviewed `dev` to `main` pull request and tag process. Maintainers should follow the detailed release checklist in [.claude/CLAUDE.md](.claude/CLAUDE.md). Any schema change must include its migration in the release commit.

## Questions

Open a GitHub issue for a reproducible problem or a scoped proposal. Use the private security advisory channel instead of an issue whenever disclosure could expose a vulnerability or sensitive data.
