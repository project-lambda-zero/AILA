# MASVS L1 Audit for Android Targets

The MASVS batch dispatcher fans one prepared Android target out into one investigation per current MASVS L1 control, reconciles their terminal states, aggregates outcomes, and renders a PDF through the reporting queue. It is a batch workflow built from ordinary VR investigations, not a separate scanner or a compliance certification.

## Scope and prerequisites

The current catalog version is `1.4.2-aila`. Control count and total budget are derived from that catalog at dispatch time rather than fixed by this document. L1 coverage spans these groups:

- ARCH: security architecture and threat-model expectations.
- AUTH: authentication, session, and authorization controls.
- CODE: code quality, compiler settings, and unsafe platform features.
- CRYPTO: cryptography and key management.
- NETWORK: transport security and endpoint validation.
- PLATFORM: WebViews, IPC, exported components, and platform interaction.
- PRIVACY: personal-data handling and user privacy.
- RESILIENCE: integrity, tampering, and anti-analysis controls.
- STORAGE: sensitive-data storage and lifecycle.

Before dispatch:

1. Create the target with `kind=android_apk` and complete APK analysis.
2. Confirm the five-stage pipeline has produced `apk_overview.static_summary`: APK decode, JADX decompile, React Native extraction, unified decompiled indexing, and static-summary composition.
3. Confirm `audit_mcp` and `android_mcp` are reachable and the VR worker is running.
4. Confirm the `reporting` worker is running if a PDF is required.
5. Ensure the unified graph and semantic indexes become ready before expecting child turns. Dispatch requires the static summary; the investigation readiness gate separately prevents turns against an unfinished index.

The current dispatcher accepts only `android_apk`, not IPA, JAR, or another target kind. An IPA can use the generic mobile investigation path, but not this MASVS L1 batch endpoint.

## Dispatch from the console

Open **vulnerability research > targets**, select a ready APK, and use **operations > masvs audit**. Confirm the action, then open the created parent and child investigations from the investigations page.

The current target pane exposes dispatch only. It does not provide a dedicated MASVS progress card, per-control aggregate table, or MASVS PDF download button. Use the parent/child X-Rays for investigation status and the HTTP APIs below for aggregate and report operations. The generic confirmation dialog does not calculate a price or require a second budget-specific confirmation.

## Dispatch contract

```http
POST /vr/targets/{target_id}/masvs-audit
Authorization: Bearer <token>
```

An optional JSON body can carry `context_notes`; an empty request is valid. No per-request child budget is accepted.

| Response field | Meaning |
|---|---|
| `parent_investigation_id` | Parent with `kind=masvs_audit`; holds aggregate/report references. |
| `catalog_version` | Exact catalog snapshot used for the batch. |
| `expected_total` | Number of controls in the current L1 catalog. |
| `child_investigation_ids` | One `kind=audit` child per catalog control. |
| `enqueued_now` | IDs actually submitted in the initial bounded batch. |
| `deferred` | Created child IDs waiting for the parent reconciler to submit them. |
| `enqueue_errors` | Initial submission failures; each entry carries a child ID, control ID, and error. |
| `budget_usd` | Parent budget ceiling, currently 50 USD per expected control. |
| `masvs_status` | Parent batch state. |
| `idempotent_reuse` | Whether an existing active parent was returned. |

Each child has one Halvar primary branch and receives the target's MASVS brief. Normal setup can add the configured default siblings. Child `budget_usd` is currently **50 USD**, and the parent budget is **50 USD multiplied by the current control count**. There is no `MASVS_DEFAULT_CHILD_BUDGET_USD` setting.

### Idempotent reuse and new batches

An existing parent for the same target and current catalog is reused with HTTP 200 when its `masvs_status` is `created`, `running`, or `paused`. A fresh dispatch returns HTTP 201. A parent in another state does not block a new batch.

The initial enqueue count is bounded by `vr.masvs_audit_batch_size`, default **5**. Deferred children are intentionally created but not queued. The reconciler fills free slots up to that cap on subsequent sweeps. They are not missing work and should not be treated as enqueue errors.

If initial submission fails, the response identifies affected children in `enqueue_errors`. Correct the queue problem and retry those children through `POST /vr/investigations/{child_id}/re-enqueue` when appropriate. Re-enqueue creates a fresh run; it is not a checkpoint resume.

## Lifecycle and throttled refill

The parent reconciler runs approximately once per minute on the VR worker:

