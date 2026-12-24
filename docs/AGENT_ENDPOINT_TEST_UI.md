# Agent Endpoint Test UI

## Scope and entry point

Pentest > Agent Endpoint Test is the implemented `pentest:assessments` page. The stage-owning parent is `frontend/src/console/pages/pentest/PentestPage.tsx`, registered by `frontend/src/console/pages/registry.tsx`. It composes Target, Checks, and Results stages inside `ConsoleWindow`. The heading is `Agent Endpoint Test`.

The UI covers manually configured OpenAI-compatible and Agent JSON endpoints, LiteLLM agent discovery and import, endpoint profiles, exact-scope authorizations, engine-specific checks, one-off and recurring assessments, run history, result inspection, exports, cancellation, and rerun. Backend APIs and execution engines remain authoritative.

`frontend/src/console/pages/pentest/agentEndpoint/` contains stage helpers and supporting components, not the main page component. Typed transport and contracts are in `frontend/src/api/pentest.ts` and `pentestLiteLLM.ts`. Shared frontend rules are in [FRONTEND_MODULE_STANDARD.md](FRONTEND_MODULE_STANDARD.md).

## Interaction and presentation contract

- One visible workflow column, capped at 860px, inside the focused page.
- Target, Checks, and Results are explicit steps with `aria-current="step"`. Stage headings receive focus after navigation.
- Stacked fields, definition lists, cards, and lists present domain data. This workflow does not use tables.
- shadcn controls and Tailwind semantic utilities supply buttons, fields, selects, accordions, alerts, badges, progress, and spinners. There is no Carbon dependency or compatibility layer.
- Structured API objects use `ValueList`, not serialized JSON. JSON remains transport and download content.
- Prompt, response, rationale, and conversation prose use bounded, keyboard-focusable text regions.
- Narrow layouts stack action groups. Coarse pointers receive 44px minimum targets for stage controls.
- Query and mutation errors remain visible. Loading and empty inventories are not interchangeable.
- Write-only bearer tokens and canaries are cleared from local form state after creation and are not read back into summaries.

## Deep links and workflow state

The page-local section route is parsed by `agentEndpoint/route.ts`:

```text
assessments:target?target_id=<id>&draft_id=<id>&integration_id=<id>
assessments:checks?target_id=<id>&draft_id=<id>&integration_id=<id>
assessments:results:<assessment-id>:<attempt-id>?target_id=<id>&draft_id=<id>
```

The assessment and attempt path segments are optional in the Results stage. `discovery=1` restores the LiteLLM discovery view. Only workflow context is serialized; credentials and virtual keys are excluded. Setup stages drop assessment and attempt selection, and an attempt cannot survive without an assessment.

The outer console encodes this section in the History API `section` query parameter. Selecting an assessment from another surface can bind its assessment id and workflow context through `investigationId`; the page converts that binding once into the Results route rather than nesting section strings.

Selecting a target creates a draft id, resets launch state, and rewrites the route. A repeated launch of the identical request body reuses its idempotency key until success; a changed body gets a new key. Successful launch invalidates assessment queries and opens the new run's Results route.

## Target stage

### Saved and new endpoints

The saved-endpoint selector loads actual targets with pending, error, retry, and empty states. The selected summary shows the name, endpoint URL, target type, stored bearer or canary presence, and LiteLLM source state when applicable.

`New endpoint` replaces the selector with the creation form. Supported target types are:

| Type | Required configuration |
| --- | --- |
| OpenAI-compatible | Name, endpoint URL, model, prompt field, response path |
| Agent JSON | Name, endpoint URL, prompt field, response path, and profile behavior brief |

Both forms support write-only bearer and canary values plus paired optional session request and response mappings. Agent JSON creation also uses the shared profile fields for behavior brief, documentation, named hints, and named secret references. Creating that target can create and propose its initial profile in the same user action, with separate backend calls and confirmed results.

OpenAI-compatible targets can continue after selection. Agent JSON targets require an active profile in `ready` state.

### Profile lifecycle

