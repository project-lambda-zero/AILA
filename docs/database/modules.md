# Module-Owned Persistence

Feature modules own their domain records under `src/aila/modules/<module>/db_models/`. Platform task, workflow, event, secret, evidence, and artifact services remain shared and are described in the [platform](platform.md) and [execution](execution.md) guides.

Parent: [Database guide](README.md) and [schema overview](../DB_SCHEMA.md).

## Common reasoning-model shape

VR, malware, and forensics panel workflows use variations of the same durable reasoning shape:

- workspace, project, and target identity;
- investigation and investigation-target attachment;
- branch and ordered message history;
- typed branch outcome and sibling outcome review;
- reusable patterns;
- module-specific evidence, findings, and downstream activity.

Shared names do not make the tables interchangeable. Each module has its own models, constraints, state vocabulary, and services, and modules do not import each other's records.

## Vulnerability

The vulnerability module combines collection history with a materialized current-findings surface.

| Domain | Tables | Responsibility |
|---|---|---|
| Collection | `inventoryartifactrecord` | Successful or failed package-inventory collection by run and managed system. |
| Distribution support | `distributionprofilerecord` | OS-release matching, inventory command, package parser, and advisory strategy configuration. |
| Scoring | `scoringpolicyrecord`, `prioritizedfindingrecord` | Serialized scoring policy and run-specific scored findings. |
| Current findings | `latest_finding_records` | Latest host/package/CVE state, score, criticality, remediation metadata, KEV marker, and workflow state for primary queries. |
| Feedback and remediation | `finding_feedbacks`, `remediationrecord` | Append-only operator feedback and operator-managed remediation state. |
| Asset classification | `assettagrecord` | Operator tag values on managed systems; platform owns the tag-key vocabulary. |
| Scheduling and cache | `scheduledscanrecord`, `cacherecord` | Legacy module scan schedule and namespaced advisory/module cache. |

`latest_finding_records` and `prioritizedfindingrecord` serve different queries: the former is current state, the latter preserves a run's scored output. Platform report, workflow, task, and explanation-cache records surround these domain tables.

## Vulnerability research

| Domain | Tables | Responsibility |
|---|---|---|
| Organization | `vr_workspaces`, `vr_projects`, `vr_targets`, `vr_target_tag_index` | Thematic workspaces, one- or two-target projects, persistent target identities, and tag filtering. |
| Investigation | `vr_investigations`, `vr_investigation_targets`, `vr_investigation_branches`, `vr_investigation_messages` | Investigation state, target roles, researcher branches, and conversation/tool history. |
| Outcomes | `vr_investigation_outcomes`, `vr_outcome_reviews` | Typed branch outcomes and sibling review votes. |
| Knowledge | `vr_patterns`, `vr_cve_records` | Reusable research patterns and ingested CVE/source metadata. |
| Findings and disclosure | `vr_findings`, `vr_disclosure_submissions` | Vulnerability evidence, PoC/disclosure state, and rendered submission history. |
| Fuzzing | `vr_fuzz_campaign_proposals`, `vr_fuzz_campaigns`, `vr_fuzz_crashes`, `vr_fuzz_telemetry` | Operator-decision proposals, running campaign state, deduplicated crash triage, and time-series progress. |
| Benchmarks | `vr_eval_suite_runs`, `vr_eval_task_results` | Capability benchmark runs and per-task investigation outcomes. |

Target analysis stages, prompt pins, investigation cost, and branch state are persisted on the relevant target or investigation models. Shared cursor, task, ledger, and artifact tables do not replace these domain records.

## Malware

| Domain | Tables | Responsibility |
|---|---|---|
| Organization | `malware_workspaces`, `malware_projects`, `malware_targets`, `malware_target_tag_index` | Workspace ownership, target projects, binary/target lineage, hashes, and tag filtering. |
| Investigation | `malware_investigations`, `malware_investigation_targets`, `malware_investigation_branches`, `malware_investigation_messages` | Static-analysis investigation state, target roles, branches, messages, and steering acknowledgements. |
| Observations and outcomes | `malware_observations`, `malware_investigation_outcomes`, `malware_outcome_reviews` | Immutable/supersedable atomic facts, typed outcomes, and sibling reviews. |
| Knowledge | `malware_findings`, `malware_patterns`, `malware_families` | Typed target findings, reusable patterns, and curated family or actor clusters. |
| Playbooks | `malware_playbooks`, `malware_playbook_family_assignments` | Ordered analysis playbooks and family-trigger assignments. |

