# Chat operations

AILA exposes one platform-owned operation catalog to the console assistant and
operator UI. The catalog is generated from the mounted FastAPI application,
registered module capability profiles, the direct `ToolRegistry`, and live MCP
providers. It is not a second module registry and contains no per-module chat
dispatch.

## Discovery

`OperationService` builds static descriptors at construction time and refreshes
caller-dependent MCP descriptors on discovery. A descriptor contains:

- a stable, namespaced `operation_id` and its `origin`;
- module or server attribution;
- discovery text and examples;
- self-contained input and optional output JSON Schemas;
- risk, delivery, required role, grant requirement, and presentation hints;
- a trusted adapter binding; and
- a SHA-256 fingerprint over the public contract, private execution policy,
  and any provider-supplied live-spec fingerprint.

`GET /operations` returns bounded `items`, the unbounded matching `total`, and
per-module and per-origin counts. Filters are `query`, `module_id`, `origin`,
and `limit` (1 through 100). `GET /operations/{operation_id}` returns one full
descriptor. Both routes use the authenticated caller's role. These routes do
not execute operations; operator execution is owned by durable session actions.

HTTP arguments use separate sections to prevent collisions:

```json
{
  "path": {"investigation_id": "..."},
  "query": {"include_closed": false},
  "body": {"title": "Example"}
}
```

OpenAPI component references are inlined. Nonexistent or cyclic references are
not replaced with invented typed fields. Direct tools with no declared schema
use a bounded generic JSON-object contract.

## Execution and authorization

JSON HTTP operations execute through an in-process ASGI request to the trusted
method and path. The request runs the actual FastAPI dependency graph and
middleware. Only request-scoped `Authorization`, `Cookie`, `X-API-Key`, and
CSRF headers are forwarded. No plaintext credentials are stored in a descriptor,
durable proposal, result, or operation context representation. Declared secret
leaves use the confirmation-only flow below; every other inline secret remains
rejected. Idempotency and correlation headers are propagated where supported. A
route response is read with a hard size ceiling, JSON-decoded only when it is
actually a JSON response, recursively sanitized, and returned with a truthful
status and typed error.

Role checks in the core are an early authorization boundary, not a replacement
for route dependencies. Direct tool invocation preserves the existing
`operator_invocable` role rule: declared operator tools retain operator access;
undeclared tools require a platform administrator with no team scope. That role
flag is not effect metadata. Only an explicit `read_only is True` declaration
allows a direct tool read without confirmation. The tool adapter invokes the
registered `forward()` implementation and records the same tool audit event. It
does not reproduce tool behavior.

Local contract validation and explicit terminal workflow failures have status
`failed`. An interruption after a mutation has been dispatched without a
reliable terminal outcome has status `unknown`, not proof of failure. Mutation
failures are not marked automatically retryable, and audit records use `failed`
or `unknown` rather than `completed`; only actual success receives a completed
audit event.

Module actions call only the public runtime API with the exact request identity:

```python
await platform.execute_action(action_id, payload, options, operation_context=context)
```

No module-specific condition is present in the operation service.

## Confirmation and fingerprints

Reads annotated or classified as read-only can execute immediately. Writes,
destructive operations, sensitive operations, and conservatively classified
direct tools return `awaiting_confirmation` with an `OperationProposal`. The
proposal contains the trusted descriptor, canonical arguments, and fingerprint;
it does not represent execution and has no success claim.

Durable session storage owns the proposal and confirmation proof. Confirmation
reloads those exact arguments and the expected fingerprint. The core then
rediscovers the descriptor, rechecks caller role and grant bindings, validates
arguments again, and compares the current fingerprint before execution. A
schema, live MCP specification, binding, or policy change returns `conflict` and
requires a fresh proposal. Provider-private state, including personal grant
bindings, is never serialized; confirmation therefore binds the fresh
server-side descriptor rather than trusting a deserialized proposal.

ICUHUB argument safety runs before a proposal can be persisted and again at
provider execution. Credential-shaped keys and bearer/JWT/API-key text are
rejected rather than redacted into a different operation. The only exception is
the explicitly declared HTTP JSON secure-input contract below; it never enables
secret delivery to MCP, module, or direct-tool operations.

## Secure HTTP JSON inputs

An HTTP JSON schema may declare a secret string leaf with OpenAPI
`writeOnly: true`, normally generated from a Pydantic `SecretStr` field.
Discovery keeps that operation available, and the generic chat UI collects the
value in a masked input. Dante must never ask the operator to paste a password,
cookie, token, private key, or other secret into ordinary chat text.

The initial invocation carries raw values over the existing authenticated HTTPS
request. Before the proposal is persisted, the backend replaces every declared
secret with a metadata-only commitment:

```json
{
  "__aila_secure_input__": {
    "salt": "<32 random bytes encoded as hex>",
    "sha256": "<sha256(salt_bytes + secret_utf8) encoded as hex>"
  }
}
```

JSON pointers in the confirmation are rooted at the operation arguments. For
example, `/body/credential_imports/0/value` addresses a secure leaf in the first
credential import. Any unconfirmed operation containing secure inputs requires
confirmation, regardless of whether its other metadata would permit immediate
execution.

