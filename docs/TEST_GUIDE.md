# AILA Test Guide

[Documentation index](README.md) | [Production rubric](PRODUCTION_RUBRIC.md) | [Workflow testing](WORKFLOW_GUIDE.md#testing-a-workflow)

This guide covers the declared test dependencies, real database/broker requirements, fixtures, frontend tests, and the difference between local quality commands and CI.

## Test stack

| Layer | Tools and configuration |
|---|---|
| Backend runner | pytest, with `pythonpath = ["src"]` |
| Async backend | `pytest-asyncio` is declared in the `dev` extra; `asyncio_mode = "auto"` is configured |
| HTTP | `httpx.AsyncClient` with `ASGITransport` |
| Database | Real PostgreSQL with asyncpg for runtime tests and psycopg for bootstrap/Alembic |
| Data types | Native JSONB, TSVECTOR, and pgvector in the shared database fixtures |
| Coverage | pytest-cov; the configured report threshold is currently 25 percent |
| Additional pytest tools | pytest-randomly and pytest-timeout are declared in the `dev` extra |
| Frontend | Vitest, jsdom, Testing Library, and user-event, all declared through the `test` pnpm catalog |
| Frontend scripts | Vitest also covers build-script tests such as `frontend/scripts/check-entry-bundle.test.mjs` |

Install both toolchains from the repository root:

```bash
pip install -e ".[dev]"
corepack enable
pnpm install
```

`pytest-asyncio` no longer needs a separate manual installation when the `dev` extra is installed.

## Required test infrastructure

### PostgreSQL is mandatory for shared database fixtures

The root, API, module, and storage database fixtures target `AILA_TEST_DATABASE_URL`, defaulting to a local PostgreSQL database named `aila_test`. SQLite is not a substitute for these integration fixtures.

Start development services:

```bash
make dev-up
```

Create the dedicated test database once if it does not exist. For the Compose service, for example:

```bash
docker compose -f infra/utilities/docker-compose.yml exec postgres \
  psql -U postgres -d postgres -c "CREATE DATABASE aila_test"
```

Set the test DSN when local credentials, host, port, or database name differ:

```bash
export AILA_TEST_DATABASE_URL="postgresql+asyncpg://<user>@127.0.0.1:5432/aila_test"
```

On Windows, set the same variable using the shell that launches pytest. Do not put real credentials in documentation, source, or committed environment files.

**The test bootstrap is destructive to its target database.** On its first use for a URL in a pytest process it:

1. terminates other connections to that database;
2. drops and recreates the `public` schema;
3. creates the pgvector extension if needed;
4. imports all platform and production module model packages;
5. creates the current SQLModel schema;
6. stamps the current Alembic head.

Never point `AILA_TEST_DATABASE_URL` at development, staging, production, or any database containing data to preserve. Use separate database URLs for concurrent test runs.

The bootstrap is cached per URL within a process. Function-scoped fixtures then point AILA's engine caches at the session engine and delete table rows after each test for isolation. They do not reconnect or rebuild the schema for every test.

### Redis requirements are test-specific

Redis is required for tests that exercise real ARQ submission, worker health, queue reconciliation, live SSE streams, or other broker-backed behavior. Start it with `make dev-up` and configure `AILA_PLATFORM_REDIS_URL` for those tests.

Not every backend test needs a live broker:

- the root autouse fixture replaces JWT revocation storage with an isolated in-memory denylist;
- the shared Redis pool global is reset before each test;
- many task, SSE, and health tests mock broker calls or use focused fakes;
- some live Redis tests perform their own reachability check and skip when the configured endpoint is unavailable.

A mocked unit test does not prove broker integration. For changes to enqueue, retry, cancellation, requeue, streams, or worker health, run the focused tests that exercise the real path and provide the infrastructure they declare.

## Fixture layout

| Location | Role |
|---|---|
| `tests/conftest.py` | Root PostgreSQL engine/`test_db`, Redis-pool reset, JWT revocation fake, and compatibility shims for legacy isolated SQLite unit fixtures |
| `tests/api/conftest.py` | API `test_db`, API-key/JWT fixtures, teams, async clients, and seeded API data |
| `tests/storage/conftest.py` | Storage-specific PostgreSQL URL, engine/session, and `storage_db` fixtures |
| `tests/modules/<module>/conftest.py` | Module-specific database and domain fixtures where present |
| `tests/_db_bootstrap.py` | Shared destructive schema bootstrap and Alembic stamping |

Fixtures are directory-scoped by pytest's normal `conftest.py` rules. Prefer the nearest existing fixture and add domain setup to the relevant module conftest rather than duplicating engine construction.

### `test_db`

Use `test_db` whenever application code resolves its engine through AILA's database settings. It sets `AILA_DATABASE_URL` to the test URL, clears the settings cache, installs the session engine in the database caches, and restores the previous environment after cleanup.

Do not construct a second cached engine for another URL inside such a test. That can make writes and cleanup target different databases.

### Tokens and identity

API fixtures create persisted API-key records and issue Bearer tokens through the real auth helpers. Admin and reader fixtures are available, along with team-scoped variants. Use the role/team identity required by the behavior under test instead of weakening authorization in the test.

### `async_client`

The API async-client fixture creates a fresh FastAPI app and uses `ASGITransport`, not Starlette `TestClient`.

```python
from httpx import AsyncClient


async def test_list_systems(
    async_client: AsyncClient,
    admin_token: str,
    seeded_system,
) -> None:
    response = await async_client.get(
        "/systems",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 200
    assert response.json()["data"]
```

`ASGITransport` does not run the application's lifespan by default. The fixture sets test app state explicitly. If behavior depends on lifespan startup, initialize the required dependency in the test or use a lifespan-aware harness; do not assume the plain client did it.

`async_client_with_registries` supplies config/tool registries for tests that need them. Use real registries when registry behavior is under test and narrow stubs only for unrelated dependencies.

## Running backend tests

```bash
# Default local suite, stopping at first failure
make test

# Equivalent explicit command
python -m pytest tests/ \
  --ignore=tests/test_e2e.py \
  --ignore=tests/test_e2e_live.py -x

# One file or one test
python -m pytest tests/api/test_auth.py
python -m pytest tests/api/test_auth.py::test_token_issuance

# Keyword selection
python -m pytest tests/api -k auth

# Coverage
make coverage
```

`pyproject.toml` adds `-m 'not e2e and not integration'` globally. The Make test command additionally ignores the two named E2E files. A test selected by path can still be skipped by its module guard or marker expression; read the test's declared prerequisites before diagnosing it as a product failure.

### Live and integration tests

Live tests are not routine unit tests. Depending on the file, they require:

- the configured platform database and Redis;
- registered SSH systems and reachable analyzer/target machines;
- real LLM provider configuration;
- outbound access to advisory services such as NVD, OSV, EPSS, and KEV;
- workers or other services explicitly named by the test.

```bash
# test_e2e.py has its own live-infrastructure guard
make test-e2e

# Marked live suite; explicit marker overrides the default exclusion
python -m pytest tests/test_e2e_live.py -m e2e -v

# Integration-marked selection when its external prerequisites exist
python -m pytest tests/ -m integration -v
```

These tests can make real SSH/HTTP requests, spend LLM budget, and write real records. Run them only against intentionally provisioned environments.

## Writing backend tests

### Test public behavior

A useful test would fail if a consumer-visible bug returned. Cover response bodies, domain records, authorization, retry/recovery, serialization, and error envelopes. Avoid tests that only assert a constant, object length, source text, or lack of an exception.

For routes, assert status first and then the actual envelope and persisted effects. For RBAC, parameterize roles and team scope. For workflows, exercise real state transitions and recovery rather than only inspecting a definition.

### Async tests and fixtures

With `asyncio_mode = "auto"`, async test functions and `pytest_asyncio.fixture` are supported without adding a custom event-loop fixture. An explicit `pytest.mark.asyncio` marker is still valid when it improves clarity.

Use async database scopes in async tests:

```python
from aila.storage.database import async_session_scope


async with async_session_scope() as session:
    # Perform async SQLModel work and commit explicitly.
    await session.commit()
```

Do not call synchronous `session_scope()` directly in an async test or application handler. Keep blocking operations outside the event loop or use the platform's blocking-I/O boundary where appropriate.

### Mocking

Patch a dependency where the code under test imports it, not where it was originally defined. Mock external services such as SSH, HTTP providers, and LLM APIs at a narrow boundary. Avoid replacing the behavior being tested with a mock of AILA's own implementation.

Clean up temporary state with fixtures and `tmp_path`. Do not commit raw credentials, live endpoint data, or machine-specific absolute paths in new tests.

### SSE and streaming

Test explicit stream behavior with controlled async iterators or the real Redis stream fixture required by the test. Distinguish endpoint response tests from long-lived streaming tests; reading an unbounded stream to completion is not a valid completion condition.

## Frontend Vitest tests

The shell has a substantial real unit/component suite. Tests live throughout `frontend/src/**/*.test.ts` and `frontend/src/**/*.test.tsx`, plus script tests such as `frontend/scripts/**/*.test.mjs`. They cover API clients, authentication, routing/history, workstreams, assistant-ui elements, forms, data pages, accessibility, and module-specific pages.

```bash
# All shell tests
pnpm --filter @aila/shell test

# Equivalent direct script
pnpm --filter @aila/shell run test

# Focused file
pnpm --filter @aila/shell exec vitest run src/api/icuhub.test.tsx

# Focused component test
pnpm --filter @aila/shell exec vitest run src/console/pageHistory.test.ts
```

Vitest uses its standard test discovery. DOM-dependent files declare `// @vitest-environment jsdom` where needed and use Testing Library. Tests mock browser/network boundaries with Vitest APIs and reset stubs between cases.

Frontend test rules:

- test rendered behavior, navigation, accessibility, request contracts, and error states;
- use `userEvent` for interaction where appropriate;
- do not assert that a mutation succeeded before the mocked backend confirms it;
- preserve the actual `@/` import alias and declared package dependencies;
- keep tests deterministic and independent of local storage, timers, and network left by another test.

These are Vitest/jsdom tests, not evidence of a real-browser E2E pass. Do not describe them as Playwright or cross-browser certification.

## Make, local gates, and CI are different

| Command/workflow | What it actually runs |
|---|---|
| `make check` | Ruff, honesty audit, liveness audit, liveness guard, compileall, and workspace typecheck |
| `make test` | Backend pytest excluding the two E2E files, with `-x` |
| `make coverage` | Backend pytest with coverage, excluding the two E2E files |
| `make lint-frontend` | Shell oxlint/anti-slop lint |
| `make build` or `make frontend-build` | Shell TypeScript check, Vite production build, and entry-bundle check |
| `make security-scan` | `pip-audit --strict --desc --vulnerability-service osv` and Bandit |
| Main GitHub CI backend job | Ruff, compileall, honesty, liveness, and liveness guard |
| Main GitHub CI frontend job | Frozen pnpm install, workspace typecheck, shell production build, and oxlint |
| Main GitHub CI test coverage | No pytest or Vitest step currently runs in that workflow |

CI's frontend oxlint step is `continue-on-error`; local frontend lint is still required for a clean change. `make check` does **not** run pytest, Vitest, frontend lint, the production frontend build, or security scanning. Run those separately according to the changed surface. See [Production Rubric](PRODUCTION_RUBRIC.md) for the pre-merge matrix.

## Common mistakes

1. **Pointing tests at a valuable database.** The shared bootstrap drops `public` and terminates connections.
2. **Assuming the Compose app database is the test database.** Create `aila_test` or set an explicit dedicated URL.
3. **Claiming all tests are isolated from PostgreSQL.** The shared `test_db` fixtures require real PostgreSQL.
4. **Claiming every test requires live Redis.** Many broker edges are mocked, while real queue/stream tests still need Redis.
5. **Running concurrent pytest processes on one test URL.** Schema reset and row cleanup are not cross-process isolation.
6. **Expecting ASGITransport to run lifespan.** Initialize lifespan-owned dependencies explicitly.
7. **Patching the definition site.** Patch the import used by the code under test.
8. **Using non-JSON task/workflow values in tests.** Use the same strict JSON boundary as production.
9. **Treating `make check` as the test suite.** It contains static/build-oriented gates only.
10. **Saying the frontend has no tests.** Run the real Vitest suite and focused files.