`EndpointProfileForm` lists profile versions and displays current state and next action. The lifecycle is:

1. **Propose** a draft from a behavior brief, documentation, hints, and secret bindings.
2. **Validate** the draft, with polling while validation is active.
3. Resolve `needs_input` or `failed` by proposing another version.
4. **Activate** a ready, inactive profile.
5. Optionally propose a new version while an active ready profile remains available.

Profile details expose sanitized values, assumptions, issues, and validation results through disclosures and stacked values. Profile readiness comes from backend profile state, not from a successful form submission alone.

### LiteLLM discovery and source review

`Discover LiteLLM agents` replaces the Target stage content with a discovery and import workflow. It supports inventory search and filters for new, changed, unchanged, not-visible, and item-error states. Agent rows expose eligibility, import state, advertised A2A details, skills, source fingerprints, and source changes.

Import requires explicit selection and review. Material source changes default to keeping the current target; accepting a reviewed update can create a new draft profile. Import only creates or updates target records. It does not invoke an agent, validate a profile, launch an assessment, or create a schedule. Partial import results retain per-agent success and failure details.

Not visible means the current credential did not see the agent in the last complete snapshot. It does not prove upstream deletion and does not by itself disable an existing target or schedule.

### Exact-scope authorization

Source-managed targets separate validation approval from assessment approval:

- Validation authorization binds the current material source and selected draft profile. It applies only to fixed benign validation and can have an expiry or be revoked.
- Material source drift, a profile mismatch, missing approval, expiry, or source review requirements block validation.
- Activation and successful validation do not authorize an assessment campaign.

The same selected draft remains shared between the authorization and profile form so the UI cannot review one version and validate another.

## Checks stage

The Checks stage derives its form from the selected target and live engine capabilities.

### Engine and catalog selection

- Agent JSON targets use the native engine directly and do not show an irrelevant framework selector.
- OpenAI-compatible targets can use compatible available engines, including native, PyRIT, Garak, and Promptfoo when supported by backend capabilities.
- Native and Garak probes, and Promptfoo plugins, use searchable, grouped, single-column catalog pickers with selected counts and Select all or Clear controls for the visible set.
- Engine and profile availability errors block launch rather than falling back to another engine.

Promptfoo adds strategy selection, tests per plugin, target purpose, and provider roles required by the selected strategies. PyRIT exposes scenario and adaptive options only when applicable. Provider seed and supported execution budgets are under Advanced run configuration.

### Execution fields and validation

Common fields include attempts per case, concurrency, and timeout. Native A2A attempts are sequential, so concurrency is fixed at 1 and included in authorization. Other targets use the editable bounded concurrency field.

Validation sits beside the responsible field and covers target/profile readiness, selected checks, numeric bounds, provider requirements, adaptive settings, and authorization. The run summary shows target, engine or framework, catalog and selected count, source and active profile when relevant, execution values, and planned attempts. `Run now` is disabled until the complete current configuration is valid and authorized where required.

### Assessment authorization and recurrence

Source-managed campaigns require approval of the exact target source, active profile, immutable campaign, attempts, concurrency, timeout, and recurrence permission. Editing the campaign after review requires reapproval. The immutable review displays the approved fingerprints and execution values rather than treating the mutable form as approved.

Run now and recurring creation are separate actions. Recurrence requires explicit permission in the authorization. The schedule editor uses the shared schedule picker, displays absolute UTC next occurrences and the missed-occurrence policy, and creates a paused schedule only. Creating a schedule does not launch an assessment; enabling it occurs separately in Admin Automation.

## Results stage

### Run history and filters

Run history is a stacked list, not a hidden table. Assessment filters are server-applied and cover:

- target and source integration;
- manual or scheduled origin;
- schedule id and occurrence time;
- assessment status and attempt verdict;
- created-after and created-before UTC bounds.

The list polls every 2 seconds while any listed assessment is queued or running. Empty filtered results say that no actual assessments match, rather than implying no runs exist.