Malware persistence is deliberately scoped to static malware analysis. It does not reuse VR's CVE, disclosure, or fuzzing tables.

## Forensics

| Domain | Tables | Responsibility |
|---|---|---|
| Projects and intake | `forensics_projects`, `forensics_project_evidence` | Analyzer-system project, evidence directory, status, and hashed evidence-file inventory. |
| Normalized evidence | `forensics_artifacts`, `forensics_leads` | Extracted artifact facts and promoted scored leads with relationships. |
| Free-flow investigation | `forensics_investigations`, `forensics_agent_steps`, `forensics_answer_candidates`, `forensics_writeups` | Investigation state, executed steps, candidate answers, and final reports. |
| Panel investigation | `forensics_investigation_branches`, `forensics_investigation_messages`, `forensics_investigation_outcomes`, `forensics_outcome_reviews` | Examiner branches, messages, typed outcomes, and reviews. |
| Analyst direction | `forensics_analyst_directives`, `forensics_solid_evidence`, `forensics_finding_suppressions` | Project/investigation directives, analyst verdicts, and false-positive suppression. |
| Knowledge | `forensics_patterns` | Reusable investigation patterns. |

Raw evidence files are not stored as database blobs. Project evidence rows and platform evidence descriptors point to external content and preserve hashes and provenance.

## Pentest: agent endpoint assessments

| Domain | Tables | Responsibility |
|---|---|---|
| Targets and profiles | `pentest_targets`, `pentest_target_profiles`, `pentest_profile_validation_runs` | Endpoint identity and secret references, immutable behavior profiles, and evidence-backed readiness validation. |
| Sessions and transport | `pentest_agent_sessions`, `pentest_transport_events` | Leased session state and ordered transport evidence. Raw session secrets remain outside the session row. |
| Assessments | `pentest_assessments`, `pentest_probe_aggregates`, `pentest_attempts`, `pentest_turns` | Assessment configuration and counters, per-probe aggregates, attempts with verdict/evidence, and ordered transcripts. |
| Lifecycle and idempotency | `pentest_assessment_lifecycle`, `pentest_launch_keys` | Cancellation/retry state and team-scoped launch idempotency. |
| LiteLLM discovery | `pentest_litellm_discovery_runs`, `pentest_litellm_agents` | Sanitized discovery snapshots and allowlisted agent cards, never raw upstream management payloads. |
| Authorization and sends | `pentest_scan_authorizations`, `pentest_a2a_sends` | Versioned human approval and independently persisted A2A send/recovery state. |

An assessment, its lifecycle row, its authorization version, and its send records are distinct. A terminal assessment does not by itself prove that every external send reached a terminal state.

## Pentest: live campaigns

Live persistence is prefixed `pentest_live_` and centers on an immutable action manifest inside a fenced campaign state machine.

