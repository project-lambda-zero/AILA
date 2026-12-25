# Forensics module

## Purpose and scope

The forensics module is a project-scoped, artifact-first DFIR workbench. AILA connects to a registered **analyzer machine** over SSH, discovers evidence in a directory on that machine, runs forensic collectors, normalizes results into artifacts, and supports free-flow or panel investigations.

It supports disk images, memory dumps, packet captures, logs, binaries discovered during analysis, and loose filesystem trees. The primary evidence path is remote: the backend and workers issue OS-aware commands to the analyzer and persist normalized results, provenance, investigation steps, answers, and write-ups in AILA.

The operator interface is part of the shared `@aila/shell` console. There is no separate forensics frontend package.

## Current capabilities

- Linux and Windows analyzer projects using a platform-managed SSH system and an absolute evidence directory.
- `disk_evidence` projects with evidence-gated full analysis.
- `raw_directory` projects with intake-only enumeration followed by direct free-flow investigation of loose files, mounted root filesystems, exports, or log sets.
- Disk, memory, network, log, and binary-analysis collection lanes.
- Free-flow question-driven investigations and a baseline three-examiner panel with sibling outcome review.
- Analyzer readiness checks, including tool installation attempts when enabled by the readiness service.
- Persistent evidence, normalized artifacts, promoted leads, answers, directives, solid evidence, finding suppressions, panel records, and Markdown write-ups.
- Retrieval of authorized evidence files and selected carved or derived artifacts through project-scoped API operations.

## Prerequisites

1. A migrated PostgreSQL database, Redis, the FastAPI backend, and workers for both forensics queues.
2. A configured LLM provider for free-flow reasoning, panel reasoning, and LLM-generated write-ups.
3. A platform **Managed System** for the analyzer, with working SSH credentials and host-key verification configuration. The system's team must match the caller's team scope.
4. An analyzer machine and SSH account authorized to read the evidence and run the required tools. The evidence directory must exist and be readable by that account.
5. The collector dependencies required by the selected evidence types, such as Dissect, Volatility 3, tshark, Zeek, Ghidra, YARA, strings/FLOSS/capa, registry tooling, and carving utilities. Readiness reports their actual availability rather than assuming they are installed.
6. Sufficient analyzer and AILA storage for temporary command output, retrieved files, decompilation products, and reports.

## Quickstart in the project UI

1. Start the backend, console, and workers:

   ```bash
   uvicorn aila.api.app:app --host 0.0.0.0 --port 8000 --loop asyncio
   pnpm dev
   python -m aila worker -q forensics
   python -m aila worker -q forensics_readiness
   ```

2. Open **dfir > projects** and start the intake wizard.
3. Configure the project name, managed analyzer, analyzer OS, evidence directory, and project kind. The wizard then runs readiness and asks for confirmation.
4. A successful readiness check on a newly created project marks it ready and automatically queues raw-directory intake or full analysis, unless an analysis task is already active. Readiness results are stored as task JSON artifacts for the UI to poll.
5. Open the project row to enter its project-detail window. Use **readiness check** to recheck the analyzer. **full analysis** is available only for `disk_evidence`; it is rejected for `raw_directory` projects.
6. Start an investigation from the project with a question and either free-flow or panel mode. The investigation drill-down exposes steps and, for panel runs, branches, messages, drafts, and votes.
7. Review project tabs for evidence, artifacts, leads, investigations, answers, write-ups, timeline, occurrences, directives, solid evidence, findings, suppressions, network analysis, and registry analysis.

The main API operations are `POST /forensics/projects`, `POST /forensics/projects/{id}/readiness-check`, `POST /forensics/projects/{id}/full-analysis`, and `POST /forensics/projects/{id}/investigate`. All require authentication and project ownership checks.

## Evidence intake and workflow modes

### Intake

Intake scans the analyzer's evidence directory with Linux- or Windows-appropriate commands, classifies each file, and upserts `ProjectEvidenceRecord` rows by project and path. Classification covers disk images, memory dumps, pcaps, extracted directories, logs, container dumps, firmware, text, raw files, archives, and unknown files.

SHA-256 is computed on the analyzer only for files at or below `forensics.intake_hash_max_bytes`. Larger files retain a null digest with `deferred_over_cap`; failed hash attempts record `failed`. A missing digest therefore does not mean that intake did not run. Unchanged files with a stored digest are not re-hashed.

For full analysis, intake also publishes discovered evidence types to the project evidence ledger. Lane conditions read that ledger, so unsupported or absent evidence classes do not trigger their collectors.

### `disk_evidence` full analysis

```mermaid
flowchart LR
    A[Remote evidence directory] --> B[Intake and classification]
    B --> C{Evidence ledger}
    C --> D[Disk lane]
    C --> E[Memory lane]
    C --> F[Network lane]
    C --> G[Log lane]
    C --> H[Binary lane]
    D --> I[Deep analysis]
    E --> I
    F --> I
    G --> I
    H --> I
    I --> J[Lead promotion]
    J --> K[Resolution]
    K --> L[Markdown write-up]
```