1. A `created` parent becomes `running` when any child leaves `created`.
2. Each sweep counts active children and enqueues deferred children while capacity remains.
3. Paused children still occupy a slot, so a paused batch does not continuously consume worker capacity.
4. A paused parent is excluded from refill and completion transitions until it is resumed.
5. The parent becomes `completed` when every child is `completed`, `failed`, or `abandoned`.

An all-completed batch therefore can include failed or abandoned children. Completeness means every control reached a terminal state, not that every control passed or every investigation succeeded.

## Verdict aggregation

```http
GET /vr/targets/{target_id}/masvs-audit
GET /vr/targets/{target_id}/masvs-audit?audit_id={parent_investigation_id}
```

Without `audit_id`, the newest MASVS parent for the target is selected. The aggregate selects a child's primary outcome and maps it as follows:

| Evidence | Aggregate verdict |
|---|---|
| Explicit `not_applicable` tag | `not_applicable`, with the tag rationale and zero confidence |
| Refuted verifier verdict, explicit refuted signal, or pass signal | `no_finding` |
| Quorum-confirmed direct finding | `finding` |
| Other direct finding with confidence at least 0.6 | `finding` |
| No primary outcome, non-finding primary, refuted non-pass claim, low-confidence finding, or inconclusive verifier result | `inconclusive` |

For an enum-only confidence, `high` maps to 1.0, `strong` to 0.85, `medium` to 0.6, `low` or `caveated` to 0.3, and unknown to 0.6. A child whose primary branch has not emitted an outcome remains inconclusive; the reconciler does not require a completed investigation before aggregation.

Each aggregate row includes the control, child investigation, confidence, reason, status, evidence locations, panel synthesis fields, agent summary, verifier report, and optional structured report section when those values exist. Evidence locations are derived from `affected_components` file/function pairs. They are not guaranteed verbatim source snippets.

Partial aggregates are valid. The counts and coverage values describe the current parent at read time and can change while children are running or being retried.

## Generate and download the PDF

Queue the report for a specific parent:

```http
POST /vr/targets/{target_id}/masvs-report?audit_id={parent_investigation_id}
Authorization: Bearer <token>
```

The route returns HTTP 202 and a `task_id`. Reporting does not require every child to be complete, so a partial report is possible and unresolved controls remain inconclusive.

Retrieve it through the task APIs:

```http
GET /tasks/{task_id}
GET /tasks/{task_id}/result
GET /tasks/{task_id}/artifact
```

A successful result contains `audit_id`, `target_id`, `artifact_id`, `filename`, `size_bytes`, `coverage_pct`, and `status`. The artifact response is the PDF body. Store the returned `task_id`; the report endpoint does not synchronously return PDF bytes.

The renderer includes an executive summary, coverage and verdict counts, group-by-group control subsections, available synthesis or agent text, evidence locations, and child identifiers. It prefers a populated structured `report_section`, then panel synthesis, then the raw agent summary. If none exists, it can show the catalog verification checklist.

The current report task does not call `section_writer.generate_section` for every control. A cached section is rendered when another caller has populated it; otherwise the PDF uses synthesis or raw outcome text. Do not treat report prose as independent validation of a finding or as proof that a generated PoC was executed.

## APK static audit is separate

The target operations menu also exposes **APK static audit**. That workflow uses `kind=apk_static_audit`, the current APK static-check catalog, and `apk_static_report` on the parent. Its verdict taxonomy and task based PDF route differ from MASVS L1. Do not substitute an APK static parent ID for `audit_id` on the MASVS endpoints.

## Current limitations

- MASVS dispatch is Android-only and L1-only in the current dispatcher.
- Console coverage ends at dispatch and ordinary investigation inspection; aggregate and PDF operations are API-driven.
- Partial reports are allowed and must be read as partial.
- Aggregate evidence locations do not establish that a source snippet or runtime trace was independently checked.
- A completed parent can contain failed or abandoned controls.
- Child budgets are fixed by the dispatcher, while concurrency is configurable through `vr.masvs_audit_batch_size`.

## References

- [VR overview](vr/README.md)
- [Installation and target preparation](VR_INSTALLATION_GUIDE.md)
- [Frontend surface](vr/08_FRONTEND_UX.md)
- [MASVS contracts](../src/aila/modules/vr/contracts/masvs.py)
- [Verdict mapper](../src/aila/modules/vr/masvs/verdict_mapper.py)
- [Parent reconciler](../src/aila/modules/vr/masvs/parent_reconciler.py)
- [PDF renderer](../src/aila/modules/vr/reporting/masvs_report.py)
- [VR API router](../src/aila/modules/vr/api_router.py)
