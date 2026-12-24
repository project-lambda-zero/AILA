# MCP Integration and Tool Arsenal

AILA's tool layer combines a generic client, server specifications, per-server middleware, response adapters, an approval-gated instance catalog, and a separate personal ICUHUB gateway. This document describes those implemented surfaces. It is not a third-party server popularity, maintenance, or license survey.

For reasoning-client controls, see [LLM Integration](LLM_INTEGRATION.md). For personal account linking and browser-managed credentials, see [ICUHUB Self-Service Onboarding](ICUHUB_SELF_SERVICE_ONBOARDING.md).

## 1. Built-in integrations and prerequisites

"Built-in" means AILA contains the specification and dispatch integration. It does not mean every external executable, analysis backend, or optional service is installed by the Python package.

| Server id | Role | Default wire contract | Default endpoint or command | Operator prerequisites |
|---|---|---|---|---|
| `audit_mcp` | Source indexing, code search, call/data-flow analysis, and related audit tools | AILA legacy tool HTTP, not native MCP JSON-RPC | `http://127.0.0.1:18822` | A running compatible audit-mcp service and its own analysis dependencies |
| `android_mcp` | Android application and device-analysis operations | AILA legacy tool HTTP, not native MCP JSON-RPC | `http://127.0.0.1:18823` | A running compatible android-mcp service and its platform tools |
| `rea` | Native binary reverse engineering: procedures, decompilation, disassembly, cross-references, graphs, segments, strings, and bytes | Native MCP over stdio | `rea mcp` | The `rea-agents` executable on `PATH`, plus the selected provider and its dependencies |
| `reverser_belt` | Complementary binary analytics, emulation, taint, symbolic checks, patching, diffing, and YARA-related tools | Native MCP over stdio | Current interpreter with `-m reverser_belt_mcp.server` | The separate `reverser_belt_mcp` package importable by the AILA interpreter and its analysis dependencies |
| `icuhub` | Personal, grant-limited connector operations supplied by an ICUHUB deployment | Native MCP over streamable HTTP | Resolved from the configured ICUHUB deployment | Optional ICUHUB deployment, an authenticated AILA user, and an active personal grant |

The first four ids and their timeouts are declared in [`server_specs.py`](../src/aila/platform/mcp/server_specs.py). Default call timeouts are 300 seconds for `audit_mcp`, 1800 for `android_mcp`, and 900 for each native binary server. `android_mcp` uses a persistent HTTP connection pool; the other legacy HTTP calls open a client per call.

REA and reverser-belt stdio children are shared within an AILA process/event loop rather than spawned for every tool call. Backend and worker processes therefore have independent children and target state. The old `re_analytics` integration is not a current server id.

### Overrides

Each static spec has an environment variable and a module-scoped `ConfigRegistry` key:

| Server | Environment endpoint override | Config key | Command override |
|---|---|---|---|
| `audit_mcp` | `AUDIT_MCP_URL` | `audit_mcp_url` | Not applicable |
| `android_mcp` | `ANDROID_MCP_URL` | `android_mcp_url` | Not applicable |
| `rea` | `REA_MCP_URL` | `rea_mcp_url` | `REA_MCP_COMMAND` |
| `reverser_belt` | `REVERSER_BELT_MCP_URL` | `reverser_belt_mcp_url` | `REVERSER_BELT_MCP_COMMAND` |

Command overrides are split with POSIX `shlex` rules; use forward slashes in Windows paths. Pointing a static stdio spec at an HTTP(S) endpoint selects native streamable-HTTP MCP instead. The HTTP value is a server root: the native session appends `/mcp`.

A default timeout is not proof that an operation will finish within that period on every backend. Cold imports and analysis can be expensive. Keep process isolation, CPU/memory limits, and queue capacity aligned with the installed server.

## 2. Dispatch architecture

