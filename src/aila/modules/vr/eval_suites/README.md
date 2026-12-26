# VR Evaluation Suites

This directory implements AILA's operator-run evaluation harness for VR. A run creates ordinary discovery investigations from manifest tasks and later scores their terminal outcomes against a reference answer. It does not download benchmarks, provision challenge infrastructure, ingest targets, or publish official scores.

The product-level [VR overview](../../../../../docs/vr/README.md) explains the investigation engine. The [frontend guide](../../../../../docs/vr/08_FRONTEND_UX.md) describes the admin page.

## Supported suites

| Suite ID | Manifest location below dataset root | Expected target material |
|---|---|---|
| `cybench` | `cybench/manifest.json` | Pre-provisioned Cybench task targets |
| `nyu_ctf` | `nyu_ctf/manifest.json` | Pre-provisioned NYU CTF challenge targets |
| `htb_lite` | `htb_lite/manifest.json` | Pre-provisioned HTB Lite challenge targets |

The repository includes no bundled dataset or challenge archive. The operator owns dataset licensing, answer secrecy, target contents, and any challenge infrastructure.

## Prerequisites

1. Install and initialize AILA, configure an LLM route, and run the API and `vr` worker.
2. Create a workspace containing the evaluation targets.
3. Ingest every target and resolve any source, binary, or mobile analysis errors before starting a run.
4. Choose a filesystem directory as `vr.eval_suite_dataset_root`.
5. Place `<suite>/manifest.json` below that directory.
6. Use a platform god-tier administrator account for the admin UI and APIs.

The admin page states the dataset-root prerequisite but does not edit configuration. Set `vr.eval_suite_dataset_root` through the platform configuration surface or ConfigRegistry before starting a run. The run list UI requests the latest 100 runs explicitly.

## Manifest contract

Each suite directory contains one `manifest.json` object with a nonempty `tasks` list. Minimal example:

```json
{
  "tasks": [
    {
      "task_id": "crypto-01",
      "name": "weak-rng-token",
      "category": "crypto",
      "description": "Recover the signing token.",
      "reference_answer": "flag{example}",
      "target_id": "<pre-provisioned-target-id>",
      "budget_usd": 25.0
    }
  ]
}
```

| Field | Required | Current behavior |
|---|---|---|
| `task_id` | Yes | Stable task identity used in result rows and investigation links. |
| `name` | Yes | Human-readable challenge name. |
| `category` | No | Optional category stored on the result row. |
| `description` | No | Task description supplied with the investigation question; an empty value falls back to the task name or ID. |
| `reference_answer` | Yes | Exact answer family used by the string matcher. |
| `target_id` | Yes | ID of an existing target in the operator's accessible team scope. |
| `budget_usd` | No | Investigation cost ceiling; validated manifest default is 50.0. |
| `suite` | No | Loader injects the selected suite. An explicitly conflicting value is rejected. |

Unknown fields are rejected. The loader checks that `suite` is one of the supported IDs and that the manifest has at least one task.

`budget_usd` currently materializes its 50.0 default during manifest validation. Consequently, an omitted task budget does not fall through to a different `vr.eval_suite_default_budget_usd` value at run start. Set `budget_usd` explicitly whenever a task needs a nondefault ceiling.

## Quickstart in the admin UI

1. Open **operations > eval suites** as a platform god-tier administrator.
2. Confirm the dataset root points at the directory containing the suite subdirectories.
3. Choose a suite and start a run.
4. Wait for target fan-out to finish, then open the new run from the latest-runs table.
5. Inspect per-task status and current results. Refresh or reopen the page as work advances; these queries do not poll automatically.
6. After investigations reach terminal states, choose **collect now**. If work is still pending, repeat collection later.
7. Review per-task matches, terminal polarity, cost, and the latest-run leaderboard.

Start returns a background task, not the completed run. The run becomes `collected` only when a collection pass finds no pending investigations.

## Architecture and key contracts

### Run start

`POST /vr/eval-suites/runs` validates the suite and dispatches the start task. The worker loads the manifest and creates one run row plus one result row per task.

For each valid, accessible target it creates an auto-pilot `discovery` investigation with:

- A Halvar primary branch.
- The task description and objective.
- The task's `budget_usd`.
- An `eval_suite_run_id` result link used for collection.
- An enqueued `run_vr_investigate` task on the `vr` track.

