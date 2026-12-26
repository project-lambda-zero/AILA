# Binary Reverse-Engineering MCP Layer

VR binary investigations use two separately configured MCP servers: `rea` for core reverse engineering and `reverser_belt` for additional analysis. Both default to stdio children. Source-oriented `audit_mcp` remains available to source and mobile phases, but it is not a substitute for a binary artifact or decompiler.

## Default architecture

| Server | Default transport | Default command or endpoint | Configuration |
|---|---|---|---|
| `rea` | MCP stdio | `rea mcp` | `REA_MCP_COMMAND`; optional `REA_MCP_URL` or `vr.rea_mcp_url` for remote HTTP |
| `reverser_belt` | MCP stdio | `python -m reverser_belt_mcp.server` in the AILA interpreter | `REVERSER_BELT_MCP_COMMAND`; optional `REVERSER_BELT_MCP_URL` or `vr.reverser_belt_mcp_url` for remote HTTP |
| `audit_mcp` | HTTP | `http://127.0.0.1:18822` | `AUDIT_MCP_URL` or `vr.audit_mcp_url` |

The stdio children have no fixed network port. An HTTP URL is an explicit remote-server choice, not the default deployment. Remote servers must be able to read the same absolute binary paths supplied by VR middleware.

REA uses the Ghidra provider by default. Configure `REA_ANALYSIS_PROVIDER=ghidra`, `GHIDRA_INSTALL_DIR`, and `JAVA_HOME`. Reverser-belt is an external Python package and must be importable by the AILA process, together with its Kuna/angr dependencies.

## Target binding

1. Target ingestion resolves an uploaded artifact or operator-provided local path and calls `rea.open_binary`.
2. VR stores the absolute path in private target handles as `target_path`.
3. The agent tool executor injects the current target's path into REA calls. Agent-supplied path arguments are not trusted to select another target.
4. Reverser-belt middleware opens the same path once per analysis context and injects the resulting `binary_id` into calls. A slow open is polled with a bounded timeout.
5. The agent sees tool arguments and results, but never needs to manage the target path, REA session, or reverser-belt handle.

This path-based model differs from source indexing. Source targets carry an `audit_mcp_index_id`; Android targets carry a unified decompiled index ID as well as Android output handles. Those handles are implementation details, not operator-facing agent parameters.

## Responsibility split

REA supplies the ordinary reverse-engineering surface: open and overview, decompile, disassembly, functions, symbols, segments, strings, bytes, cross-references, call graphs, and related live-server tools.

Reverser-belt supplies additional analysis where implemented by the installed server, including capability and crypto inspection, dataflow and pointer analysis, emulation, SMT queries, binary/function diffing, YARA, mutation, and patching. The two servers do not need identical tool names.

Do not rely on a documented tool count or a copied enumeration. Query the live MCP `tools/list` for the installed version. Phase allowlists and branch capabilities can make a registered server unavailable for a particular turn.

## Adapters and evidence display

Specialized adapters render REA and reverser-belt results into bounded observables:

- Decompile output retains the function name, source path, language, and code body.
- Disassembly output retains address-tagged instructions and preserves addresses when long bodies are bounded.
- Memory and byte reads retain their address, expected length, encoding, and returned bytes.
- Generic list-like results use stable JSON when no specialized renderer applies.

Observable previews are capped by `MAX_OBS_DUMP_CHARS = 32 * 1024`, or **32 KiB**, in the shared adapter layer. This is a preview budget, not a 32 KiB binary or raw-message limit. Full raw responses remain in the message store for operator display.

MCP call logging records the originating module, server, action, timing, status, and bounded request/response previews. The X-Ray **MCP calls** panel is the operator view of this audit trail.

## Operational checks

- A `ready` binary target with a missing bound local artifact is held by the readiness gate. Restore or re-stage the same absolute path before resuming analysis.
- If REA cannot spawn, inspect `REA_MCP_COMMAND`, Node, JDK, and Ghidra configuration. Command overrides are argv-split; use forward slashes for Windows paths.
- If reverser-belt cannot spawn, verify `python -c "import reverser_belt_mcp"` in the AILA interpreter and install the external package's prerequisites.
- Cold REA analysis can be slow. The default VR call timeout is 900 seconds; reverser-belt open polling and call timeouts are separately bounded.
- If a remote server returns file-not-found errors, its filesystem does not share the VR target path. A URL override does not transfer the artifact.

## Current limitations

- There is no IDA headless HTTP service, `ida-headless` URL, or port 18821 in the current transport map.
- The module does not upload one binary to a shared long-lived binary-ID service. REA is path-based, while reverser-belt derives its per-path handle in middleware.
- A decompiler or symbolic result is evidence for review, not proof that a finding is exploitable or that a PoC executes reliably.
- Tool availability depends on the installed external server version and the current dispatch phase.

## References

- [Installation and operations](../VR_INSTALLATION_GUIDE.md)
- [Current VR toolchain](../VR_MODULE_TOOLCHAIN.md)
- [VR overview](README.md)
- [MCP server specifications](../../src/aila/platform/mcp/server_specs.py)
- [VR tool executor](../../src/aila/modules/vr/agents/tool_executor.py)
- [Target analysis](../../src/aila/modules/vr/services/target_analysis.py)
- [Shared observable limits](../../src/aila/platform/mcp/adapters/_shared.py)
