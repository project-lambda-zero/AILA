# Vulnerability Research

The Vulnerability Research (VR) module runs source and binary investigations, coordinates a persona panel, and turns reviewed outcomes into findings, follow-up investigations, fuzz proposals, disclosure drafts, and reports. It is an offensive-research surface for systems the operator is authorized to assess. It is separate from vulnerability management, malware analysis, forensics, and live penetration testing.

## Current capabilities

| Area | Implemented behavior |
|---|---|
| Workspaces | Group related targets and scope reusable knowledge. The console drills down from workspace to target to investigation. |
| Targets | Accept Git, ICUHUB, or uploaded source archives; uploaded binaries and mobile packages; and descriptor-driven CVE, patch-diff, capture, and crash inputs. Backend ingestion stores MCP handles privately. |
| Investigations | Support discovery, audit, variant-hunt, triage, and N-day work. Each has one primary target, optional secondary target references, a cost budget, and one or more branches. |
| Reasoning panel | Runs Halvar as the primary researcher, with Maddie and Renzo as the default critic and implementer siblings. Configuration and pinned prompt rosters can select other registered voices. |
| Outcomes | Use typed outcomes and sibling review before downstream dispatch. Synthesis produces a panel verdict; a separate claim verifier can confirm, refute, or leave claims inconclusive. |
| Findings | A dispatched `direct_finding` creates a durable finding linked to its source investigation and target. Findings carry evidence references, classification, PoC data, workflow state, and disclosure metadata. |
| Fuzzing | Store campaigns and telemetry, prepare accepted harness proposals over SSH, launch supported remote fuzzers, ingest crashes, deduplicate by stack hash, and record triage history. |
| Proof of concept | Draft Python or C PoCs with the writer agent. A separate SSH runner can compile, execute, and reliability-test submitted PoCs under a required isolation layer. |
| Android audits | Ingest APKs into a unified decompiled-source index, run per-control MASVS L1 batches, and run the separate APK static-check batch. |
| Reporting | Generate long-form narratives, investigation PDFs, MASVS PDFs, and a point-in-time X-Ray JSON export. PDF rendering runs on the `reporting` worker. |
| Evaluation | Run pre-provisioned targets through Cybench, NYU CTF, or HTB Lite manifest-driven measurement runs and collect answer-match, polarity, and LLM-cost results. |

## Prerequisites and quickstart

Complete the [VR installation and operations guide](../VR_INSTALLATION_GUIDE.md). Source investigations require a reachable `audit_mcp`; binary investigations require REA and normally `reverser_belt`; APK work also requires `android_mcp`. All investigation work requires a configured LLM route, PostgreSQL, Redis, and a running `vr` worker. PDF downloads also require a `reporting` worker.

1. Create a workspace from **vulnerability research > workspaces**.
2. Open **targets > new**, select the target kind, and supply its descriptor or upload. For an N-day project, open a CVE row and choose **reproduce** to bind vulnerable and optional patched targets plus managed analysis systems.
3. Wait for target analysis to reach `ready`. Before agent turns, the investigation readiness gate also checks a bound binary artifact or, for a bound source/APK index, graph and semantic-index readiness.
4. Open the VR **new investigation** wizard, choose the target and investigation kind, set the question and budget, and launch. The canonical execution surfaces are the console and `POST /vr/investigations`; the module's validation-only chat capability does not create projects or start investigations.
5. Open the investigation's X-Ray. Review turns, discoveries, dispatch state, MCP calls, and findings. Use steering messages and pause/resume controls when needed.
6. Review outcomes before treating them as findings. Use **draft PoC** on a linked finding when a draft is needed, and queue a PDF through the reporting API when a formal artifact is needed.

## Object and execution model

