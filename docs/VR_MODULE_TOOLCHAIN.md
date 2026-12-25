# VR Module Toolchain

This is the toolchain AILA's VR module currently invokes. It is not a list of recommended research software or a promise that every named engine has an adapter. Installation and shared-path requirements are in the [installation guide](VR_INSTALLATION_GUIDE.md).

## Runtime map

| Component | Transport and default | Current responsibility |
|---|---|---|
| `audit_mcp` | HTTP, `127.0.0.1:18822` | Git clone, source indexing, source graph and semantic queries, source reads, and verifier probes |
| `android_mcp` | HTTP, `127.0.0.1:18823` | APK decode, JADX and React Native extraction, and Android analysis actions |
| `rea` | MCP stdio, default `rea mcp` | Core binary open, decompile, disassembly, cross-references, call graphs, segments, strings, and bytes |
| `reverser_belt` | MCP stdio, default `python -m reverser_belt_mcp.server` | Binary capability, crypto, dataflow, emulation, SMT, diffing, YARA, mutation, and patching tools exposed by the live server |
| Knowledge service | In-process platform service | Scoped retrieval and storage for findings, patterns, audit memos, and related research artifacts |
| `poc_runner` | Module tool over SSH | Compile, run, reliability-test, and clean up Python or C PoCs on a managed workstation |
| Patch differ | Module tool using `reverser_belt` | Function and binary diff operations |
| Crash triage and advisory builder | Module tools | Normalize crash information and render advisory content |
| Reporting | ARQ `reporting` track | LLM-assisted investigation prose and ReportLab PDF artifacts |
| Evaluation | ARQ `vr` track | Manifest-driven investigation fan-out and reference-answer scoring |

The agent tool executor has a server allowlist, and each dispatch phase applies a narrower allowlist. For example, source phases use `audit_mcp`, binary phases use REA and reverser-belt, mobile phases use `android_mcp` plus `audit_mcp`, and confirmed exploit phases can add `poc_runner`. A server being registered does not make every action available in every phase.

The authoritative binary tool list is the server's live MCP `tools/list`, not a hard-coded count. See the [binary MCP guide](vr/02_BINARY_RE_MCP.md).

## Target ingestion

### Source and binary pipeline

Source repositories use audit-mcp clone/index operations. Uploaded archives and authorized ICUHUB sources are staged under `vr.source_staging_dir` and indexed from the same absolute path visible to audit-mcp. Binary kinds open an absolute local artifact through REA and store the resulting `target_path` handle.

After ingestion, one enrichment job sequences capability-profile construction and function ranking. The target's stage records carry state, attempts, timestamps, and errors. Inapplicable stages are completed as skipped. Completed stages are not repeated by resume; failed stages can be reset through the target's retry operation.

### Android APK pipeline

| Stage | Implementation |
|---|---|
| `apk_decode` | `android_mcp.apktool_decode` produces manifest, resource, and smali output. |
| `jadx_decompile` | `android_mcp.jadx_decompile` produces Java source. |
| `react_native_extract` | `android_mcp.react_native_extract` recovers supported React Native content. |
| `index_decompiled` | Builds a unified staging tree and calls `audit_mcp.index_codebase` over available Java, React Native, and decoded content. |
| `static_summary` | AILA parses the decoded manifest and directly analyzes signing, native libraries, and components. It does not call MobSF. |

The three extraction stages run sequentially to avoid competing heavy JVM processes. Indexing and static-summary construction then run in parallel. Heavy static-summary JSON is written under `vr.target_artifact_dir`; target records retain bounded references and digest metadata.

Before an investigation turn, the readiness gate requires target `analysis_state=ready`. A bound binary-like artifact must be present. A bound source or APK audit-mcp index must have both graph and semantic indexes ready. Missing handles and probe defects fail open so the tool dispatcher remains the final source of call errors.

## audit-mcp integration behavior