Confirmation supplies plaintext only in the separate `secrets` object:

```json
{
  "secrets": {
    "/body/credential_imports/0/value": "<plaintext from masked operator input>"
  }
}
```

The backend requires exactly the declared pointer set and verifies each value
against the stored salt and digest. Missing, extra, or mismatched secrets fail
before dispatch. Verified values are materialized only in memory for execution;
plaintext is never written to `SessionOperationRecord`, chat messages, errors,
or logs. Only the sanitized result is persisted. The commitment is metadata,
not encryption and not a credential handle.

Only generic HTTP JSON operations support this delivery. MCP, module-runtime,
direct-tool, and non-JSON secure deliveries reject rather than leak or silently
switch transports. Binary placeholders and recursive rejection of undeclared
secret arguments are unchanged.

A domain operation should accept every credential import needed by a composite
workflow. Conceptually, one authorized pentest campaign operation can accept
its target, scope, and session-cookie imports together. Dante prepares that
single operation, the UI masks the cookie values, and the operator confirms
once. The campaign route atomically imports the credentials and constructs its
internal handles during execution, so the operator never sees or copies a
handle. If a separate credential import is genuinely unavoidable, Dante uses
the returned opaque handle automatically in the next relevant proposal; it
never asks the operator to copy or paste that handle.

## Browser delivery handoff

Upload, stream, download, and explicitly UI-bound operations are never coerced
to JSON or executed through the JSON ASGI adapter. Their trusted HTTP binding
is retained for the generic frontend client.

- Before confirmation, a consequential operation returns a proposal.
- After confirmation, a non-JSON delivery returns `requires_ui` with the trusted
  descriptor and exact canonical arguments, with no second proposal and no
  `completed` claim.
- The browser performs the direct handoff. Client-reported completion is not
  persisted as backend success by the operation core.

Multipart file positions use metadata-only placeholders in persisted arguments:

```json
{
  "__aila_binary__": {
    "name": "sample.bin",
    "size": 1234,
    "media_type": "application/octet-stream"
  }
}
```

The placeholder is valid only at a schema position declaring `format: binary`
or a string `contentMediaType` for an upload operation, including binary array
items. Real `File` objects stay in browser memory and are substituted only by
the generic multipart client.

Durable asynchronous responses use `accepted` or a provider's truthful pending
state. Task, run, workflow, and artifact identities remain in sanitized
structured `data`; the assistant must not infer progress or success from their
presence.

## MCP and personal ICUHUB authorization

`build_operation_service(platform, app)` installs `McpOperationProvider`. The
provider owns live tool discovery and transport only. The core owns search,
confirmation, schema checks, fingerprints, and proposal policy.

ICUHUB discovery uses the calling user's existing personal principal and
`IcuHubMcpGateway`. Revoked, missing, or unauthorized grants do not synthesize a
catalog or global credential. API-key callers cannot execute interactive MCP
operations. Other configured MCP servers use their existing bridges and retain
operator authorization and conservative write confirmation.

Search rendering may reuse one request-local MCP snapshot, scoped by principal,
team, role, auth type, and exact grant. Every describe, invocation, and
confirmation performs live rediscovery instead. Confirmation also carries the
internal `icuhub_grant_id` stored with the session proposal; a missing, relinked,
or inactive exact grant fails closed and never falls back to a newly linked
grant. Fingerprints hash the provider spec, grant identity, instance identity,
and full server binding without serializing those private values.

## Coverage and explicit exclusions

The static coverage report counts every mounted HTTP method/path, module
capability action, and direct registry tool. Each source must produce exactly
one descriptor or an exclusion with a non-empty machine-checked reason.
Duplicate operation IDs and unclassified sources fail catalog construction.
The report exposes `route_total`, `module_action_total`, `tool_total`,
`discovered`, `exclusions`, `duplicates`, and `unclassified` for contract
audits.

Generic exclusions include:

- authentication and OAuth authorization/callback flows;
- browser-token minting and credential/secret-management routes or payloads
  whose sensitive leaves are not declared `writeOnly`;
- credential-capable deployment configuration payloads;
- chat/session and operation-catalog recursion;
- protocol upgrades, mounted non-operation applications, and documentation or
  protocol surfaces; and
- module profiles explicitly excluded by their audited contract metadata.

Opaque SecretStore references are not inline credentials. Schema properties
ending in `_secret_id`, `_secret_ref`, `_credential_id`, or `_credential_ref`
remain discoverable when they carry only those references. Opaque
handle/reference objects and HTTP JSON string leaves declared `writeOnly: true`
are also discoverable. Non-`writeOnly` inline passwords, private keys, tokens,
secrets, cookies, and credential-management routes remain excluded.

Upload, stream, download, and UI routes are classified operations, not coverage
exclusions. MCP coverage is live and caller-dependent: every currently
advertised authorized tool is included, and removed or unauthorized tools
disappear on rediscovery. No static vendor tool list is invented.

A conforming new module participates by registering its normal capability
profiles, route specifications, and tools. No Dante prompt branch, chat route,
operation registry edit, or module-specific frontend component is required.
