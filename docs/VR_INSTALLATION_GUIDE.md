# VR Installation and Operations Guide

This guide configures the current Vulnerability Research module and its external analysis services. For product behavior and workflow routing, start with the [VR overview](vr/README.md).

## 1. Prerequisites

| Component | Current requirement | VR purpose |
|---|---|---|
| Python | 3.11 or later | API, workflows, and workers |
| Node.js | 22.22.0 or later | Console and REA runtime |
| pnpm | 10.30.0 or later through Corepack | Frontend workspace |
| Docker with Compose | Working Linux container engine | Development PostgreSQL and Redis |
| PostgreSQL | 16 with pgvector in the supplied development stack | VR records and knowledge |
| Redis | 7 in the supplied development stack | ARQ tasks and platform coordination |
| LLM provider | A working platform model route and credential | Persona turns, synthesis, verification, and writers |
| Managed Linux systems | Optional, SSH reachable | Remote fuzzing and PoC execution |

Install only the analysis services needed by the target kinds in scope:

| Service | Default transport | Needed for |
|---|---|---|
| `audit_mcp` | HTTP at `http://127.0.0.1:18822` | Source repositories, decompiled APK indexing, source probes, and report source resolution |
| `android_mcp` | HTTP at `http://127.0.0.1:18823` | APK decode, JADX decompile, React Native extraction, and Android tools |
| `rea` | MCP stdio child, default argv `rea mcp` | Core binary reverse engineering through the Ghidra provider |
| `reverser_belt` | MCP stdio child, default argv `python -m reverser_belt_mcp.server` | Additional binary analysis, emulation, proofs, diffing, and patching |

REA and reverser-belt have no default listener or fixed port. Do not configure the retired IDA HTTP service or port 18821.

## 2. Install and initialize AILA

From the repository root:

```bash
pip install -e ".[dev]"
corepack enable
pnpm install
make dev-up
```

For a fresh database only:

```bash
make db-init
```

For an existing database after an update:

```bash
make migrate
```

Copy `.env.example` to `.env` and set deployment-specific database, Redis, JWT, first-boot admin, CORS, and LLM values. Never commit credentials or place them in a target URL. The shared setup and configuration rules are in [QUICKSTART](QUICKSTART.md), [DEPLOYMENT](DEPLOYMENT.md), and [CONFIG_REGISTRY](CONFIG_REGISTRY.md).

Start the API and console in separate terminals:

```bash
uvicorn aila.api.app:app --host 0.0.0.0 --port 8000 --reload --loop asyncio
pnpm dev
```

Start both VR worker tracks:

```bash
python -m aila worker -q vr
python -m aila worker -q reporting
```

The `vr` queue runs target ingestion, investigations, fuzz launch requests, PoC drafting, evaluation, synthesis, narrative, verification, and outcome tasks. The `reporting` queue renders investigation and MASVS PDFs. Workers do not reload Python changes automatically; restart them after changing source.

## 3. Configure shared paths

MCP output paths are capabilities of the host filesystem, not portable URLs. Services that exchange a path must see the same content at the same absolute path.

| Config key | Environment form | Default and requirement |
|---|---|---|
| `vr.audit_mcp_url` | `AILA_VR_AUDIT_MCP_URL`, with `AUDIT_MCP_URL` transport override | `http://127.0.0.1:18822` |
| `vr.android_mcp_url` | `AILA_VR_ANDROID_MCP_URL`, with `ANDROID_MCP_URL` transport override | `http://127.0.0.1:18823` |
| `vr.source_staging_dir` | `AILA_VR_SOURCE_STAGING_DIR` | `/data/vr-sources`; API, VR workers, and `audit_mcp` must share it at the identical path |
| `vr.target_artifact_dir` | `AILA_VR_TARGET_ARTIFACT_DIR` | Empty selects `~/.aila/vr_target_artifacts`; use a shared path when workers differ |
| `vr.android_mcp_upload_dir` | `AILA_VR_ANDROID_MCP_UPLOAD_DIR` | Empty selects `~/.android-mcp/uploads`; the API and Android analysis host must resolve the uploaded APK |
| `vr.android_mcp_workdir` | `AILA_VR_ANDROID_MCP_WORKDIR` | `~/.android-mcp/work`; VR workers must be able to build unified staging from Android outputs |
| `vr.audit_mcp_clone_dir` | `AILA_VR_AUDIT_MCP_CLONE_DIR` | Empty selects `~/.cache/audit-mcp/clones`; report source resolution must see the clones |
| `vr.ingestion_poll_timeout_s` | `AILA_VR_INGESTION_POLL_TIMEOUT_S` | 14400 seconds; increase only for workloads that need longer index builds |