The platform adapters normalize upstream responses before they enter reasoning state:

- `read_function` reads the body from `content`, with `body` or `text` as alternatives. The upstream `source` field is a provider label, not source code.
- `search_functions` can contain null file locations. Its specialized renderer preserves available function metadata rather than manufacturing a location.
- `semantic_search` and `find_related` return code chunks with file path, line range, and content, not necessarily whole functions.
- `read_lines` is a middleware-provided virtual tool. It resolves the index root and reads a bounded file slice from disk; no upstream `read_lines` endpoint is required.
- Constant and bitfield searches can be incomplete for an index. Agents are directed to source search or exact file reads when those surfaces do not answer a query.

Observable previews use the shared **32 KiB** `MAX_OBS_DUMP_CHARS` ceiling. Specialized read, search, chunk, decompile, and disassembly renderers use the same budget or smaller per-item slices. The full raw response remains in the message store for operator inspection; the 32 KiB value is not a raw-response storage limit.

The HTTP service supports bounded per-tool concurrency and timeouts. Operators can inspect `GET /runtime`, then tune `AUDIT_MCP_THREAD_POOL_LIMIT`, `AUDIT_MCP_TOOL_CAP_<TOOLNAME>`, `AUDIT_MCP_TIMEOUT_<TOOLNAME>`, and `AUDIT_MCP_SEMBLE_BUILD_TIMEOUT_S` when measurements show a bottleneck.

## Fuzzing support matrix

Fuzzing has three separate contracts: campaign metadata, a remote launcher, and a telemetry/crash reporter. Support must be present at every required layer.

| Engine or mode | Remote launcher | Reporter scraper | Required inputs or boundary |
|---|---|---|---|
| AFL++ | Yes | Yes | `target_binary`, `seed_dir`; `afl-fuzz` on the workstation |
| AFL++ QEMU | Yes | Use AFL-compatible output handling | Same as AFL++, launched in QEMU mode |
| libFuzzer | Yes | Yes | `target_binary`; optional seed and dictionary paths |
| honggfuzz | Yes | No bundled scraper | `target_binary`, `seed_dir`; external reporting integration required |
| Fuzzilli V8 | Yes | Yes | `fuzzilli_path`, `profile`, `v8_path` |
| V8 d8 sandbox replay | Yes | No bundled scraper | `d8_path`, `poc_path`; this is single-PoC replay, not coverage fuzzing |
| Jazzer, cargo-fuzz, Go fuzz, Atheris | Not implemented by the current launcher | No bundled scraper | Enum identifiers exist, but launch currently returns an unsupported-engine error |

The launcher prepares `~/.aila/fuzz/<campaign_id>/`, starts the remote process under `nohup`, and records its PID and corpus/crash paths. It does not run the engine in an AILA process. Stop signals the recorded process and marks the campaign aborted only after a clean stop condition.

The reporter runs on the workstation and sends campaign patches and crash posts over authenticated HTTP. It persists a local seen set, while the backend deduplicates crashes by `(campaign_id, stack_hash)`. Metric updates create telemetry points. Coverage changes can post feedback to the source investigation, and `vr.fuzz_crash_spawn_child` can opt into child investigations for security-relevant crashes. That option is off by default.

Crash triage is heuristic classification plus an append-only operator triage chain. It does not prove exploitability, and the current HTTP surface does not provide crash-to-finding promotion. Durable vulnerability findings originate through reviewed investigation outcomes.

## Fuzz proposal acceptance

A `campaign_launch` outcome creates a pending proposal. Acceptance is the operator authorization boundary. Unless `skip_prepare` is selected, the preparer uses SSH to:

1. Create the proposal workdir.
2. Write the supplied harness source.
3. Run its constrained build command.
4. Write seed-corpus entries and an optional dictionary.
5. Create the campaign and optionally auto-launch it.

