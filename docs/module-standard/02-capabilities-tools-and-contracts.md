# Capabilities, Tools, and Contracts

[Module Standard index](../MODULE_STANDARD.md)

This document defines action metadata, generic operation discovery, tool boundaries, and typed module contracts.

## Capability profiles

Every independently selectable runtime behavior MUST have a stable `<module_id>.<action>` profile. Do not multiplex unrelated operations behind one action plus an `execution_mode` option. A runtime or dispatcher MAY share implementation code after dispatch, but each public action needs its own schema and policy.

`ModuleCapabilityProfile` fields are:

| Field | Requirement |
|---|---|
| `module_id` | Must equal the owning module's ID. |
| `action_id` | Must start with `<module_id>.` and be unique within the module. |
| `description` | Non-empty routing and operation description grounded in actual behavior. |
| `tools` | Tool keys associated with the action. This list does not hide other registered direct tools from operation discovery. |
| `examples` | Representative requests for routing; do not promise unavailable capabilities. |
| `payload_model` | The actual Pydantic model used to validate `ModuleRequest.payload`, or `None` for no declared payload. |
| `options_model` | The actual Pydantic model used to validate `ModuleRequest.options`, or `None` for no declared options. |
| `risk` | `read`, `write`, `destructive`, `external`, or `sensitive`; default `write`. |
| `delivery` | `json`, `task`, `upload`, `stream`, `download`, or `ui`; default `json`. |
| `required_role` | Minimum `reader`, `operator`, or `admin` role; `None` means any authenticated caller. |
| `include_in_chat` | Whether generic chat exposes the runtime action; default `True`. |
| `chat_exclusion_reason` | Required and non-empty when excluded; forbidden when included. |

Registry validation enforces profile ownership, action prefixes and uniqueness, non-empty descriptions, Pydantic model types, allowed risk/delivery/role values, and consistent chat exclusion metadata.

### Risk and delivery

- Use `read` only for side-effect-free reads.
- Use `write` for ordinary durable mutations, `destructive` for deletion or irreversible effects, `external` for effects on third-party or remote systems, and `sensitive` for credential-bearing or highly sensitive inputs.
- Use non-JSON delivery only when that transport is real. `task` MUST return durable task/workflow identity. `upload`, `stream`, `download`, and `ui` MUST correspond to the actual endpoint or browser flow.
- Mutating operations remain proposals until the platform's durable confirmation gate accepts the exact proposal where that gate applies. Do not execute a mutation during operation discovery or proposal construction.
- `required_role` is an invocation policy, not a display hint. HTTP dependencies and team scoping still apply.

Exclude a runtime action from chat only when it is not independently executable there, such as a validation-only compatibility action whose canonical execution is an HTTP route. The exclusion reason MUST identify why and name the canonical replacement. Do not exclude an action to avoid typing it or fixing its execution path.

## Generic operation and chat discovery

The platform derives its operation catalog from current runtime state:

1. chat-included module capability profiles;
2. mounted HTTP methods and paths from `route_specs()`;
3. every direct tool in the live `ToolRegistry`, even if omitted from a profile's `tools` list;
4. currently advertised, caller-authorized live MCP tools.

Modules MUST NOT create a second chat dispatcher, a module-specific chat tool, a parallel operation list, or a duplicate chat schema. The generic console consumes the same descriptors.

Every action, HTTP operation, direct tool, and authorized MCP tool MUST either produce a discoverable descriptor or carry an allowed machine-readable exclusion with a reason. HTTP exclusions are for protocol boundaries that cannot be ordinary JSON operations, such as handshakes, upgrades, raw streams, or internal callbacks. User-reachable upload/download/UI operations MUST use the appropriate delivery binding rather than disappearing from coverage.

A representative action test MUST prove real execution with its declared payload/options or prove a deliberate exclusion. Validation-only text, instructions to call another endpoint, or fabricated progress do not count as execution.

## Tool keys and registration