The supplied container deployment mounts `vr_source_staging` at `/data/vr-sources` in the API, VR worker, and `audit_mcp`. Preserve that path across all three. Large APK static summaries are stored as content-addressed JSON artifacts; target records carry only their references and digest fields.

## 4. Configure analysis services

### 4.1 audit-mcp

Install and run the external audit-mcp service using its own repository instructions, then set:

```env
AUDIT_MCP_URL=http://127.0.0.1:18822
AUDIT_MCP_TIMEOUT=300
AUDIT_MCP_WORKERS=1
AUDIT_MCP_THREAD_POOL_LIMIT=64
AUDIT_MCP_SEMBLE_BUILD_TIMEOUT_S=7200
```

Use one worker on Windows. On supported Unix deployments, multiple audit-mcp workers can be enabled with the service's CLI `--workers` option or `AUDIT_MCP_WORKERS`. Per-tool caps and timeouts use `AUDIT_MCP_TOOL_CAP_<TOOLNAME>` and `AUDIT_MCP_TIMEOUT_<TOOLNAME>`. `GET /runtime` on the audit-mcp base URL reports live deduplication, semaphore availability, and thread-pool state.

For Git targets:

- Supply a canonical clone URL and optional branch, tag, `HEAD`, or full commit ID. Browser browse URLs, credential-bearing userinfo, query strings, and fragments are rejected.
- Keep credentials on the Git/analysis server. Use a protected `AUDIT_MCP_GIT_CREDENTIAL_FILE` or an executable `AUDIT_MCP_GIT_ASKPASS`; never put tokens in descriptors, prompts, or reports.
- Keep SSH keys, known-host trust, and enterprise CA trust server-owned. Use the deployment's CA import flow rather than disabling TLS verification.
- A successful clone records the resolved reference before source indexing. Authentication, unavailable refs, and untrusted CA failures remain distinct errors.

Source ingestion calls `clone_repo` for Git, stages uploaded or ICUHUB archives under the shared source root, calls `index_codebase`, and polls until the index is ready. The readiness gate used before agent turns also requires the graph and Semble semantic index to be ready.

### 4.2 REA

Install the npm `rea-agents` package and a JDK/Ghidra installation supported by its provider. AILA spawns one stdio child per API or worker process on demand.

```env
REA_MCP_COMMAND=rea mcp
REA_ANALYSIS_PROVIDER=ghidra
GHIDRA_INSTALL_DIR=<Ghidra installation>
JAVA_HOME=<JDK installation>
```

`REA_MCP_COMMAND` is split as an argv string. Use forward slashes for Windows paths. REA opens the server-injected absolute `target_path`; there is no binary upload call or shared binary ID in the agent contract. The default call timeout is 900 seconds to allow cold analysis.

An explicitly configured `REA_MCP_URL` or `vr.rea_mcp_url` HTTP(S) value selects a remote streamable-HTTP instance instead. That instance must be able to read the same target paths as the VR process.

### 4.3 reverser-belt

Install the separate `reverser_belt_mcp` package and its required Kuna/angr dependencies into the Python interpreter that runs AILA:

```bash
pip install -e <reverser-belt-checkout>
```

The default spawn is:

```bash
python -m reverser_belt_mcp.server
```

Set `REVERSER_BELT_MCP_COMMAND` to override the argv. Set `REVERSER_BELT_MCP_URL` or `vr.reverser_belt_mcp_url` to an HTTP(S) root only when deliberately using a shared remote instance. Middleware opens the injected target path, obtains a `binary_id`, and adds that handle to subsequent calls. The agent never supplies the path or handle.

### 4.4 android-mcp

Install and run the external Android MCP service with the Android tooling required by the deployment. APK ingestion uses `apktool_decode`, `jadx_decompile`, and `react_native_extract`; those tools and their runtime prerequisites must be available on the Android analysis host.

```env
ANDROID_MCP_URL=http://127.0.0.1:18823
ANDROID_MCP_TIMEOUT=1800
```

The current APK static summary is composed in AILA from the decoded manifest, APK signing data, native libraries, and component inventory. MobSF is not an ingestion stage or a MASVS prerequisite.

## 5. Target operations

### Source and binary targets

The console upload window supports:

- `source_repo` through Git, an authorized ICUHUB connection, or a bounded archive upload.
- `native_binary`, `jar`, `dotnet_assembly`, `ipa`, `kernel_image`, `kernel_module`, and `hypervisor_image` uploads.
- Descriptor-driven `cve`, `patch_diff`, `protocol_capture`, and `crash_input` targets.

Ordinary targets run ingestion, capability profile, and function ranking where applicable. Descriptor-only kinds skip inapplicable work. The target detail pane exposes retry, re-analyze, re-rank, refresh, edit, and guarded delete operations.