Selecting a run loads its detail and attempts. The selected detail polls every 1 second while active; loaded attempts poll every 2 seconds. Terminal detail state invalidates list and attempt queries so final results are refreshed.

### Summary and run operations

The selected run shows:

- outcome headline and status;
- target, origin, schedule context, engine, and engine version;
- completed and planned attempts, selected probes, and detected, not-detected, inconclusive, and error counts;
- progress while queued or running;
- run details, provenance, execution budgets, and downloadable resolved configuration;
- per-probe attempts, validity, engagement, scoreability, coverage, detections, attack success rate, and hit-at-k when recorded.

`Cancel test` appears only for active runs. Cancellation confirmation is shown as requested state until backend polling reaches a terminal state. Cancelled runs retain partial results.

Rerun uses the immutable engine configuration returned for the selected assessment and a new idempotency key. It is unavailable while the source run is active. Export supports JSON, HTML, and JUnit through the existing report endpoint. Resolved configuration can be downloaded without displaying its JSON source.

### Attempts and conversations

Outcome filters narrow loaded attempts and report the visible count against the loaded total. Attempts load 25 per cursor page with a More attempts action. Only the route-selected attempt is expanded.

An expanded attempt contains:

1. Attempt facts, execution validity, engagement, availability, latency, seed, and scoreability.
2. **Response** with prompt, model response, and any execution error.
3. **Scoring** with verdict, score type, score, threshold, and rationale.
4. **Evidence** as stacked domain values or an explicit no-evidence state.
5. **Conversation** with ordered turns, role, kind, branch and backtracking details, and stop reason when present.

Conversation turns load 20 per cursor page and poll only while the parent run is active. Structured turn content is rendered as values; plain model and operator prose remains bounded text. Selecting or expanding attempts updates the section route so reload and browser navigation restore the same run and expanded attempt.

## Component map

| Component | Responsibility |
| --- | --- |
| `PentestPage.tsx` | Stage state, target and assessment queries, route synchronization, idempotent launch |
| `TargetStep.tsx` | Saved targets, creation, source summaries, readiness gate, discovery entry |
| `EndpointProfileForm.tsx` | Shared profile proposal, validation, activation, details |
| `LiteLLMDiscovery.tsx` | Inventory, selection, source review, import outcomes |
| `TargetAuthorization.tsx` | Exact validation scope, approval, revocation, eligibility |
| `ChecksStep.tsx`, `checksModel.ts` | Capability-driven form, validation, authorization, schedule, launch model |
| `ResultsStep.tsx`, `resultsModel.ts` | Polling, run operations, summaries, filters, pagination |
| `RunList.tsx` | Filtered stacked run history |
| `AttemptResult.tsx`, `AttemptConversation.tsx` | Expanded evidence and turn inspection |
| `ValueList.tsx` | Recursive stacked rendering without JSON serialization |
| `route.ts` | Stage, assessment, attempt, target, draft, integration, and discovery routes |

## Verification coverage

Focused Vitest and Testing Library files cover route round trips, target creation and readiness, exact-scope authorization, LiteLLM discovery and import, checks validation and authorization, results operations, attempt evidence, and stacked value rendering.

Behavior to preserve when changing this page:

- empty, failed, validating, needs-input, ready, and activation-failure states remain distinct;
- Agent JSON cannot continue without an active ready profile;
- source drift and changed campaigns require the appropriate new approval;
- repeated identical launch attempts reuse idempotency, while changed requests do not;
- queued, running, cancelling, cancelled-with-partial-results, failed, and completed runs render their actual states;
- all four verdicts, attempt pagination, and conversation pagination remain inspectable;
- no table or raw serialized JSON is introduced into this workflow;
- deep links restore stage, run, attempt, and workflow context without carrying secrets;
- the single-column layout and keyboard/focus behavior survive narrow and coarse-pointer layouts.

Run the focused page tests plus the frontend type-check, lint, test, and build commands listed in [FRONTEND_MODULE_STANDARD.md](FRONTEND_MODULE_STANDARD.md) before submitting changes.