| Lane | Activation evidence | Current role |
| --- | --- | --- |
| Disk | `disk_image` | Dissect-based host and filesystem queries, OS-aware artifact extraction, persistence and execution evidence, and sample discovery. |
| Memory | `memory_dump` | Volatility-based process, network, execution, filesystem, and malicious-memory analysis, plus memory enrichment. |
| Network | `pcap` | tshark and Zeek protocol, flow, DNS, HTTP, TLS, file, and anomaly analysis, including selected carved-file outputs. |
| Log | `log_file` | Log collection and normalization into queryable artifact records. |
| Binary | `disk_image` | Static capa/FLOSS/strings analysis of samples surfaced from disk evidence; later deep-analysis stages can add Ghidra products. |

Collection is incremental. Existing successful collection keys are skipped on later runs, while failure rows do not permanently block a later success. Per-file failures are emitted and persisted rather than being presented as successful collection. Deep analysis, promotion, resolution, and write-up generation form the deterministic tail after the evidence-gated lanes.

### `raw_directory`

Raw-directory analysis runs intake and then succeeds without collection, deep analysis, promotion, or a full-analysis write-up. A free-flow investigator can inspect the persisted evidence listing, read files directly from the analyzer, query artifacts produced by that investigation, and generate its own write-up.

`POST /projects/{id}/fetch-raw` retrieves a selected raw evidence file or zips a selected directory on the analyzer. Disk-evidence retrieval uses the separate dissect-based retrieval operation.

### Free-flow investigations

Free-flow mode answers a specific question using the analyzer tools and existing project artifacts. Its durable workflow is `freeflow -> promotion -> writeup -> response_emit`. Reruns create a new investigation linked to the parent and carry prior findings forward as hypotheses to verify, not as ground truth.

## Analyzer and SSH tool surface

Most forensic tool runners execute through the platform `SSHService` on the project's analyzer. `artifact_query` reads AILA's normalized PostgreSQL artifacts instead. The module also declares the shared `registry.systems` and `ssh.command` tools.

| Tool key | Purpose |
| --- | --- |
| `forensics.evidence_intake` | Remote scan, classification, and hashing operations. |
| `forensics.artifact_query` | List, inspect, and search normalized artifacts. |
| `forensics.dissect_runner` | Disk-image target information, filesystem access, queries, and timelines. |
| `forensics.volatility_runner` | Volatility 3 memory plugins and OS-specific memory analysis. |
| `forensics.tshark_runner` | Packet, protocol, stream, object, credential, and anomaly extraction. |
| `forensics.zeek_runner` | Zeek logs, connection behavior, TLS metadata, files, notices, and custom analysis. |
| `forensics.strings_runner` | Strings, FLOSS, and capa static inspection. |
| `forensics.script_executor` | SFTP upload and execution of policy-checked analyst Python scripts. |
| `forensics.ghidra_runner` | Headless Ghidra analysis, function listing, and decompilation on the analyzer. |
| `forensics.yara_runner` | YARA compilation and scanning. |
| `forensics.registry_viewer` | Windows Registry inspection and artifact extraction. |
| `forensics.carving_runner` | binwalk, foremost, and bulk-extractor carving operations. |
| `forensics.dd_runner` | Disk or partition imaging, byte extraction, boot records, slicing, and layout inspection. |

Large command output can be redirected to a remote temporary file and downloaded over SFTP to avoid SSH channel buffering limits. Temporary-file cleanup is best effort and must be considered when choosing the analyzer account and host.

## Three-examiner panel

Panel mode creates a lead examiner, critic, and corroboration examiner:

| Persona | Baseline responsibility |
| --- | --- |
| Halvar | Lead examiner who builds the answer from primary evidence. |
| Maddie | Critic who falsifies weak claims and demands proof. |
| Renzo | Corroboration examiner who independently verifies the evidence chain. |

Additional specialists can be spawned through the platform's on-demand specialist path; they are not part of the baseline panel.

`ForensicsPanelResearcher` subclasses the shared `AgentTurnRunnerBase`, which owns idempotent LLM turns, decision absorption, messages, branch persistence, outcome submission, and sibling-review quorum. Forensics supplies its own project/evidence prompt context, panel setup, action dispatcher, outcome persistence, and finalization. It does not have a separate forensics-only turn-runner implementation.

`PanelActionDispatcher` handles `script_execute`, `tool_run`, and `artifact_query`. It resolves the analyzer from the project's managed system for every action and records each result transactionally as both an `AgentStepRecord` and a branch message. The first submitted answer becomes a draft for sibling votes. An approved outcome is dispatched into the investigation's final answer, an answer candidate, and investigation-derived artifacts; repeated dispatch is a no-op.

Finalization waits until no branch is active or paused. It records completed, failed, or exhausted settlement with an explicit reason where appropriate. When steps exist, it queues the separate panel write-up workflow, which reloads durable steps and outcomes and reuses the ordinary promotion and write-up states. Duplicate write-up enqueue attempts return successfully when a write-up already exists.