Tool keys are stable shared-registry identifiers. Module-owned keys MUST use `<module_id>.<tool_name>`, for example `hello_world.greet`. Define them once in `tool_keys.py` and reuse the constants in registration and capability declarations.

`register_tools()` is async and receives the global `ToolRegistry`, application settings, optional `ConfigRegistry`, and optional `SchemaRegistry`. It MUST register all module-owned tools and relevant schemas before the runtime is used.

The platform scopes each runtime to platform tool keys plus `required_tools()`. Do not work around this boundary by retaining an unscoped registry or importing another module's tool implementation.

`required_tools()` MUST be non-empty, contain no blank or duplicate entries, and list the module-specific tools needed by the runtime. Platform tools are merged separately and need not be duplicated.

## Tool implementation

Each tool MUST implement the platform `Tool` contract: meaningful `name` and `description`, declared input/output metadata, and `forward()` behavior. One tool class SHOULD serve one data source or operation concern. Split unrelated providers or operations so callers can select them from precise names and schemas.

For a single-action tool, validate the action explicitly and delegate to one implementation method. For a genuinely related multi-action tool, use an explicit finite dispatch map and reject unknown actions. Do not silently treat an unsupported action as success.

Tools MUST:

- validate and normalize inputs at the boundary;
- return JSON-compatible, documented result shapes;
- use injected settings/services rather than global module state;
- avoid database initialization, worker startup, or other application lifecycle work in constructors;
- surface errors instead of replacing them with plausible-looking empty success results;
- bound external calls, result sizes, and caller-controlled concurrency.

`Tool.operator_invocable` defaults to `False`, restricting generic direct invocation to platform administrators. Set it to `True` only when the tool makes no writes, starts no processes or MCP children, makes no LLM calls, reads no caller-supplied paths, and reads only team-filtered rows or fixed public reference feeds. A tool used safely inside a governed workflow is not automatically safe for direct operator invocation.

## Typed contracts

### Runtime payload and options

The profile's `payload_model` and `options_model` MUST be the same classes the runtime passes to `model_validate`. Declare every field the runtime reads. Use `ConfigDict(extra="forbid")` for external module inputs unless a documented open mapping is essential.

Do not accept an untyped dictionary and then invent a second schema for discovery. Optional models are appropriate only when the corresponding object has no declared fields.

### Contract placement

Models crossing component or package boundaries belong in `contracts/` or the appropriate platform contract package. Examples include HTTP bodies/responses, action payloads/options, service results, task result contracts, and structured reasoning responses shared across components.

A model used only inside one implementation unit MAY remain there. Do not export an internal parsing detail merely to fill a contracts package.

For more than a few domain contracts, split by domain and keep `contracts/__init__.py` as a barrel re-export:

```python
from .analysis import AnalyzePayload, AnalyzeResult
from .reporting import ReportRow

__all__ = ["AnalyzePayload", "AnalyzeResult", "ReportRow"]
```

### Response and summary contracts

Every keyword argument produced by a summary/response helper MUST be declared on its Pydantic response model. With `extra="forbid"`, an omitted field can fail response serialization after the underlying transaction has committed. Add the real field at the source; do not relax validation or discard the committed result.

### SQLModel organization

A small module MAY use `db_models.py`. Larger domains SHOULD use `db_models/` split by bounded concern, with a barrel-only `__init__.py`. Shared private helpers live in one implementation module rather than being copied across model files.

## Report row filtering

A module that supports report filtering MUST:

- expose the accepted keys through `report_filter_keys()`;
- implement those semantics in `filter_report_rows(rows, filters)`;
- return a list copy unchanged for absent, empty, or wholly inapplicable filters;
- keep exact-match, substring, delimiter, and case behavior module-defined and tested;
- reject or ignore unsupported keys according to the platform boundary, never treat arbitrary filter names as SQL fragments.

Modules without filterable reports SHOULD retain the empty/passthrough defaults rather than inventing a placeholder filter vocabulary.

## Related contracts

Previous: [Package and protocol](01-package-and-protocol.md). Next: [Workflows, tasks, and reasoning](03-workflows-tasks-and-reasoning.md).
