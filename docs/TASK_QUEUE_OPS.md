# Task Queue Operator Guide

How to run, monitor, tune, and troubleshoot the AILA ARQ task queue.

---

## Architecture

AILA uses [ARQ](https://arq-docs.helpmanual.io/) (Async Redis Queue) for background task
execution. The architecture has three components:

```
API Server (uvicorn)              ARQ Worker (aila worker)
  |                                  |
  |  POST /analyze                   |
  |  -> TaskQueue.submit()           |
  |     -> TaskRecord (Postgres)     |
  |     -> arq:queue:vulnerability   |
  |        (Redis enqueue)           |
  |                                  |
  |                          execute_task_job()
  |                            -> mark RUNNING
  |                            -> start heartbeat
  |                            -> call module fn
  |                            -> mark DONE/FAILED
  |                                  |
  |  GET /tasks/{id}                 |
  |  -> TaskRecord (Postgres)        |
  |                                  |
  SSE /scans/{id}/progress    Redis Streams (progress)
```

**PostgreSQL** stores the durable task lifecycle (`TaskRecord` table).
**Redis** handles the job queue and progress streams.
**When Redis is unreachable**, `TaskQueue.submit()` deletes the ghost `TaskRecord` and raises `WorkerUnreachableError` (HTTP 503 through the standard envelope pipeline). There is no in-process fallback (D-19, Phase 178). Source: `src/aila/platform/tasks/queue.py:148-153, 210-222`.

---

## Starting the Worker

### Make targets (canonical)

```bash
make worker            # python -m aila worker            (queue: default)
make worker-vuln       # python -m aila worker -q vulnerability
make worker-forensics  # python -m aila worker -q forensics
make worker-vr         # python -m aila worker -q vr
```

Each `make worker-*` target depends on `dev-up` and `db-init` so the worker only starts once Postgres and Redis are up and the schema is at head.

### CLI

```bash
# Default queue
python -m aila worker

# Explicit queue track (-q or --queue)
python -m aila worker -q vulnerability
```

Source: `src/aila/cli.py:269-358`. The CLI also accepts `--redis-url` to override `AILA_PLATFORM_REDIS_URL`.

### ARQ queue tracks

`default` (PlatformModule and cross-cutting tasks), `vulnerability`, `forensics`, `forensics_readiness` (analyzer-machine readiness checks and offline tool preparation), `reporting` (VR investigation, VR MASVS, and vulnerability PDF rendering), `vr`, `malware`, `pentest` (AI assessments and live campaign admission), and `pentest_runtime` (assessment runtime and fenced live actions). One ARQ queue per track. Workers subscribe to exactly one queue.

### Asynchronous report and readiness tasks

Report rendering and forensics readiness never run inside the API process. Submit actions return `202 Accepted` with `{task_id, status: "queued"}`. The client then:

1. Polls `GET /tasks/{task_id}` until the status is terminal.
2. On success, calls `GET /tasks/{task_id}/result`, which returns a `DataEnvelope`. For PDFs, `data` is `{filename, artifact_id}`.
3. For PDFs, calls `GET /tasks/{task_id}/artifact`, which streams `application/pdf` as an attachment.

Rendering failures surface as a failed task status, not as an inline error response. Binary PDF bytes never go into Redis or the task result. PDFs are stored as files and referenced through `ReportArtifactRecord`; JSON results are stored through `ArtifactRecord`. No migration is required for these queues.

Run the workers that serve these tracks:

```bash
python -m aila worker -q reporting
python -m aila worker -q forensics_readiness
```

Submitted tasks stay queued until a worker for their track is running.

### Direct ARQ (legacy callers)

```bash
arq aila.platform.tasks.worker.WorkerSettings
```

### Worker configuration

`WorkerSettings` in `src/aila/platform/tasks/worker.py:867-890`:

| Setting | Value | Purpose |
|---------|-------|---------|
| `job_timeout` | `3600` (1 hour) | Max time per job before ARQ kills it |
| `keep_result` | `3600` (1 hour) | How long job results stay in Redis |
| `max_tries` | `3` | Max retry attempts on failure |
| `retry_jobs` | `True` | Enable ARQ retry machinery |
| `allow_abort_jobs` | `True` | Cooperative abort via `TaskCancelled` |
| `max_jobs` | `1` | One ARQ job in flight per worker process |
| `health_check_interval` | `60` | ARQ health-key refresh interval (seconds) |
| `cron_jobs` | `[cron(reaper, second=0)]` | Zombie detection runs every minute |

`max_jobs=1` applies to both direct ARQ and `python -m aila worker` launchers. Scale throughput with independent worker processes or Compose replicas; per-system scan admission remains enforced at the service layer.

---

## start.sh + pidfile interplay

`start.sh` is the canonical Windows-host launcher. It spawns each worker via PowerShell `Start-Process` and records the spawned PID in `${RUN_DIR_ABS}/${slug}.pid` via the `record_pid` helper (`start.sh:216-229`). The worker slug is `worker-<queue>-<i>`, so PID files land in `.run/worker-<queue>-<i>.pid`.

Per-queue worker count is set by `WORKER_COUNT_<UPPER_QUEUE>` env vars. Defaults in `start.sh:50-56`:

| Queue | Default count |
|-------|---------------|
| `vr` | `5` |
| `default` | `1` |
| `vulnerability` | `1` |
| `forensics` | `1` |
| `pentest` | `2` |
| `pentest_runtime` | `2` |
| `forensics_readiness` | `1` |
| `reporting` | `1` |

`bash start.sh restart-worker <queue>` (`start.sh:513-558`) calls `restart_pool`, which kills the legacy single pidfile `worker-<q>.pid` AND every indexed pidfile `worker-<q>-*.pid`, then spawns `WORKER_COUNT_<q>` fresh workers via `spawn worker-<q>-<i> -m aila worker -q <q>`.

### Recovery when a stuck worker has no pidfile

Per CLAUDE.md D-253: `restart-worker` kills via pidfile. If the pidfile is absent but a stuck worker is still alive, the restart spawns ON TOP of it. The recovery sequence is:

1. Find rogue PIDs first. On Windows, Task Manager or PowerShell:
   ```powershell
   Get-Process | Where-Object { $_.CommandLine -match 'aila worker' }
   ```
   Stop-Process each match.
2. Then run `bash start.sh restart-worker <queue>`.

Skipping step 1 spawns the new pool alongside the stuck worker; both will then race for jobs on the same queue.

---

## Task Lifecycle

A task transitions through these states:

```
QUEUED -> RUNNING -> DONE
                  -> FAILED
                  -> CANCELLED

QUEUED -> WAITING (has depends_on)
WAITING -> QUEUED (all dependencies DONE)

RUNNING -> PAUSED (checkpoint requested)

FAILED  -> QUEUED (reaper crash recovery with checkpoint)
```

### State details

| Status | Meaning | Set by |
|--------|---------|--------|
| `QUEUED` | Ready for execution | `TaskQueue.submit()` |
| `WAITING` | Blocked on dependencies | `TaskQueue.submit()` (when `depends_on` specified) |
| `RUNNING` | Worker is executing | `execute_task_job()` |
| `PAUSED` | Checkpointed, awaiting resume | Cooperative pause |
| `DONE` | Completed successfully (for a workflow-engine task: the run ended `__succeeded__`) | `execute_task_job()` |
| `FAILED` | Unhandled exception, zombie detection, or a workflow-engine run that ended `__failed__` / `__crashed__` (`error` starts `code=WORKFLOW_FAILED`) | `execute_task_job()`, the `on_job_end` hook, or reaper |
| `CANCELLED` | Cooperative cancellation via `TaskCancelled`, or a workflow-engine run that ended `__cancelled__` | Module code or the `on_job_end` hook |

A workflow-engine task reads its outcome from the `WorkflowRunRecord.status` the engine wrote when it closed the run, so the task record and the run record agree. A failed or cancelled workflow run does not release its `WAITING` dependents.

Generic task cancellation consults the control policy registered by the task's module. Modules with entity-specific lifecycle APIs can reject the generic transition and direct the operator to that API; unregistered modules retain the standard queue cancellation behavior. The task router contains no module-specific cancellation branches.

---

## Personal execution identity and ICUHUB grants

Migration 180 adds three nullable `TaskRecord` fields and one schedule field:

| Field | Meaning |
|-------|---------|
| `owner_user_id` | Immutable human owner of new personal work |
| `execution_user_id` | Human identity for the current attempt; changes only on explicit operator resume |
| `icuhub_grant_id` | Opaque active grant owned by the execution user, never a token |
| `AutomationScheduleRecord.icuhub_grant_id` | Explicit creator-owned grant selected for an integration-capable schedule |

New human-owned root work records owner and execution identity. A continuation inherits the complete parent identity and grant. Workers restore that exact grant, verify that it is still active and owned by the same user and team, and bind it only for that task scope. Re-linking the user's ICUHUB account never replaces the grant on an existing continuation. Task deduplication includes the owner, execution user, team, and grant in addition to function and arguments, so identical requests from different principals cannot collapse into one task.

Historical, API-key, and system rows keep the personal fields null. Recovery never infers a personal principal from the legacy `user_id` column. Only an explicit fresh-recovery path may recover identity from an appropriate prior personal row; otherwise the submission remains nonpersonal and has no ICUHUB tools.

Resuming paused personal work requires a real user session and an explicit `icuhub_grant_id` belonging to that resumer. The original owner remains immutable, while `execution_user_id`, current `user_id`, and `icuhub_grant_id` change to the resumer and selected grant. API-key resume cannot supply a personal identity. Resuming historical or system work does not make it personal.

Integration-capable automation schedules require the human creator to select an owned active grant. Creating such a schedule without one stores it disabled with `disable_reason=icuhub_grant_required`. At each run the scheduler revalidates the persisted grant. Permanent failures disable the schedule with `icuhub_grant_not_found`, `icuhub_grant_inactive`, or `icuhub_principal_invalid`; transient database or service failures leave it enabled for a later tick. No schedule run chooses the creator's newer current grant or falls back to a shared connection.

A failed grant check is an identity or authorization result, not a worker liveness result. Reauthorize or select the intended personal grant before retrying; do not repair it by editing tokens or credentials into task kwargs.

---

## Heartbeat Monitoring

### How it works

While a workflow task is RUNNING, `TaskRecord.heartbeat_at` is written at
attempt start (`_on_job_start`), on every committed state transition, and
every N seconds while a state handler runs:

```
heartbeat_interval_s = 30 (default, configurable)
```

The in-handler refresher is an `asyncio.Task` the workflow engine starts
alongside each state handler. It is cancelled when the handler returns,
raises, or times out.

### What to check

**Healthy task:** `heartbeat_at` is within `heartbeat_interval_s` of now.

**Stale task:** the cron zombie sweep (`reap_zombie_tasks_and_cursors`)
cancels a running task whose `heartbeat_at` is older than
`reaper_zombie_heartbeat_min` (default 10 minutes). Sub-sweep 1 below uses
`reaper_heartbeat_threshold_s` (default 86400s), or, when `heartbeat_at` is
NULL, `started_at` older than `reaper_zombie_threshold_s` (default 3300s).
This indicates the worker crashed without cleanup.

### Query for stale tasks

```sql
SELECT id, fn_module, status, heartbeat_at, started_at
FROM taskrecord
WHERE status = 'running'
  AND heartbeat_at < NOW() - INTERVAL '3300 seconds';
```

Or via the API:

```
GET /tasks?status=running
```

Then check `heartbeat_at` in the response.

---

## Reapers (every-minute cron tick)

The reaper is one ARQ cron job (`cron(reaper, second=0)` in `WorkerSettings`,
`src/aila/platform/tasks/worker.py:779`) that runs **six independent sub-sweeps
in order**. Each sub-sweep catches a different desync mode. Failures inside one
sub-sweep log and continue; the others still run.

The cron-context invocation uses a longer grace window than the boot-context
invocation because cron fires while jobs are mid-flight:

| Path | `grace_seconds` | `reap_null_heartbeat` |
|------|-----------------|------------------------|
| Cron tick (every minute) | `600` | `False` |
| Boot path (`_sweep_orphan_running_tasks` on worker start) | default `30` | `True` |

The cron path skips `heartbeat=None` tasks because a single-shot tool call
(e.g. `run_function_ranking`, one ~5 min audit-mcp HTTP request) parks the
coroutine in `await` without calling `ctx.heartbeat()`, so `heartbeat=None`
mid-flight is ambiguous. Boot is unambiguous -- `heartbeat=None` at startup
means the previous worker died before the first beat.

### Sub-sweep 1 -- `_sweep_orphan_running_tasks` (platform)

Heartbeat-based zombie detection. Marks a task FAILED when both:

1. `status == RUNNING`
2. The heartbeat is stale beyond the configured threshold. Reaper prefers
   `heartbeat_at` when present; falls back to `started_at` when it is NULL.

Thresholds (`src/aila/platform/tasks/constants.py:55-56`):

- `REAPER_ZOMBIE_THRESHOLD_S = 3300` (55 min -- applied when `heartbeat_at` is
  NULL). Sits deliberately below the `3600` s `job_timeout` so the reaper
  never races ARQ's own timeout for a still-running job.
- `REAPER_HEARTBEAT_THRESHOLD_S = 86400` (24 h -- applied when the worker is
  actively updating `heartbeat_at`).

On checkpoint presence the task is re-queued (see *Crash recovery flow* below);
without a checkpoint the task is marked FAILED with
`Worker heartbeat timeout -- task presumed dead (TASK-10 reaper)`.

### Sub-sweep 2 -- `reap_stuck_stages` (VR; migration 060)

Per-stage VR target-analysis reaper. Flips any `vr_targets.analysis_stages_json`
stage stuck in RUNNING past its per-stage timeout to `FAILED:timeout`. Stage
timeouts:

| Stage | Timeout |
|-------|---------|
| `INGESTION` (audit-mcp `index_codebase`) | 14400 s (4 h) |
| `CAPABILITY_PROFILE` | 1800 s (30 min) |
| `FUNCTION_RANKING` (GPU CSR `fuzzing_targets`) | 1800 s (30 min) |

After reap, the operator resumes via `POST /vr/targets/{id}/resume-analysis`
which fans out a fresh ARQ job per non-DONE stage. Without this sweep, a
crashed mid-stage worker would leave the target stuck in `ingesting` forever
(the firefox case that motivated migration 060).

### Sub-sweep 3 -- `sweep_orphan_crashed_cursors` (platform; commit `af9a724`)

Clears `workflow_state_cursor` rows whose `current_state = '__crashed__'`
when the underlying `TaskRecord` is absent or already terminal. Without this,
a `__crashed__` cursor persists forever and blocks re-enqueue of the same
investigation/scan. Source: `src/aila/platform/tasks/cursor_reaper.py`.

Originally a per-module sweep; moved to platform in commit `af9a724` because
`workflow_state_cursor` is a platform-owned table and the same lifecycle
applies to every module that uses `DurableStateMachine`.

### Sub-sweep 4 -- `_sweep_orphan_queued_tasks` (platform)

Detects tasks parked in QUEUED whose ARQ job has gone missing from Redis
(typically because Redis was wiped and the durable `TaskRecord` survived).
Re-enqueues so a worker can pick them up.

### Sub-sweep 5 -- `sweep_cap_exceeded_investigations` (VR)

Walks `vr_investigations` and completes any that breach a per-investigation
cap: turn count, message count, or wall-clock budget. Wall-clock is now
clocked from `coalesce(started_at, created_at)` (commit `b47dd65`), so an
investigation that sits in queue for hours doesn't insta-kill at turn 1 the
moment a worker picks it up. The cap defaults to
`VR_INVESTIGATION_WALL_CLOCK_HOURS` (6 h after the worker stamps
`started_at`).

### Sub-sweep 6 -- `sweep_orphan_active_branches` (VR)

Flips any `vr_investigation_branches` row still ACTIVE under an investigation
whose top-level `status` is already terminal (`completed`/`failed`/`cancelled`).
Without this, a branch left active under a closed investigation pins quorum
forever and blocks dispatch.

### Auxiliary -- `_reconcile_orphan_arq_locks`

Runs from the boot path of every worker (not from the cron tick). Deletes
`arq:in-progress:*` Redis keys whose `TaskRecord` is absent or terminal. This
is the third leg of the desync triangle documented in CLAUDE.md
(`TaskRecord.status` + `workflow_state_cursor.current_state` +
`arq:in-progress:<id>`). Without it, an ARQ in-progress lock from a crashed
worker prevents the next worker from picking up the same task id.

- LLM idempotency cache purge -- the worker imports `run_purge_expired_cron`
  from `aila.platform.llm.idempotency_cache` (migration 061
  `llm_idempotency_cache`) and runs it on the cron schedule. Drops expired
  entries so cache size stays bounded. Source:
  `src/aila/platform/tasks/worker.py:18` (import),
  `src/aila/platform/tasks/worker.py:320-323` (cron call site).

### Crash recovery flow

1. Worker crashes during a scan (items 0–49 processed, checkpoint saved).
2. Sub-sweep 1 detects zombie (heartbeat stale beyond threshold).
3. Reaper marks FAILED, then re-queues with `error=None` and
   `completed_at=None`.
4. Worker picks up the re-queued task and finds `checkpoint_json` on the
   `TaskRecord`.
5. The checkpoint data is passed as `resume_from` in the task kwargs.
6. The module function resumes from item 50.
7. Task completes as DONE.

---

## Redis Dependency

### Required for

- ARQ job queue (async task execution)
- Redis Streams (SSE progress events)
- `XREAD` blocking for real-time SSE consumers

### Configuration

Set Redis URL via ConfigRegistry:

```
PUT /config/platform/redis_url
{"value": "redis://localhost:6379"}
```

Or via environment variable:

```bash
export AILA_PLATFORM_REDIS_URL=redis://localhost:6379
```

### Redis-unreachable behavior (D-19)

When Redis is unreachable, `TaskQueue.submit()` deletes the ghost `TaskRecord` and raises
`WorkerUnreachableError`, surfaced as HTTP 503 through the standard envelope pipeline. The
previous in-process fallback was removed in Phase 178 (D-19) because it ran the task inside
the API process and bypassed every queue-side safety (`max_tries`, dead-letter, per-track
isolation). Source: `src/aila/platform/tasks/queue.py:148-153, 210-222`.

### Windows: Memurai

Redis does not officially support Windows. Use [Memurai](https://www.memurai.com/)
as a Redis-compatible alternative:

```bash
# Install Memurai, then:
export AILA_PLATFORM_REDIS_URL=redis://localhost:6379
```

---

## Tuning Parameters

All task queue parameters are configurable via ConfigRegistry (namespace: `platform`):

| Parameter | Default | ConfigRegistry Key | What it controls |
|-----------|---------|-------------------|-----------------|
| Heartbeat interval | 30s | `heartbeat_interval_s` | How often worker writes heartbeat |
| Zombie threshold (no heartbeat) | 3300s | `reaper_zombie_threshold_s` | How stale `started_at` may be before the reaper acts when `heartbeat_at` is NULL |
| Heartbeat threshold (with heartbeat) | 86400s | `reaper_heartbeat_threshold_s` | How stale `heartbeat_at` may be before the reaper acts when the worker is updating it |
| Job timeout | 3600s | `arq_job_timeout_s` | Max job execution time |
| Max retries | 3 | `arq_max_tries` | Retry attempts on failure |
| Result retention | 3600s | `arq_keep_result_s` | How long results stay in Redis |
| Stream max length | 1000 | `progress_stream_maxlen` | Max events per progress stream |

### How to change

Via API (requires a god-tier admin, i.e. `admin` role with no team scope):

```
PUT /config/platform/heartbeat_interval_s
{"value": "60"}
```

Via environment variable:

```bash
export AILA_PLATFORM_HEARTBEAT_INTERVAL_S=60
```

**Note:** Changes to `arq_job_timeout_s`, `arq_max_tries`, and `arq_keep_result_s` are
read from `WorkerSettings` at worker startup. To apply changes to these, restart the
ARQ worker. Other parameters (heartbeat, reaper threshold, stream maxlen) are read
at runtime via `get_task_tuning()` and take effect without restart.

### Tuning guidance

| Scenario | Adjustment |
|----------|------------|
| Long-running scans | Increase `arq_job_timeout_s` (e.g., 7200 for 2 hours) |
| Slow networks | Increase `heartbeat_interval_s` (e.g., 60s); `reaper_heartbeat_threshold_s` defaults to 24h so it already tolerates long pauses |
| Frequent transient failures | Increase `arq_max_tries` (e.g., 5) |
| High progress event volume | Increase `progress_stream_maxlen` (e.g., 5000) |
| Quick zombie detection | Decrease `reaper_zombie_threshold_s` (must stay above `arq_job_timeout_s` so the reaper never preempts a still-running job) |

---

## Troubleshooting

### Task stuck in RUNNING

1. Check `heartbeat_at` -- if stale, the worker likely crashed
2. Wait for reaper (runs every minute) or manually update:
   ```sql
   UPDATE taskrecord SET status = 'failed',
     error = 'Manual intervention -- worker presumed dead'
   WHERE id = '<task_id>';
   ```
3. If the task had a checkpoint, re-queue it:
   ```sql
   UPDATE taskrecord SET status = 'queued', error = NULL, completed_at = NULL
   WHERE id = '<task_id>' AND checkpoint_json IS NOT NULL;
   ```

### Task stuck in QUEUED

1. Verify the ARQ worker is running: check for the `aila worker` process
2. Verify Redis is reachable: `redis-cli ping` should return `PONG`
3. Check the Redis queue has the job: `redis-cli LLEN arq:queue:vulnerability`
4. If the task is QUEUED but Redis is now unreachable, Redis went down after the enqueue. The task will resume once Redis is back and a worker picks it up; there is no in-process fallback.

### Task stuck in WAITING

1. Check `depends_on_json` for the task's dependency list
2. Query the dependency tasks -- all must be DONE for this task to advance to QUEUED
3. If a dependency is FAILED, this task will remain in WAITING indefinitely

### Redis connection errors

1. Check `platform.redis_url` via `GET /config`
2. Verify Redis/Memurai is running: `redis-cli -u <url> ping`
3. If Redis is unreachable, new `TaskQueue.submit()` calls raise `WorkerUnreachableError` (HTTP 503) -- the ghost `TaskRecord` is deleted before the call returns. Existing queued jobs in Redis resume once Redis is back and a worker reconnects.

### Worker keeps crashing

1. Check worker logs for stack traces
2. Common causes: module import errors, missing dependencies, DB connection issues
3. Increase `arq_max_tries` for transient failures
4. For persistent crashes, fix the underlying issue -- retries will not help

---

## Redis Key Reference

| Key Pattern | Type | Purpose |
|-------------|------|---------|
| `arq:queue:{track}` | List | ARQ job queue for a track |
| `task:{task_id}:progress` | Stream | Progress events for a task |
| `scan:{run_id}:progress` | Stream | Progress events for a scan run |
| `arq:result:{task_id}` | String | ARQ job result (temporary) |

---

## Dead-letter queue

Tasks that exhaust `max_tries` retries or are explicitly dead-lettered land in the
dead-letter store. Two admin endpoints (both require the `admin` role) drive recovery:

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/admin/tasks/dead-letter` | GET | List dead-lettered tasks |
| `/admin/tasks/dead-letter/{task_id}/requeue` | POST | Requeue a task back to its original track |

Source: `src/aila/api/routers/admin_dead_letter.py:159-204`.


*Source: `src/aila/platform/tasks/worker.py`, `src/aila/platform/tasks/queue.py`, `src/aila/platform/tasks/constants.py`*
*Last updated: 2026-12-08*
