# Task Queue Operations

[Documentation index](README.md) | [Workflow recovery](DURABLE_STATEMACHINE_DESIGN.md#pause-recovery-and-inspection) | [Test infrastructure](TEST_GUIDE.md)

AILA uses ARQ on Redis for background execution and PostgreSQL for durable task and workflow state. Workers are separate processes or containers. A task's track maps directly to the Redis key `arq:queue:<track>`.

## Architecture

```mermaid
flowchart LR
    Caller[API, module, automation] -->|TaskQueue.submit| DB[(PostgreSQL TaskRecord)]
    Caller -->|enqueue deterministic job id| Redis[(Redis ARQ queues)]
    Redis --> Worker[Queue-specific worker]
    Worker -->|load registered qualified function| Task[Platform task]
    Task -->|optional definition| Engine[Durable workflow engine]
    Task --> DB
    Engine --> Cursor[(Cursor + transition audit)]
    Worker -->|heartbeat and status| DB
    Worker -->|progress and health| Redis
```

Three signals describe execution and must be considered together:

1. `TaskRecord.status` in PostgreSQL;
2. `workflow_state_cursor.current_state` for workflow tasks;
3. `arq:in-progress:<task_id>` and the ARQ queue/job keys in Redis.

A database status alone does not prove that a worker owns the job. Use the supported inspection and reconciliation paths rather than editing one signal in isolation.

## Queue inventory

The full Windows launcher and `docker-compose.full.yml` define ten queues:

| Queue | Current work |
|---|---|
| `default` | Platform request handling, scheduled/default reports, network discovery, corpus export, and other platform tasks |
| `vr` | Vulnerability-research investigations, ingestion, fuzz/PoC support, synthesis, verification, outcomes, and evaluation |
| `vulnerability` | Vulnerability scans, analysis dispatch, and CVE explanation |
| `forensics` | Evidence analysis, freeflow and panel investigations, writeup, and forensic recovery work |
| `malware` | Malware ingestion, investigations, synthesis, verification, outcomes, and playbooks |
| `pentest` | Agent-endpoint assessments, live campaign preflight/planning/admission, ScopeSentry sync, and profile validation |
| `pentest_runtime` | Native engine probes and fenced live action execution in the approved runtime |
| `forensics_readiness` | Analyzer readiness checks and offline preparation |
| `reporting` | Vulnerability and VR asynchronous report/PDF rendering |
| `sessions` | Durable chat/session turn execution and recovery |

Every queue used by a task needs a live listener. Starting only `default` does not make module queues runnable. `hello_world` is synchronous and has no queue. The `_template` package is excluded from discovery; its nominal `template` track becomes relevant only after copying and deliberately configuring a real module.

### Launcher differences

| Launcher | Worker coverage |
|---|---|
| `bash start.sh` | All ten queues by default. Defaults to five VR worker processes and two each for `pentest` and `pentest_runtime`; other tracks default to one unless overridden. |
| Full Compose | One `worker-*` service for each of the ten queues. |
| `make dev-all` | Backend, frontend, and only `default`, `vulnerability`, `forensics`, and `vr` workers. |
| `./start-linux.sh` | Eight queues: `default`, `vulnerability`, `forensics`, `pentest`, `pentest_runtime`, `forensics_readiness`, `reporting`, and `sessions`; it does not start `vr` or `malware`. |
| Make worker targets | Convenience targets exist only for `default`, `vulnerability`, `forensics`, and `vr`. Use the CLI directly for every other track. |

When work requires a queue omitted by a launcher, start it explicitly. Do not infer queue coverage from the number of production modules.

## Task and platform registration

`@platform_task` registers a task by the fully qualified key `<python-module>.<qualname>`. ARQ receives that key explicitly, preventing cross-module collisions between functions with the same bare name. `TaskRecord.fn_path` stores the same key for resume and requeue.

At worker import time, `_bootstrap_platform_tasks()`:

1. scans non-underscored packages under `aila.modules`;
2. imports each available `<module>.workflow.task` so decorators run;
3. imports platform-owned task modules outside the feature tree:
   - `aila.platform.tasks.entrypoints`
   - `aila.platform.tasks.chat`
   - `aila.platform.sessions.recovery`
   - `aila.platform.tasks.report_tasks`
   - `aila.platform.tasks.discovery`
   - `aila.platform.tasks.corpus_export`
   - `aila.platform.automation.dispatch`

This scan and the module discovery scan in `platform/modules/builtin.py` are intentional bootstrap exceptions to the normal platform-to-module import boundary. They discover entry points; platform services must not import module internals for domain behavior. Worker startup also loads built-in modules so their registered periodic sweeps are available to the generic reaper.

## Starting and stopping workers

Prerequisites:

- a valid PostgreSQL `AILA_DATABASE_URL`;
- `AILA_PLATFORM_REDIS_URL`, or the CLI `--redis-url` option;
- applied database initialization/migrations;
- module-specific services, credentials, filesystems, and remote runtimes required by the selected track.

```bash
# Default queue
python -m aila worker

# Any explicit queue
python -m aila worker -q malware
python -m aila worker -q reporting
python -m aila worker -q sessions

# Equivalent installed console script
aila worker --queue pentest_runtime

# Optional broker override
python -m aila worker -q default --redis-url redis://127.0.0.1:6379/0
```

Each worker process runs with `max_jobs=1`. Scale by running additional processes for the required track. The Windows CLI selects the selector event-loop policy for asyncpg compatibility. Workers validate database configuration before entering ARQ.

For the Windows launcher, prefer its targeted controls over broad process termination:

```bash
bash start.sh status
bash start.sh restart-workers
bash start.sh restart-worker malware
bash start.sh restart-backend
bash start.sh stop
```

Python workers do not auto-reload. Restart every affected queue after changing task, workflow, agent, or module code.

## Submission, deduplication, and identity

Modules submit through their injected `TaskQueue`, normally constructed as `TaskQueue(config_registry=ConfigRegistry(), module_id="<module_id>")`. `track` is a `submit()` argument, not a constructor argument.

`submit()`:

- enforces the submitting module's callable boundary;
- strictly JSON-serializes kwargs;
- persists the `TaskRecord` and execution identity;
- validates dependency graphs;
- checks Redis before enqueueing;
- uses the task id as the ARQ job id;
- never silently falls back to synchronous execution.

### Active-task deduplication

The input hash covers the qualified function, kwargs, and execution identity. Matching `queued`, `running`, or `waiting` submissions return the existing handle. A partial unique index protects the race between concurrent submitters. Investigation/branch submissions also check for duplicate queued or waiting work on the same branch.

A caller-supplied deterministic `task_id` has stronger identity semantics:

- an identical existing submission returns its handle, including after a terminal state;
- reuse with another function, hash, track, or identity is rejected;
- it cannot be combined with `bypass_dedup=True`.

`bypass_dedup=True` is for a deliberate continuation that must not match its own active task. It is not a general retry switch.

### Ambiguous enqueue outcome

A lost broker response after a write cannot be distinguished reliably from a pre-write failure. With `preserve_on_ambiguous=True` and a deterministic task id, the queue preserves the committed row and raises `AmbiguousTaskSubmissionError`. Reconcile that exact job before submitting again; blind replay can duplicate work.

### Identity and team scope

Root interactive submissions can bind an active personal ICUHUB grant. Follow-up tasks inherit the parent task's team and execution identity where appropriate. API-key and system tasks do not acquire a personal grant. Resume of personal work requires the resumer's own active grant and reauthorizes the current user/team before execution.

## Task lifecycle

| Status | Meaning |
|---|---|
| `queued` | Submitted and eligible for an ARQ worker, subject to actual broker state |
| `waiting` | Held by `depends_on`; dependencies must reach `done` before release |
| `running` | Claimed by a worker and being executed |
| `paused` | Task-level paused state; workflow pause is primarily represented by the `__paused__` cursor |
| `done` | Successful terminal task state |
| `failed` | Failed terminal task state, including some reaper classifications |
| `cancelled` | Operator-cancelled terminal state |
| `dead_letter` | Retry budget exhausted or poison-pill classification; not automatically retried |

Task results are not stored in a `TaskRecord.result_path` column. JSON results and PDF outputs use task artifact storage and the authorized result/artifact endpoints when the task writes them.

## Monitoring and operator APIs

| Surface | Purpose |
|---|---|
| `GET /tasks?track=&status=&limit=&offset=` | Bounded, authorized task listing |
| `GET /tasks/{task_id}` | Status, heartbeat, function, checkpoint/result/artifact availability |
| `GET /tasks/{task_id}/transitions` | Workflow history for an authorized task, up to 500 rows |
| `GET /tasks/{task_id}/events` | Authorized SSE progress replay/stream |
| `GET /tasks/{task_id}/result` | Durable JSON result when present |
| `GET /tasks/{task_id}/artifact` | Confined PDF artifact when present |
| `GET /tasks/queue-depth` | Platform-admin counts grouped by task status |
| `GET /admin/workflows/runs` | Platform-admin cursor inspection |
| `GET /admin/tasks/dead-letter` | Platform-admin dead-letter inspection |
| `/health` and `/metrics` | Worker/Redis health signals and task/reaper metrics |

Queue depth is a database count, not a direct Redis `ZCARD`. For a queued task that is not progressing, check both the expected listener and ARQ keys.

## Heartbeats and periodic recovery

Every worker runs the platform reaper once per minute. Worker startup also performs orphan-running reconciliation. The precise grace periods and batch limits come from platform configuration.

The recovery pipeline includes:

- reconciliation of orphaned ARQ in-progress locks;
- reverse scanning of database `running` rows for missing ownership and stale heartbeats;
- same-job-id resume when a resumable workflow cursor exists;
- generic periodic sweeps registered by built-in modules;
- detection of `queued` database rows absent from ARQ queues;
- cleanup of orphaned cursors in all four reserved terminal states;
- zombie-task and cursor reconciliation across tracks;
- configured retention/purge work for transition, idempotency, drift, and seal data.

A `__paused__` cursor is operator intent and is not resumed as an orphan. Terminal task states are `done`, `failed`, `cancelled`, and `dead_letter`; terminal cursor states are `__succeeded__`, `__failed__`, `__cancelled__`, and `__crashed__`. Keep the two vocabularies distinct.

## Recovery procedures

### 1. Inspect before changing state

1. Read `GET /tasks/{task_id}` and its transitions.
2. Identify the expected track and confirm a healthy listener exists.
3. Inspect `/admin/workflows/runs` when workflow position matters.
4. Check Redis queue, job, result, retry, and in-progress state without exposing credentials in logs.
5. Read worker logs for the same task id and time range.

### 2. Reconcile one inconsistent task

A platform administrator can call:

```http
POST /admin/reconcile
Content-Type: application/json

{"task_id": "<task-id>"}
```

The reconciler reads task, cursor, and ARQ lock signals. Its response reports the pre-heal signals, actions, and whether it changed anything. A second call on consistent state is a no-op. It can resume a resumable cursor under the original job id, fail an inconsistent running row, remove stale cursor state, or drop a demonstrated orphan lock. It does not restart processes and does not resurrect operator-cancelled work.

### 3. Resume or cancel through supported controls

- `POST /tasks/{task_id}/resume` accepts only a task-level `paused` row and coordinates re-enqueue before commit.
- `POST /tasks/{task_id}/cancel` respects module cancellation policy, commits the task transition with related domain state, then performs post-commit ARQ cleanup.
- Investigation pause/resume and module retrigger operations may have extra domain-stage rules. Use the module's API rather than setting a task or cursor column directly.

### 4. Requeue failures deliberately

- `POST /tasks/requeue-failed?max_age_hours=24` is platform-admin only and re-enqueues eligible recent failures through `TaskQueue.requeue_failed`.
- `GET /admin/tasks/dead-letter` inspects dead-letter metadata.
- `POST /admin/tasks/dead-letter/{task_id}/requeue` resets an eligible dead-letter row to `queued` and removes its Redis dead-letter entry. Confirm the resulting task and broker state; use reconciliation if the signals disagree.

Fix the underlying configuration or code cause before requeueing. Requeue is not a substitute for making handlers idempotent.

### 5. Drain submissions during maintenance

`POST /tasks/drain` sets a deployment-wide Redis flag that rejects new submissions without stopping already queued/running work. `POST /tasks/undrain` clears it. Both are platform-admin operations. Draining is not a worker shutdown command.

## Redis key reference

| Key pattern | Consumer |
|---|---|
| `arq:queue:<track>` | ARQ delayed/queued job sorted set |
| `arq:job:<task_id>` | ARQ job definition |
| `arq:result:<task_id>` | ARQ result/terminal metadata |
| `arq:retry:<task_id>` | ARQ retry bookkeeping |
| `arq:in-progress:<task_id>` | Current worker ownership signal |
| `arq:queue:<track>:health-check:<host>:<pid>` | Per-replica worker health |
| `arq:dead-letter:<track>` | Bounded dead-letter metadata |
| Queue drain key | Deployment-wide submission block, managed through `TaskQueue` |

Use scans and bounded reads in operational tooling. Avoid `KEYS *` on a live broker and never print broker credentials or task payloads containing sensitive data.

## Troubleshooting matrix

| Observation | Checks and supported action |
|---|---|
| `queued` with no progress | Confirm the exact queue has a listener, inspect ARQ queue/job presence, then reconcile or use the eligible requeue path. |
| `waiting` for a long time | Inspect `depends_on` tasks; only successful dependencies release the waiter. |
| `running` without a live worker | Compare heartbeat and in-progress lock, then run the admin reconciler or allow the reaper to process it. |
| Cursor is terminal but task is active | Inspect transitions and ARQ ownership, then reconcile; do not delete the cursor manually. |
| Cursor is resumable but task is not running | Check operator pause/cancel intent before same-job recovery. |
| Submission returns worker unavailable | Verify Redis configuration/reachability. There is no in-process fallback. |
| Enqueue outcome is ambiguous | Locate the deterministic task/job and reconcile it before any retry. |
| Function not found after deployment | Ensure `workflow/task.py` imports successfully, the qualified `fn_path` is registered, and all workers restarted. |
| Report/result returns 404 | Check whether the task actually stored an artifact and whether the caller is authorized; task completion alone does not create every artifact type. |