The operator can override the engine, strategy, duration, workstation, and JSON configuration. Model-authored build commands are restricted to one invocation of an allowlisted build tool; shell chaining, substitution, redirection, and path-based tool selection are rejected.

## PoC drafting and execution

### Drafting

`POST /vr/findings/{finding_id}/draft-poc` queues the VR writer. It reads the same investigation fact collector used by PDF reporting and stores Python or C code, language, and draft metadata on the finding. A refuted verifier report skips drafting and records a skip reason. Repeated calls replace the previous draft.

Draft generation is not compilation or dynamic proof. X-Ray displays stored code and the vulnerable/patched counters when they exist; absence of a PoC or an execution result is shown as absence.

### Runner actions

| Action | Current behavior |
|---|---|
| `compile_poc` | Uploads into a fresh `/tmp/aila_vr/run_<id>` directory. Python is staged directly; C is compiled with GCC, ASan, UBSan, debug data, and frame pointers. |
| `run_poc` | Executes the confined PoC against a confined local target path, with timeout and memory limits, capturing exit status, output tails, crash signals, and ASan indicators. |
| `verify_reliability` | Repeats the run and reports `crashes/total`. |
| `cleanup_workspace` | Removes only the per-run scratch directory. Age and total-size pruning also run during compilation. |

Execution fails closed unless Firejail or `unshare` plus `setpriv` is available. PoC paths are confined below `/tmp/aila_vr`; target binaries must be below `/tmp/aila_vr_targets` or `/tmp/aila_vr`. The runner does not treat a bare `ulimit` wrapper as a sandbox.

When a dispatched direct finding includes `poc_code`, outcome dispatch performs best-effort compile/run verification. A crash can stamp ASan output, a crash signature, and reliability onto the finding. When no local target binary is resolvable, a successfully compiled network/web PoC is marked compile-only rather than executed. Compile failure, clean execution, missing workstation, or missing target binary records feedback or a skip reason without undoing the already-committed finding.

## Findings, disclosures, and reports

A dispatched `direct_finding` creates the finding and initial workflow row, links it to the investigation, and mirrors reusable knowledge on a best-effort basis. Operators enrich CVSS, CWE, crash, function, evidence, and disclosure fields through the findings page. Variant orders create bounded child investigations; campaign outcomes create proposals; configuration deltas remain proposed rather than auto-applied.

Disclosure tracks validate required fields and render operator-editable submission bodies. Submission and publication statuses are operator-managed records, not evidence that AILA contacted an external program.

Investigation PDFs and MASVS PDFs run asynchronously on the `reporting` queue and are stored as task artifacts. Investigation reporting can draft an in-memory PoC for the PDF when none exists; that generated script is not execution evidence. The X-Ray JSON export contains a point-in-time snapshot and is not a replay contract.

## Explicit non-capabilities

- No IDA headless service, `ida-headless` URL, `re_analytics` server, or port 18821 is part of the current runtime.
- No in-process AFL++, libFuzzer, Fuzzilli, or honggfuzz execution occurs in AILA.
- No generic automatic harness runner exists for every engine named by the data contract.
- No source-only finding is automatically a working exploit, and no LLM-written PoC is automatically reliable.
- No bundled dataset downloader, target provisioner, or official benchmark publication pipeline exists in the evaluation harness.

## References

- [VR overview](vr/README.md)
- [Installation and operations](VR_INSTALLATION_GUIDE.md)
- [Binary MCP layer](vr/02_BINARY_RE_MCP.md)
- [MASVS audit](MASVS_AUDIT.md)
- [Evaluation harness](../src/aila/modules/vr/eval_suites/README.md)
- [Target analysis](../src/aila/modules/vr/services/target_analysis.py)
- [Fuzz launcher](../src/aila/modules/vr/services/fuzz_launcher.py)
- [PoC runner](../src/aila/modules/vr/tools/poc_runner.py)
- [Shared observable limits](../src/aila/platform/mcp/adapters/_shared.py)