```mermaid
flowchart LR
    A[Module tool executor] --> B[McpBridgeTool or IcuHubMcpGateway]
    B --> C[Server middleware]
    C --> D[McpClient]
    D --> E[Legacy HTTP]
    D --> F[Native stdio JSON-RPC]
    D --> G[Native streamable HTTP]
    E --> H[Normalized result]
    F --> H
    G --> H
    H --> I[Specialized or generic adapter]
    I --> J[Typed message payload and observables]
```

`McpBridgeTool` is the common `Tool` implementation for configured servers. The factory lazily loads server middleware, and unknown catalog-only server ids use `GenericMiddleware`. The module still decides which servers and tools its agent may invoke; registering a server does not bypass module allowlists or tool authority.

### Client and resolution

`McpClient` provides `list_tool_specs`, `call_tool`, lower-level `post`, health checks, recorder contexts, and shutdown. For ordinary static-server dispatch, endpoint precedence is:

```text
environment -> ConfigRegistry -> approved enabled catalog row -> static default
```

A constructor-supplied fixed base URL is a dependency-injection path and bypasses normal resolution. Resolved catalog `instance_id` and source are attached to call logs and telemetry when available.

Capability registries provide two related views:

- module declarations map server descriptors to advertised capabilities;
- the database catalog maps enabled, approved instances to capability tags and supports round-robin `InstancePool` selection.

A capability match is routing information, not evidence that two servers have identical schemas. Pooling is restricted to compatible middleware families, and callers must still bind tools appropriate to the selected instance.

### Legacy HTTP normalization

The legacy contract is `GET /tools` and `POST /tools/{action}`. `McpClient` normalizes successful dictionaries, bare results, explicit errors, pending states, and malformed responses into the dictionary envelope expected by middleware and adapters. This is why `audit_mcp` and `android_mcp` can share the client without being native MCP peers.

### Native MCP sessions

`mcp_session.py` implements MCP protocol revision `2025-06-18` negotiation over:

- **Streamable HTTP:** lazy `initialize`, `notifications/initialized`, `tools/list`, and `tools/call`, accepting JSON or SSE-framed responses. The client retains `Mcp-Session-Id` and negotiated protocol headers. Safe reads can re-handshake once after a refused session.
- **Stdio:** newline-delimited JSON-RPC with response demultiplexing by request id. The stdout line limit is 16 MiB. Child exit fails pending requests; a later request can respawn the child.

Native results retain `structuredContent` as `_mcp_structured` and map text or `isError` content into the common envelope. Sessions are shared by event loop and endpoint/command key. Per-client `aclose` releases its reference and HTTP pool; shared-session shutdown owns final transport teardown.

For a non-replay-safe HTTP mutation, a refused session does not trigger a second call. The outcome is treated as unknown because the first request may already have committed. This is distinct from a safe read retry.

## 3. Server middleware

Middleware owns behavior that does not belong in a wire client:

| Middleware | Current responsibilities |
|---|---|
| `AuditMcpMiddleware` | Argument aliases and validation, server-specific fallback and polling, prewarm/dedup behavior, cached catalogs, and the bridge-side virtual `read_lines` tool. |
| `AndroidMcpMiddleware` | Android-specific request shaping, session/pipeline behavior, and per-tool schema discovery. |
| `ReaMiddleware` | Converts server-injected `target_path` into REA active-target affinity. Calls for one active target can overlap; target switches wait for in-flight calls. Session loss clears target state. |
| `ReverserBeltMiddleware` | Opens a path once per session, injects `binary_id`, handles two-target diffs, and polls explicit pending states within a wall-clock budget. |
| `GenericMiddleware` | Pass-through catalog and call behavior for integrations without custom middleware. |

Binary target paths and handles are supplied by trusted module/server plumbing, not invented by the model. Middleware must not turn an agent-provided arbitrary path into an authorized investigation target.

Middleware wraps one logical operation in a recorder context. Polls, prewarm requests, and fallback requests use the unrecorded low-level primitive inside that envelope so the final call log describes the logical outcome rather than one row per internal poll.