| Domain | Tables | Responsibility |
|---|---|---|
| Campaign execution | `pentest_live_campaigns`, `pentest_live_agent_branches`, `pentest_live_actions` | Campaign state and policy versions, planner branches, action approval/lease/state, manifest hash/body, task id, and parser/result state. |
| Assets and exploration | `pentest_live_assets`, `pentest_live_campaign_assets`, `pentest_live_asset_contributions`, `pentest_live_asset_relations`, `pentest_live_exploration_nodes`, `pentest_live_exploration_edges`, `pentest_live_coverage` | Scoped asset graph, provenance, planner exploration, and capability coverage. |
| Observations and findings | `pentest_live_observations`, `pentest_live_findings`, `pentest_live_finding_evidence` | Evidence-linked observations, finding verification/retest state, and finding-to-evidence roles. |
| Traffic and attribution | `pentest_live_traffic`, `pentest_live_connection_flows`, `pentest_live_connection_correlations` | Redacted request/response metadata, per-run network flows, and flow-to-action/asset correlation. |
| Budgets | `pentest_live_budget_counters`, `pentest_live_budget_reservations`, `pentest_live_budget_ledger` | Versioned consumption, expiring reservations, and idempotent budget mutations. |
| Scope changes | `pentest_live_scope_revisions`, `pentest_live_scope_proposals` | Immutable scope policy revisions and reviewed expansion proposals. |
| Health and guardrails | `pentest_live_target_health`, `pentest_live_target_health_history`, `pentest_live_guard_decisions` | Target-health snapshots/history and auditable guard decisions. |
| Evidence | `pentest_live_evidence_objects`, `pentest_live_evidence_links` | Content-addressed external evidence descriptors and typed subject links. |
| Wordlists | `pentest_live_wordlist_source_snapshots`, `pentest_live_wordlist_packs`, `pentest_live_wordlist_rendered_packs`, `pentest_live_wordlist_reviews`, `pentest_live_wordlist_aliases` | Source provenance, reviewed packs, immutable renderings, review history, and mutable aliases. |
| OAST | `pentest_live_oast_sessions`, `pentest_live_oast_polls`, `pentest_live_oast_correlations` | Expiring callback sessions, bounded polls, and observed interaction correlations. |
| Operator workspace | `pentest_live_worker_traces`, `pentest_live_operator_messages`, `pentest_live_workspace_notes`, `pentest_live_skills`, `pentest_live_todo_snapshots` | Worker trace, operator questions, notes, skills, and versioned planning snapshots. |
| MCP allowances | `pentest_live_mcp_allowances`, `pentest_live_mcp_calls` | Campaign-scoped approved MCP calls and their outcomes. |
| Traffic policy | `pentest_live_traffic_rewrite_rules` | Team-owned bounded traffic rewrite rules and secret handles. |
| Templates and relations | `pentest_live_categories`, `pentest_live_templates`, `pentest_live_campaign_relations` | Reusable campaign templates, categories, and campaign relationships. |
| External inventory | `pentest_live_integrations`, `pentest_live_external_assets`, `pentest_live_sync_runs` | Integration secret references, synchronized external assets, and sync-run results. |
| Search and notification | `pentest_live_search_configs`, `pentest_live_web_searches`, `pentest_live_notification_channels`, `pentest_live_notification_deliveries` | Provider secret references, planner search evidence, notification configuration, and delivery attempts. |
| Credential audit | `pentest_live_secret_uses` | Campaign/action credential-handle use and outcome without storing the secret value. |

Live network manifests require exact resolved scope bindings and a digest-pinned image. Sandbox controls and credential boundaries are described in the [security model](../SECURITY_MODEL.md#sandbox-execution).

## Hello World and template

`hello_world` has no module-owned domain table. Its seed routine records completion in the platform `seedversionrecord` table.

`_template` contains scaffold models named `template_workspaces`, `template_projects`, `template_targets`, `template_target_tag_index`, `template_investigations`, `template_investigation_targets`, `template_investigation_branches`, `template_investigation_messages`, `template_investigation_outcomes`, `template_investigation_outcome_reviews`, `template_patterns`, and `template_mcp_call_log`.

The underscore-prefixed template package is not discovered as a production module. Its simple template module does not register those records. When copying the durable scaffold, rename the module, tables, constraints, and model classes, then register and import the models through the normal bootstrap and Alembic paths.

## Adding or changing module persistence

1. Keep the model and its migration in the owning module's change set.
2. Use explicit module-prefixed table and constraint names where cross-module collisions are possible.
3. Add `TeamScopedMixin` only when the row is genuinely team-owned; use explicit owner rules for personal resources.
4. Store secret references, not decrypted values.
5. Preserve immutable history where review, replay, or audit depends on it.
6. Update the model imports in `scripts/db_init.py` and `src/aila/alembic/env.py` when adding a new production module.
7. Verify focused repository, workflow-retry, and team-isolation behavior against an isolated database.