## Queues and background work

| ARQ track | Work assigned |
| --- | --- |
| `forensics` | Full analysis, raw-directory intake, free-flow investigations and reruns, panel investigations, recovery submission, and panel write-up generation. |
| `forensics_readiness` | Analyzer and evidence-directory readiness checks, tool probes and installation attempts, readiness result persistence, and automatic follow-on analysis submission. |

There is no separate panel-writeup queue. Both panel investigation and its write-up task run on `forensics`; only readiness runs on `forensics_readiness`. Periodic sweeps reconcile stuck investigations, orphan branches, and panels whose branches have all stopped.

## Artifacts, write-ups, and persistence

`ArtifactRecord` stores normalized JSON with artifact family and type, source tool, source evidence, optional source investigation, and lead score. Collector-produced and investigator-produced artifacts remain distinguishable through provenance filters. Promotion creates lead records, while findings are derived from suspicious artifact records and connected to the platform finding-workflow state. Answers retain a primary artifact and corroboration references.

`WriteUpRecord` stores Markdown content, methodology, and referenced artifact ids. Write-up generation uses investigation steps, answer provenance, observables, hypotheses, rejected hypotheses, and the available artifact inventory. If artifact inventory loading fails, the methodology records that limitation; if the LLM is disabled, no successful write-up is fabricated.

The project API lists write-ups and provides both a single `.md` download and a combined project Markdown bundle. Raw evidence, carved network files, and other retrievable content use their project-scoped retrieval endpoints rather than being embedded in artifact JSON.

PostgreSQL also stores projects and evidence, investigations and steps, answers, directives, solid evidence, suppressions, patterns, and panel branches/messages/outcomes/reviews. Redis and platform task/cursor records coordinate execution; they are not the forensic system of record.

## Authorization and handling requirements

- Use only analyzer systems, credentials, evidence, and retrieval operations that you are authorized to access. API authentication and team ownership checks do not establish legal authorization or evidence-handling authority.
- Preserve original evidence and work from copies where possible. Record hashes and provenance, and account for files whose intake hash was deferred or failed.
- Use a dedicated, isolated analyzer with least-privilege SSH access. Agent-directed commands, uploaded scripts, Ghidra jobs, carving, imaging, and tool installation can consume resources or modify analyzer state.
- The script AST policy is a pre-execution guard, **not a security sandbox**. SSH permissions, host isolation, and operator authorization remain the containment boundary.
- Readiness can attempt online package installation and then offline bundle installation for missing tools. This changes the analyzer. Approve that behavior for the host before running readiness, and review required versus optional tool failures.
- Treat retrieved files and generated extractor or analysis output as potentially hostile. Apply the same controls used for the original evidence.
- Review generated answers and write-ups against their cited artifacts. Confidence text and panel approval do not replace evidentiary validation.

## Verification

Run focused tests for the changed path:

```bash
python -m pytest \
  tests/test_forensics_hub.py \
  tests/test_forensics_script_guard.py \
  tests/modules/forensics/test_evidence_classifier.py \
  tests/modules/forensics/test_panel_researcher.py \
  tests/modules/forensics/test_panel_finalize.py \
  tests/modules/forensics/test_panel_task_registration.py \
  tests/api/test_forensics_panel_mode.py \
  tests/api/test_forensics_readiness_evidence_dir.py
python -m compileall -q src/aila/modules/forensics
python -m ruff check src/aila/modules/forensics
```

For an authorized analyzer, also verify SSH host-key checking, evidence-directory readability, required tool readiness, queue progress, one evidence-gated lane, and write-up download. Do not run installation or imaging checks against a production evidence host without explicit approval.

## Implementation references

- [Module registration and queues](../../src/aila/modules/forensics/module.py)
- [Project and evidence contracts](../../src/aila/modules/forensics/contracts/project.py)
- [Project API](../../src/aila/modules/forensics/api_router.py)
- [Workflow dispatcher and modes](../../src/aila/modules/forensics/workflow/definitions.py)
- [Evidence-gated lanes](../../src/aila/modules/forensics/workflow/definitions_hub.py)
- [Intake](../../src/aila/modules/forensics/workflow/states/intake.py)
- [Collection orchestration](../../src/aila/modules/forensics/workflow/states/collection.py)
- [SSH tool catalog](../../src/aila/modules/forensics/tool_catalog.py)
- [Panel researcher](../../src/aila/modules/forensics/agents/panel_researcher.py)
- [Panel action dispatcher](../../src/aila/modules/forensics/agents/panel_actions.py)
- [Panel finalization](../../src/aila/modules/forensics/workflow/panel/finalize.py)
- [Panel write-up task](../../src/aila/modules/forensics/workflow/panel/writeup.py)
- [Write-up builder](../../src/aila/modules/forensics/reporting/writeup_builder.py)
- [Persistence models](../../src/aila/modules/forensics/db_models/)
- [Project UI](../../frontend/src/console/pages/forensics/ForensicsProjectPage.tsx)
- [Static malware module](../../src/aila/modules/malware/README.md)