## 4. Response adapters and observables

Adapters are pure functions from a normalized raw result plus `AdapterContext` to `AdapterResult`:

- `payload_kind` and `payload` become the persisted operator-facing tool message;
- `observables_delta` is merged into reasoning case state;
- `summary` provides a compact result description;
- provenance includes server id, tool name, and call id.

Resolution prefers a specialized `(server, tool)` adapter. Otherwise a tool in the static or live runtime catalog uses the generic adapter. Unknown tools return no adapter and produce an explicit executor error rather than disappearing from the message stream.

Specialized adapters exist for high-value audit, REA, reverser-belt, symbolic/dynamic, and ICUHUB result shapes. A generic adapter makes a newly catalogued tool callable, but it does not guarantee domain-specific rendering or validation.

Observable previews are bounded. The shared rendering budget is 32 KiB, list previews are capped, and raw operator-facing responses remain in the message store. MCP observable strings are recursively sanitized before case-state merge, while platform-reserved directive, recall, and ledger keys retain their trusted contents. Raw tool output remains untrusted evidence even after rendering.

## 5. Instance catalog and approval

Platform administrators manage `/platform/mcp/instances` through the API. The surface supports create, list, patch, delete, live tool inspection, approval, and revocation.

1. Create an instance with a name, module scope, endpoint, transport, capability tags, and optional team metadata.
2. A new row starts `pending` and is absent from live resolution even when `enabled=true`.
3. Inspect the live tools and schema hash.
4. Approve the row to pin the observed schema. Approval and its audit event commit together.
5. Revoke with a reason to remove it from resolution without deleting its history.

The current admin router accepts `http` and `stdio` create requests. The catalog/client internals also understand `mcp-http`, and static stdio specs can switch to native HTTP through an HTTP(S) environment or config endpoint. Arbitrary native-HTTP catalog creation is not exposed by the current admin router; do not assume a remote MCP server can be added solely through that API.

For stdio, the executable command comes from the static `ServerSpec` and its command override, not from an arbitrary catalog endpoint string. A catalog-only stdio server without a usable static command is not a complete integration.

Tool descriptions and schemas also have a process-scoped hash tripwire. Non-strict mode warns and adopts a changed hash; `platform.mcp_tool_hash_strict=true` refuses changes. Personal ICUHUB catalogs always use strict per-principal verification. This complements, but does not replace, approval and server trust.

## 6. Optional external integrations

No third-party offensive, threat-intelligence, SaaS, or gateway inventory is pre-registered by this document. An external integration is optional code/configuration and must be evaluated against the current upstream artifact at adoption time.

A complete integration normally requires:

1. A pinned server package or deployment, reviewed credentials, network egress, filesystem access, and process isolation.
2. A `ServerSpec` when a stable id, default endpoint/command, timeout, or command override is needed.
3. A module descriptor/capability declaration and explicit inclusion in that module's tool allowlist and executor policy.
4. `GenericMiddleware` for pass-through behavior, or custom middleware for target affinity, polling, authorization, and request shaping.
5. Generic adaptation for basic results, or a specialized adapter for stable typed payloads and observables.
6. Catalog approval where catalog routing is used, followed by health and schema inspection in every relevant worker environment.

Adding only a database row does not install a server, authorize every module, make its operations safe, or create a specialized evidence contract. Likewise, an external MCP gateway is infrastructure, not an AILA tool adapter.

Pin versions and digests, review upstream licenses and security terms at adoption time, and avoid runtime downloads from mutable tags. Use an egress allowlist for remote services and isolate offensive or native-analysis processes. This guide intentionally makes no current maintenance or licensing assertions about external projects.

## 7. Personal ICUHUB typed tools

`IcuHubMcpGateway` is not a process-global `McpBridgeTool` and does not fall back to a service account. Tool names and schemas come from the current user's live ICUHUB grant catalog; there is no fixed AILA-wide list of connector operations.

