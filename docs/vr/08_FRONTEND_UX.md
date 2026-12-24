# VR Frontend UX

The console exposes VR through module pages, intake/upload wizards, investigation X-Ray, and the administrative evaluation page. Styling uses Tailwind 4 utilities and shadcn-style components together with the console's global CSS. This guide documents the implemented controls and their boundaries; the backend remains authoritative.

## Navigation and page inventory

The VR rail contains:

| Page | Current surface |
|---|---|
| `workspaces` | Create workspaces and drill into related targets and investigations. |
| `targets` | List, search, inspect, edit, analyze, refresh, and delete targets; open target-specific audit operations. |
| `investigations` | List investigations and open X-Ray for a selected investigation. |
| `cves` | Inspect CVE registry records and open the N-day reproduction project form. |
| `findings` | Inspect and enrich findings, manage triage workflow actions, and open disclosure tracks. |
| `patterns` | Browse workspace-scoped reusable research patterns with their validation status. |
| `disclosures` | Review disclosure tracks and operator-managed submission state. |
| `fuzz-campaigns` | Inspect campaign configuration, telemetry, crashes, and campaign operations. |
| `fuzz-proposals` | Review pending proposals, accept or reject them, prepare accepted harnesses, and optionally auto-launch. |

The wizard registry adds **new investigation** (`vr-intake`) and **upload target** (`vr-upload`). Selecting **reproduce** on a CVE opens `vr:new-project`, which binds vulnerable and optional patched targets to a workspace and managed analysis systems.

Targets support source, binary, mobile, capture, kernel, hypervisor, CVE, and patch-diff descriptors. The upload surface sends binary-like files to the target upload route, APKs to the single-shot APK route, and descriptor-only kinds as JSON.

## Target detail

The target pane shows identity, descriptor metadata, analysis state, stage progress, and available result domains. The operations menu includes applicable analysis and audit actions:

- Analyze or retry staged target analysis.
- Re-analyze or re-rank completed work where applicable.
- Refresh source-derived artifacts.
- Dispatch MASVS L1 for a prepared Android APK.
- Dispatch the separate APK static audit.
- Run source SAST for a source target.
- Edit or delete through their guarded workflows.

The MASVS action confirms and posts the dispatch request. It does not render a dedicated per-control progress card or report download. Use the created investigations for progress and the MASVS aggregate/task APIs for report output.

The N-day project form requires a managed analysis system. A dedicated PoC system is optional; the backend falls back to the analysis system when resolving PoC execution. Selecting no PoC executor does not prevent project creation, but runtime verification can be skipped.

## Investigation X-Ray

X-Ray is the analysis and operator-review surface for one investigation. It has five layouts:

| Layout | Views |
|---|---|
| `overview` | Transcript plus brief, records, engine, and activity drawers. |
| `records` | Shared ledger, ledger detail, hypotheses, and hypothesis detail. |
| `graphs` | The discovery-gated dispatch phase graph. |
| `oracle` | Oracle requests, dispatch, MCP calls, and detail views. |
| `finding` | Finding, reachability, PoC, and crash views. |

### Live state and operator controls

The header shows status, terminal polarity, budget, elapsed time, and configured persona panel. Operators can:

- Send steering messages to the investigation.
- Pause and resume the run.
- Verify, reset, or re-enqueue through confirmation-gated actions.
- Mark a favorite, generate a narrative, and export a JSON report.
- Inspect branches and their status, turns, tool calls, cost, and role.
- Review outcomes and record votes or decisions.
- Apply ledger decisions where the exposed workflow permits them.

Reset and re-enqueue can clear prior run state. They are not checkpoint resume controls. The narrative is a separate `investigation_narrative` artifact; it does not replace the panel summary or claim-verifier report.

The JSON export is a point-in-time snapshot of the investigation, messages, ledger, and dispatch graph. It is not a PDF and does not recreate the execution environment. Investigation PDF download uses the task/artifact API rather than an X-Ray report button.

### Polling and SSE

When the investigation is active, messages, dispatch state, ledger entries, and MCP calls poll every 8 seconds; outcomes poll every 10 seconds. Finding detail, PoC drafts, and reachability checks add their own queries. A selected finding's PoC poll runs every 5 seconds for up to 180 seconds, then stops locally even if the worker continues.

Global SSE invalidation supplements these queries so relevant views can refresh after events. It does not reconstruct a continuous event history after a disconnected client. Polling remains the recovery path, and manually reopening or refreshing a view can be necessary after background changes.

### Finding and PoC surface

The finding layout links stored finding fields, reachability observations, PoC metadata, and crash evidence. **Draft PoC** is available for an investigation-linked finding. It queues a background writer, shows the selected language and stored code, and reports generation or polling errors. It does not claim that generated code compiled or reproduced a crash.

Severity is displayed only when supported by finding data. It is not inferred from the finding workflow status. Unknown severity remains unknown rather than being presented as low risk.

## Fuzzing UI

Campaign detail exposes configuration and launch state, target/workstation identity, telemetry, corpus and crash information, and available stop or triage operations. Crash entries retain stack-hash deduplication and triage history.

Proposal review is the authorization boundary for harness preparation and remote launch. Acceptance can write and build supplied files over SSH and create or auto-launch a campaign. Rejection requires a reason. The UI does not imply that every engine enum has a launcher or telemetry scraper; the current matrices are in the [toolchain guide](../VR_MODULE_TOOLCHAIN.md).

The current frontend has no crash-to-finding promotion button. Durable findings come from reviewed investigation outcomes.

## Evaluation admin UI

The **operations > eval suites** admin page is restricted to platform god-tier administrators. It can:

- Start Cybench, NYU CTF, and HTB Lite runs.
- List the latest 100 runs and open their task-result grids.
- Trigger **collect now** for a selected run.
- Show latest-run leaderboard aggregates.

The page does not provision targets, download datasets, or ingest challenge files. Its queries do not automatically poll, so refresh or reopen the page after background work advances. Collection is operator-triggered, and a still-running run can appear in the leaderboard with partial aggregates. Full scoring and cost limitations are in the [evaluation README](../../src/aila/modules/vr/eval_suites/README.md).

## Current UI limitations

- X-Ray is not a terminal, source-tree browser, or decompiler editor. Use MCP views and exported evidence for inspection.
- There is no X-Ray investigation PDF button; queue and download PDFs through task APIs.
- MASVS aggregate and MASVS PDF controls are not present on the current target pane.
- PoC polling stops after 180 seconds even when server-side drafting continues.
- Evaluation results require manual page refresh; they are not a live-updating benchmark monitor.
- Frontend status is not independent proof of exploitability, runtime reproduction, or external disclosure submission.

## References

- [VR overview](README.md)
- [MASVS audit](../MASVS_AUDIT.md)
- [Installation and operations](../VR_INSTALLATION_GUIDE.md)
- [Evaluation harness](../../src/aila/modules/vr/eval_suites/README.md)
- [Console navigation](../../frontend/src/console/nav.ts)
- [Page registry](../../frontend/src/console/pages/registry.tsx)
- [X-Ray layout](../../frontend/src/console/pages/xray/layout.ts)
- [X-Ray implementation](../../frontend/src/console/pages/XRayPage.tsx)
- [Target detail](../../frontend/src/console/pages/VRTargetDetail.tsx)
- [Evaluation admin page](../../frontend/src/console/pages/admin/EvalSuitesPage.tsx)