```mermaid
flowchart LR
    W[Workspace] --> T[Target]
    T --> I[Investigation]
    P[Optional N-day project] --> T
    P --> PT[Optional patched target]
    I --> B[Persona branches]
    B --> H[Discovery-gated dispatch hub]
    H --> O[Reviewed typed outcome]
    O --> F[Finding]
    O --> V[Variant or sub-investigation]
    O --> FP[Fuzz proposal]
    O --> K[Knowledge or pattern record]
    F --> D[PoC draft and disclosure draft]
    I --> R[Narrative or PDF report]
```

- A **workspace** is the thematic and knowledge-scoping boundary above targets.
- A **project** is the N-day execution binding. It names the vulnerable target, optional patched target, analysis workstation, and optional dedicated PoC workstation. Ordinary investigations do not require a project.
- An **investigation** binds one primary target and optional secondary target references. Branches belong to that investigation; variant hunts and sub-investigations are separate investigations linked by `parent_investigation_id`.
- A **target** has a kind, operator descriptor, analysis state, per-stage records, and private MCP handles. Operators do not supply binary IDs, index IDs, or staging paths as agent arguments.
- An **outcome** is the reviewable result of a branch. Dispatch can create a finding, store knowledge, create a fuzz proposal, or spawn a bounded child investigation. `assessment_report` is terminal and has no downstream dispatch; an operator can explicitly promote one to `direct_finding`.
- A **finding** starts the shared finding workflow at `new`, then follows the console's triage transitions, including VR-specific `vr.false_positive` and `vr.accepted_risk` states.

## Personas and verification

| Voice | Role | Default panel status |
|---|---|---|
| Halvar | Researcher | Primary branch |
| Maddie | Critic | Default sibling |
| Renzo | Implementer | Default sibling |
| Noor | Researcher | Alternative voice, not spawned by the default trio |
| Yuki | Critic | Alternative voice, not spawned by the default trio |
| Wei | Implementer | Alternative voice, not spawned by the default trio |

`vr.core_persona_siblings` controls the fallback sibling list. A pinned prompt-bundle roster can replace it, and ratified specialist requests can add specialist branches. Persona roles select the `vulnerability_research.researcher`, `.critic`, or `.implementer` LLM task type; an unassigned voice falls back to `vulnerability_research.audit`.

Terminal branch outcomes go through sibling review and quorum evaluation. Once panel synthesis is available, the claim verifier extracts claims, performs bounded evidence probes, and persists a verifier report. Verification is not equivalent to dynamic exploitation: a confirmed source claim can still lack a working or reliably reproduced PoC.

## Discovery-gated dispatch workflow

`run_vr_investigate` executes `VR_INVESTIGATE_HUB`: setup, dispatch, one selected phase, back to dispatch, then emit. Recon has priority 110. Confirmed PoC development has priority 100, exploit composition 96, filter-bypass synthesis 92, specialized audits 50, kind-scoped baseline audits 10, and the terminal hunt 0. Each branch visits a phase at most once. Branch capability and the phase's server allowlist further restrict execution.

| Phase or group | Activation rule |
|---|---|
| `recon` | Unconditional first phase. Uses `audit_mcp`, `rea`, and `reverser_belt` subject to target availability. |
| `source_audit`, `taint_analysis`, `dependency_audit` | Primary target is `source_repo`. These baseline phases do not require a discovery. |
| `injection_audit`, `deserialization_audit`, `auth_bypass_audit`, `concurrency_audit`, `protocol_state_audit` | Source target plus a shared-ledger discovery whose claim, rationale, or kill criterion names the corresponding vulnerability class. |
| `memory_safety_audit` | Source or binary-like target plus a matching memory-safety discovery. |
| `kernel_driver_audit` | Binary-like target plus a matching kernel or driver discovery. |
| `compiler_hardening_audit`, `sandbox_escape_audit`, `crypto_audit`, `side_channel_audit`, `variant_hunt`, `patch_diff_audit` | Source or binary-like target. These are kind-scoped rather than keyword-gated. |
| `binary_audit` | `native_binary`, `jar`, `dotnet_assembly`, `kernel_image`, `kernel_module`, or `hypervisor_image`. |
| `mobile_audit` | `android_apk` or `ipa`, using `android_mcp` and `audit_mcp`. |
| `fuzz_targeting` | Source or binary-like target. It can produce a proposal; it does not launch a fuzzer without operator acceptance. |
| `filter_bypass_synthesis` | Advisory discovery exists, excluding payloads marked `source=recon_hypothesis`. |
| `exploit_primitive_composition`, `poc_development` | A quorum-confirmed discovery exists, excluding recon-hypothesis markers. These phases expose `poc_runner` in addition to analysis servers. |
| `continued_hunt` | Unconditional catch-all after higher-priority eligible phases. It is entered once and can resume across job boundaries until investigation limits terminate the run. |