### Principal and credential boundary

- Interactive calls resolve the authenticated AILA user and team. API-key or system work without a user receives no personal tools.
- Background work restores the exact persisted execution user, team, and grant. Re-linking does not silently replace the grant for old work.
- Catalogs and sessions are partitioned by nonsecret deployment identity, user, team, subject, and grant. Schema-only catalogs expire after 30 seconds and are bounded; grant invalidation closes matching sessions and clears cached state.
- Every HTTP write obtains a fresh single-use `icuhub-mcp` bearer token with a lifetime of at most 300 seconds. Tokens are not catalog entries or reusable session credentials.
- The browser manages connections, manifests, consent, and vendor secrets directly with ICUHUB. This MCP gateway does not manage credentials or provide LLM bring-your-own-key behavior.

An unlinked user gets an empty tool list. An explicit call without a usable grant returns `grant_required` or `grant_inactive`. Calls outside the live catalog return `not_authorized`; schema changes return `schema_drift` and require fresh approval.

### Validation and mutation safety

Before dispatch, the gateway rejects credential-management operations and secret-bearing agent arguments, checks input JSON Schema, and verifies the live operation. Output schemas are validated when declared. Results and errors are redacted and bounded before adaptation.

Read-only operations are marked replay-safe. Other operations require a stable execution idempotency namespace. The gateway derives a deterministic key from the grant, operation, canonical arguments, and namespace, then sends it in MCP `_meta`, not as a model-visible tool argument.

### Typed result states

| State | Meaning |
|---|---|
| `ready` | A read completed. |
| `completed` | A write reached terminal success. |
| `no_op` | The operation completed without applying a change. |
| `accepted` | Asynchronous execution was accepted; not complete. |
| `pending` | Work is submitted or executing; not complete. |
| `pending_approval` | Approval is required; not complete and not a successful mutation. |
| `failed`, `denied`, `cancelled`, `conflict` | Terminal failure states. |
| `outcome_unknown` | An attempted write needs reconciliation; automatic replay is forbidden. |
| `error` | Typed transport, authorization, schema, or upstream failure; inspect `error_kind` and `outcome`. |

`pending_approval`, `accepted`, and `pending` are nonterminal. `outcome_unknown` carries recovery guidance and must not be converted into success or blindly retried. The ICUHUB adapter preserves these distinctions in agent summaries and observables.

## 8. Audit, privacy, and operations

Module recorders persist one logical call row with server, action, resolved instance, duration, status, bounded redacted arguments, result size, and a bounded error excerpt. Ambient investigation, branch, and turn correlation is attached when present. Configured per-call MCP accounting is accrued separately from LLM token cost.

Tool outputs can contain secrets, malicious instructions, and very large payloads. Redaction and bounded logs do not make the underlying analysis service trusted. Protect the message database, apply server-specific filesystem policies, and avoid placing credentials in tool arguments.

For health checks, legacy registry probes inspect the service's HTTP surface, while native MCP probes use `tools/list`. A successful health check proves protocol reachability only; it does not prove every backend dependency or operation is functional.

## 9. Focused verification

```bash
python -m pytest tests/platform/mcp/test_mcp_session.py tests/test_mcp_client.py -q
python -m pytest tests/test_mcp_instance_catalog.py tests/api/test_mcp_instance_api.py -q
python -m pytest tests/test_icuhub_mcp_gateway.py tests/test_icuhub_mcp_hardening.py -q
python -m pytest tests/platform/operations/test_mcp.py tests/modules/test_icuhub_execution_matrix.py -q
```

Run adapter tests for the changed server as well. Live checks require explicitly installed test servers and non-production targets; unit tests do not validate Ghidra, Android, or third-party connector availability.

Related documents: [Platform Internals](PLATFORM_INTERNALS.md), [Module Standard](MODULE_STANDARD.md), [Data Protection](DATA_PROTECTION.md), and [Security Model](SECURITY_MODEL.md).
