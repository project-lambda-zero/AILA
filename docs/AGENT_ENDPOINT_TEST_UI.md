# Agent Endpoint Test UI

## Scope

This specification covers Pentest > Agent Endpoint Test: endpoint selection and creation, endpoint-profile readiness, native probe configuration, launch, run history, results, attempt evidence, and conversation inspection.

The backend API and execution engines are unchanged. The work is a frontend cutover, not a second workflow or a compatibility layer.

## Design contract

- One focused, single-column page at every viewport. No split inspectors, multi-column forms, or side-by-side result panes.
- No raw JSON in the UI. This includes JSON textareas, serialized profiles, run-configuration dumps, and serialized evidence. JSON remains an API transport and download format only.
- No tables in this workflow. Endpoints, runs, attempts, profile checks, probe statistics, and conversation turns use stacked lists.
- No eyebrow text, introductory subtitle, marketing copy, or explanatory paragraphs. The page heading is `Agent Endpoint Test`.
- One primary action per stage. Routine secondary actions are visually subordinate; destructive actions remain isolated.
- Only one attempt is expanded at a time. Selection and scroll position survive polling.
- Use Carbon controls and the existing pentest visual tokens. Do not add dependencies or another component library.
- Do not use `StructuredData` or `StructuredValue` on this page: both can produce tables or multi-column layouts. Domain values use the page's stacked value-list presentation.

## Workflow

### Target

- Saved-endpoint selector with the selected endpoint's readiness.
- `New endpoint` replaces the selector with the creation form rather than adding another visible panel.
- Endpoint creation and profile editing share one implementation.
- Profile readiness is Propose -> Validate -> Activate, with the current state and next available action.
- Non-secret hints use named fields. Secret bindings use named secret references; neither accepts raw JSON.
- Validation results, assumptions, and issues are concise lists.
- Continue is unavailable until an active profile is ready.

### Checks

- Agent endpoints use the native engine directly; no irrelevant framework selector.
- Searchable, grouped, single-column native probe list with a selected count.
- Attempts, concurrency, and timeout are visible stacked fields.
- Provider seed, adaptive options, and budgets remain under Advanced only when supported.
- Validation errors appear beside their responsible fields.
- One run summary and one Run test action.

### Results

- Status, progress, detected count, and error count remain visible during polling.
- Cancel is available only for active runs. Export and Rerun use existing operations.
- Outcome filters precede a stacked attempt list.
- One expanded attempt contains Response, Scoring, Evidence, and Conversation sections.
- Prompt, response, rationale, and conversation content use bounded text regions.
- Run history is a primary list view, not a bottom table disclosure.
- Resolved configuration remains downloadable without displaying raw JSON.

## Implementation phases

1. Characterize current launch, idempotency, stage-navigation, polling, and result behavior. Extract stage components while `PentestPage` retains workflow state.
2. Consolidate target creation and `AgentEndpointOnboarding` into one endpoint/profile implementation; remove the old onboarding component and JSON parsers.
3. Implement native probe selection and field-level launch validation for agent endpoints while preserving other engine contracts during cutover.
4. Replace history, statistics, validation, attempt, evidence, and conversation tables with stacked lists. Track one expanded attempt.
5. Extend the existing section route with stage, assessment, and attempt selection. Remove obsolete styles and imports.
6. Run focused component tests, frontend typecheck/lint/build, and fixture-backed browser checks at desktop and narrow widths.

## Acceptance coverage

- Empty target list; target creation; profile absent, validating, needs-input, ready, and activation failure.
- Continue blocked until profile readiness; native probes enforced for agent targets.
- Probe search and selection; field-level run validation; successful launch and identical-retry idempotency.
- Queued, running, cancelling, cancelled with partial results, failed, and completed runs.
- Detected, not-detected, inconclusive, and error outcomes; attempt and conversation pagination.
- No serialized JSON or table role in the rendered Agent Endpoint Test workflow.
- Reload and back-navigation restore stage, run, and expanded attempt through the existing section route.
- Browser proof shows one visual column, no clipped controls, no raw JSON, and no excessive helper text.