When no unvisited phase qualifies, the hub creates an idempotent replan request. A ratified replan relaxes confirmed-trust and specialized-keyword gates for one routing pass. Aged, unresolved requests follow the platform's stalled-investigation path.

## Targets, fuzzing, PoCs, and reports

Target ingestion is staged and idempotent. Source and ordinary binary targets use ingestion, capability-profile, and function-ranking stages as applicable. APKs use APK decode, JADX decompile, React Native extraction, unified decompiled-source indexing, and an in-repo static summary. Inapplicable stages are marked done-skipped so the target can reach `ready`. **Retry analysis** resets failed stages while preserving completed work; **refresh source** rebuilds source-dependent artifacts.

A `campaign_launch` outcome creates a pending fuzz proposal, not a running campaign. Accepting a proposal can write and build its harness, install seeds and a dictionary, create the campaign, and auto-launch it on a managed Linux workstation. The launcher supports AFL++, AFL++ QEMU, libFuzzer, honggfuzz, Fuzzilli V8, and V8 d8 sandbox replay. The separate reporter currently scrapes Fuzzilli, AFL++, and libFuzzer. Other engine IDs in the data contract do not imply launcher or reporter support. Crash registration is deduplicated and heuristically triaged; the current API has no crash-to-finding promotion action.

PoC drafting and PoC execution are distinct. **Draft PoC** invokes the writer and stores code on the finding. A dispatched finding that already contains `poc_code` also triggers best-effort compile/run verification when a project workstation and local target binary are available. Execution refuses to run unless Firejail or `unshare` plus `setpriv` is available. A generated or compile-checked script is not proof of exploitability.

Investigation and MASVS PDF requests return a task ID. Poll the task, read its result for the filename and artifact ID, then download the task artifact. X-Ray's **export report (json)** is a local snapshot of investigation, messages, ledger, and dispatch state; it does not recreate an execution environment.

## Current boundaries

- Binary tools operate on server-injected local paths. Remote REA or reverser-belt deployments must share access to those exact artifacts.
- Fuzzers never run inside the AILA API or worker process. Telemetry and crash ingestion depend on workstation-side integration.
- Disclosure tracks render and manage operator-reviewed submissions. They do not automatically contact vendors or publish advisories.
- The MASVS console currently exposes dispatch, while aggregate and PDF operations use their HTTP APIs. See [MASVS audit](../MASVS_AUDIT.md).
- Benchmark scoring is reference-answer matching over non-superseded outcome strings, not independent exploit validation or an official benchmark result. See the [evaluation README](../../src/aila/modules/vr/eval_suites/README.md).
- UI refresh and export limitations are listed in the [frontend guide](08_FRONTEND_UX.md).

## Deeper references

- [Installation and operations](../VR_INSTALLATION_GUIDE.md)
- [Actual toolchain and support boundaries](../VR_MODULE_TOOLCHAIN.md)
- [Binary reverse-engineering MCP layer](02_BINARY_RE_MCP.md)
- [Frontend UX](08_FRONTEND_UX.md)
- [MASVS audit](../MASVS_AUDIT.md)
- [Evaluation harness](../../src/aila/modules/vr/eval_suites/README.md)
- [Dispatch definition](../../src/aila/modules/vr/workflow/definitions_hub.py)
- [Outcome dispatcher](../../src/aila/modules/vr/agents/outcome_dispatcher.py)