`POST /vr/targets/{id}/resume-analysis` resets failed stages to pending, preserves completed stages, and enqueues the missing pipeline work. Running stages are left for the stage reaper. Refreshing an APK resets its applicable source-dependent analysis and queues a rebuild.

### Android APK targets

APK analysis runs these stages:

1. `apk_decode`: decode the manifest, resources, and smali.
2. `jadx_decompile`: produce Java source.
3. `react_native_extract`: recover supported React Native bundles.
4. `index_decompiled`: build one audit-mcp index over available Java, React Native, and decoded content.
5. `static_summary`: compose manifest, signing, native, and SBOM data in AILA.

The first three stages run sequentially on the Android analysis host. Unified indexing and static-summary construction then run independently after their inputs exist. Missing decompiler output can soft-skip unified indexing; a hard stage failure stops downstream work until the operator resumes it.

## 6. Managed fuzz and PoC workstations

Register managed systems before accepting fuzz proposals or creating an N-day project that needs PoC execution. SSH credentials and host-key verification remain in the platform's managed-system configuration.

Remote fuzzing requires:

- A campaign with an `analysis_system_id`.
- Engine binaries and target paths already present or prepared on the workstation.
- The `tools/aila_fuzz_reporter` sidecar for supported live telemetry and crash forwarding.

PoC execution requires:

- A project-bound `poc_system_id`, or its `analysis_system_id` fallback.
- Python for Python drafts, or GCC for C drafts.
- Firejail, or `unshare` plus `setpriv` from a suitable util-linux installation. Without one of these isolation modes, execution refuses to run.
- Target and scratch files under the runner's permitted `/tmp/aila_vr_targets` and `/tmp/aila_vr` roots.

C PoCs are compiled with AddressSanitizer and UndefinedBehaviorSanitizer. Scratch directories are cleaned after the workflow and pruned by age and total-size limits. `AILA_VR_POC_ISOLATOR=ulimit` is not a valid safety fallback and causes refusal.

## 7. Routine operations and verification

1. Confirm `GET /health` reports the required MCP services as reachable. Stdio health includes the ability to resolve and start the child transport.
2. Create one small source or binary target and wait for `analysis_state=ready`.
3. Start one investigation and confirm the X-Ray receives turns and MCP calls.
4. Exercise pause and resume. Use re-enqueue only when a fresh run is intended; it clears prior cursors and does not resume a checkpoint.
5. Queue one investigation PDF through `POST /vr/investigations/{id}/report.pdf`, then inspect `GET /tasks/{task_id}/result` and download `GET /tasks/{task_id}/artifact`.
6. For Android, verify the static summary and unified index before dispatching MASVS. For evaluation, configure `vr.eval_suite_dataset_root` and use the admin **eval suites** page.

## 8. Troubleshooting

| Symptom | Check |
|---|---|
| Target remains pending or ingesting | Confirm the `vr` worker, required MCP service, shared paths, and per-stage error. Retry only after correcting the cause. |
| Investigation produces no turns while target is not ready | The readiness gate is holding the run. Check binary-file presence or both audit-mcp graph and Semble status. Probe faults fail open, so inspect MCP call errors as well. |
| Git authentication or CA failure | Inspect audit-mcp server-side credentials and trust. Do not move credentials into the repository URL. |
| REA does not start | Check `REA_MCP_COMMAND`, Node, JDK, Ghidra paths, and whether the target path is visible to the child. |
| reverser-belt does not start | Import `reverser_belt_mcp` in the AILA interpreter and verify its Kuna/angr prerequisites. |
| APK indexing has no Java or React content | Inspect JADX and React Native stage outputs. Unified indexing can soft-skip when neither output exists. |
| PoC refuses to execute | Install a supported isolation layer and check managed-system resolution and allowed target paths. A missing workstation records a skip rather than proving the PoC. |
| Fuzz campaign does not launch | Verify launcher support for the selected engine, required engine configuration, SSH connectivity, and `analysis_system_id`. |
| No fuzz telemetry arrives | Run the reporter beside the fuzzer. Its current scrapers cover Fuzzilli, AFL++, and libFuzzer only. |
| PDF remains queued | Start or restart the `reporting` worker and inspect the task result. |
| MASVS children appear partially queued | The dispatcher intentionally starts a bounded batch. The parent reconciler enqueues deferred children as slots free. |

## References

- [VR overview](vr/README.md)
- [Current toolchain](VR_MODULE_TOOLCHAIN.md)
- [Binary MCP layer](vr/02_BINARY_RE_MCP.md)
- [Frontend guide](vr/08_FRONTEND_UX.md)
- [MASVS operations](MASVS_AUDIT.md)
- [Evaluation harness](../src/aila/modules/vr/eval_suites/README.md)
- [MCP server specifications](../src/aila/platform/mcp/server_specs.py)
- [VR configuration schema](../src/aila/modules/vr/config_schema.py)