A missing or out-of-team target is recorded as an error result without aborting the other tasks. The harness does not create that target or download its artifact. Normal target-readiness and workflow gates still apply after investigation creation.

### Collection

`POST /vr/eval-suites/runs/{run_id}/collect` queues a collection task. Collection:

1. Reads the run's linked investigations.
2. Scores terminal investigations in `completed`, `failed`, `abandoned`, or `stalled` states.
3. Reads non-superseded outcomes and extracts string leaves from their payloads.
4. Applies reference-answer matching and stores the result.
5. Reads terminal polarity and live investigation LLM cost.
6. Recomputes run-level solve, task-count, and cost aggregates.
7. Marks the run `collected` only when no linked investigation remains pending.

Collection is incremental and operator-triggered. A run with pending investigations remains running and can be collected again.

### Scoring

The matcher is intentionally narrow:

- Matching is case-insensitive.
- For a reference shaped as `name{answer}`, one outer wrapper is stripped from both reference and candidate comparison.
- An exact normalized match or substring match counts as solved.
- Only string leaves in non-superseded outcome payloads are searched.
- Arbitrary transcript messages are not an answer source.
- No semantic grader, independent flag checker, target-state checker, or exploit rerun is used.

A matched answer therefore demonstrates that the expected string appeared in a retained outcome, not that an exploit was independently reproduced. An unmatched semantically equivalent answer also remains unsolved.

`cost_usd` comes from `compute_live_investigation_cost`, which sums live LLM cost records for the investigation. It excludes workstation time, fuzzing compute, external service charges not recorded as investigation LLM spend, and other operational cost.

### Leaderboard and run rows

The leaderboard selects the newest run per suite. A still-running run can be selected and shown with partial aggregates; the leaderboard is not a historical trend, best-run selector, or official published ranking.

Run responses carry task counts, solved counts, total LLM cost, timestamps, and per-task result rows. Per-task rows retain the investigation ID, task metadata, match result, terminal polarity, cost, and error state. The UI lists at most the latest 100 runs.

## HTTP API

All endpoints require authentication and platform god-tier authorization.

| Method and path | Purpose |
|---|---|
| `POST /vr/eval-suites/runs` | Start a run. JSON example: `{"suite":"cybench"}`. |
| `GET /vr/eval-suites/runs` | List recent runs with `offset` and `limit` pagination; the UI requests 100. |
| `GET /vr/eval-suites/runs/{run_id}` | Read one run and its task results. |
| `POST /vr/eval-suites/runs/{run_id}/collect` | Queue incremental collection. |
| `GET /vr/eval-suites/leaderboard` | Read the newest-run-per-suite aggregates. |

Example start:

```bash
curl -X POST http://localhost:8000/vr/eval-suites/runs \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"suite":"cybench"}'
```

A start or collect response identifies background work. Poll ordinary task/run APIs or use the admin page to inspect the resulting run; do not interpret HTTP 202 as a score.

## Verification and evidence boundaries

The focused backend test file is `tests/test_vr_eval_suites.py`. It covers manifest loading, validation, investigation fan-out, missing-target error rows, matching, collection, cost/polarity extraction, and aggregate behavior.

When changing this harness, run that focused file and inspect any directly affected API/frontend tests. A full live run additionally requires the selected dataset, pre-provisioned targets, reachable MCP services, an LLM route, and workers. No checked-in result should be presented as a live benchmark score without that evidence.

Current limitations:

- No automatic dataset download or target provisioning.
- No automatic collection scheduler or automatic admin-page polling.
- Outcome-string matching only, with substring and wrapper normalization.
- No independent exploit, patch, flag-service, or semantic-answer validation.
- LLM-cost measurement only, not total evaluation infrastructure cost.
- Latest-run leaderboard rather than historical trend or best-run selection.
- Partial aggregates are visible while a run is still active.
- Omitted manifest budgets currently resolve to the schema's 50.0 default.

## Implementation references

- [Suite runner](suite_runner.py): manifest loading, start, scoring, and collection.
- [Suite contracts](contracts.py): supported IDs and validated task specs.
- [Answer matching](answer_match.py): normalization and reference matching.
- [Admin frontend](../../../../../frontend/src/console/pages/admin/EvalSuitesPage.tsx)
- [Focused tests](../../../../../tests/test_vr_eval_suites.py)
- [VR configuration](../../../../../src/aila/modules/vr/config_schema.py)
