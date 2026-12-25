# Chat sessions and operations

The console assistant is built on durable sessions, ARQ-backed turns, replayable session events, and a caller-scoped operation catalog. It is part of the single React SPA and uses platform contracts rather than per-module chat dispatch.

For frame parsing see [SSE_GUIDE.md](SSE_GUIDE.md). For catalog generation see [OPENAPI_NOTES.md](OPENAPI_NOTES.md) and [PLATFORM_INTERNALS.md](PLATFORM_INTERNALS.md).

## Session and turn lifecycle

```mermaid
sequenceDiagram
    participant C as Console
    participant A as Sessions API
    participant D as PostgreSQL
    participant W as Sessions worker
    participant O as OperationService

    C->>A: Submit message with Idempotency-Key
    A->>D: Commit message, turn, attachments, and outbox event
    A->>W: Enqueue opaque turn identity
    A-->>C: 202 turn snapshot and cursor
    W->>D: Reload turn and revalidate principal
    W->>O: Discover and invoke caller-authorized operations
    W->>D: Append deltas, tools, questions, proposals, and result events
    C->>A: Replay/follow session events after cursor
    C->>A: Cancel turn, settle question, or confirm/reject action
```

The worker owns model execution. The browser owns presentation and explicit operator commands. Closing a browser tab or SSE connection never cancels the turn. The API completes the queue handoff before sending 202; an enqueue failure prevents the 202 response. Because the turn commit precedes enqueue, clients should inspect durable turn state before retrying after that failure.

## Session API map

All routes require an authenticated caller and an owned session in the effective team scope.

| Route | Purpose |
| --- | --- |
| `GET`, `POST /sessions` | List or create caller-owned sessions |
| `GET`, `PATCH`, `DELETE /sessions/{session_id}` | Read, rename/archive, or delete a session |
| `GET /sessions/{session_id}/export` | Export session, messages, turns, questions, attachments, and events |
| `GET /sessions/{session_id}/messages` | Read paginated durable message history |
| `POST /sessions/{session_id}/messages` | Durably submit one turn; successful queue handoff returns JSON HTTP 202 |
| `GET /sessions/{session_id}/turns` | Read active and latest turn snapshots |
| `GET /sessions/{session_id}/turns/{turn_id}` | Read authoritative turn state and pending question |
| `POST /sessions/{session_id}/turns/{turn_id}/cancel` | Request fenced cancellation |
| `GET /sessions/{session_id}/events` | Replay events as JSON or replay/follow them as SSE |
| `POST /sessions/attachments` | Stage an unbound attachment for parsing |
| `GET`, `DELETE /sessions/attachments/{attachment_id}` | Read metadata or remove an eligible unbound attachment |
| `GET /sessions/attachments/{attachment_id}/chunks` | Read bounded extracted text from a ready attachment |
| `GET /sessions/attachments/{attachment_id}/download` | Download verified raw bytes from a ready attachment |

Attachments are bound by `attachment_ids` during message submission. They must be ready, unexpired, unbound, and owned by the same caller and team. Binding occurs in the same transaction as the user message and turn.

## Message submission and idempotency

Request:

```http
POST /sessions/{session_id}/messages
Content-Type: application/json
Idempotency-Key: client-generated-request-id

{"content":"Summarize current findings","attachment_ids":[]}
```

Response:

```json
{
  "data": {
    "turn": {
      "turn_id": "turn-identity",
      "status": "queued",
      "attempt": 1,
      "task_id": "task-identity"
    },
    "message": {
      "message_id": "message-identity",
      "role": "user",
      "content": "Summarize current findings"
    },
    "cursor": 1,
    "created": true
  },
  "error": null,
  "meta": {}
}
```

The actual turn schema also includes session, user message, optional assistant message, timestamps, and error fields. The response is not an assistant answer and not a token stream.

`Accept` does not change execution. Follow `GET /sessions/{session_id}/events` for deltas and status.

Idempotency behavior is session-scoped:

- Reusing a key with identical content and attachments returns the existing turn with `created=false` and does not duplicate the user message.
- Reusing it with different content or attachments returns 409.
- Reusing it for a failed or cancelled turn requeues that same logical turn with an incremented attempt when no other turn is active.
- A session permits one active turn. A different submission during an active turn returns 409.

Always generate a new key for a genuinely new user message. Do not retry automatically after an unknown queue outcome without first reading turn state by idempotency identity.

## Turn state and controls

Public turn statuses are:

| Status | Meaning |
| --- | --- |
| `queued` | Durable turn is waiting for or being handed to the sessions worker |
| `running` | The worker owns the current attempt |
| `waiting_for_user` | A durable operator question blocks continuation |
| `cancelling` | Cancellation was requested and the worker is being stopped |
| `completed` | The worker committed successful completion |
| `failed` | The current attempt ended with a recorded failure |
| `cancelled` | The turn reached an authoritative cancelled state |

`POST .../cancel` can include `{"expected_attempt": 1}`. If omitted, the server uses the current attempt after loading the turn. A stale attempt or invalid state returns 409. Cancellation is not inferred from an aborted HTTP request.

The sessions worker revalidates the principal on every attempt. Execution fails closed if the account or key is revoked, role or home team changed, team membership is no longer valid, or an exact personal ICUHUB grant changed.

## Durable operator questions

A model-initiated blocking question stores its prompt, options, freeform policy, provider tool-call identity, and continuation checkpoint. The turn becomes `waiting_for_user`.

Controls are:

```text
GET  /sessions/{session_id}/turns/{turn_id}/questions/{question_id}
POST /sessions/{session_id}/turns/{turn_id}/questions/{question_id}/answer
POST /sessions/{session_id}/turns/{turn_id}/questions/{question_id}/decline
POST /sessions/{session_id}/turns/{turn_id}/questions/{question_id}/cancel
```

An answer body supports bounded `selected_option_ids`, optional `freeform_text`, and explicit `decline` or `cancel` flags. Decline uses `{"declined": true}`. Answer and decline queue the same logical turn from its stored checkpoint with a new attempt. Question cancellation settles the question and cancels the owning turn.

Repeating an identical settlement returns the existing settlement and continues the fenced turn. A different response after settlement, a stale attempt, or an invalid turn state returns 409.

## Operation discovery

`OperationService` generates one platform-owned catalog from:

- mounted HTTP routes and their OpenAPI contracts;
- registered module capability actions;
- direct tools in the `ToolRegistry`;
- live MCP providers visible to the calling principal.

It is not another module registry. A conforming module participates through its normal profiles, routes, and tools without a Dante prompt branch or module-specific chat frontend.

Discovery routes are:

```text
GET /operations?query=&module_id=&origin=&limit=20&offset=0
GET /operations/{operation_id}
```

Search returns bounded `items`, the matching `total`, and module/origin facets. `limit` is 1 through 100. Describe returns one full descriptor. Neither route executes an operation.

Descriptors contain a stable namespaced `operation_id`, origin, attribution, discovery text, examples, JSON Schemas, risk, delivery, role/grant requirements, trusted binding, presentation, and fingerprint. Origins are `module_action`, `http`, `tool`, and `mcp`.

HTTP arguments keep locations separate:

```json
{
  "path": {"investigation_id": "investigation-identity"},
  "query": {"include_closed": false},
  "body": {"title": "Example"}
}
```

## Invocation and operator controls

Execution belongs to durable session actions:

| Route | Behavior |
| --- | --- |
| `POST /sessions/{session_id}/operations/{operation_id}/invoke` | Execute an immediately permitted read or persist an exact proposal |
| `GET /sessions/{session_id}/actions/{action_id}` | Read durable proposal or execution state |
| `POST /sessions/{session_id}/actions/{action_id}/reject` | Reject an unconfirmed pending proposal |
| `POST /sessions/{session_id}/actions/{action_id}/confirm` | Claim and execute the exact stored proposal once |

Invocation accepts `{"arguments": {...}}`. Use an `Idempotency-Key` for safe request replay. Reusing that key for a different operation or payload returns a conflict.

### Immediate reads and proposals

An operation can execute without confirmation only when its resolved policy permits it: risk is `read`, approval is `never`, and it has no declared secure inputs. Other operations return `awaiting_confirmation` and an `OperationProposal`.

The proposal contains the trusted descriptor, canonical arguments, and fingerprint. It is stored as a session operation action with a derived idempotency identity. It does not mean execution occurred.

Direct tools preserve their tool policy. `operator_invocable` controls operator eligibility; undeclared tools require a platform administrator without team scope. Only an explicit `read_only is True` tool declaration permits read treatment. Tool invocation calls the registered `forward()` implementation and its normal audit path.

### Confirmation

Confirmation:

1. Locks and verifies the session action and caller identity.
2. Requires the same user and team and rejects changed role or authentication type.
3. Atomically marks an unconfirmed action running and commits that claim before provider execution.
4. Rediscovers the descriptor and rechecks role, exact grant, arguments, and fingerprint.
5. Executes the trusted adapter and persists a truthful result and operation event.

Schema, policy, binding, live MCP specification, or grant drift returns `conflict`; request a fresh proposal. Concurrent or repeated confirmation observes the existing running or terminal action and does not replay the provider.

Reject applies only to an unconfirmed pending proposal. It does not cancel an executing operation.

### Truthful outcomes

Operation result statuses include `ready`, `completed`, `accepted`, `awaiting_confirmation`, `requires_ui`, `pending`, `queued`, `running`, `pending_approval`, `failed`, `denied`, `cancelled`, `conflict`, and `unknown`.

- `accepted`, `queued`, `pending`, and `running` are not completion.
- Task, run, workflow, and artifact IDs are references for further observation, not success evidence.
- Local validation failures and explicit terminal provider failures are `failed`.
- After a confirmed call may have produced an external side effect, an interruption is `unknown` and not automatically retryable.
- A conflict response can use HTTP 409 while retaining the structured `DataEnvelope[OperationInvocationResponse]` body.

## Trusted execution adapters

### HTTP JSON

HTTP operations execute through an in-process ASGI request to their trusted method and path. Real FastAPI dependencies and middleware run. Only request-scoped authorization, cookie, API-key, and CSRF headers are forwarded; idempotency and correlation are propagated where supported. Responses are size-bounded, JSON-decoded only for JSON content, sanitized, and returned with their actual status.

### Module actions

Module operations call `AILAPlatform.execute_action()` with the exact action ID, payload, options, and caller operation context. No module-specific dispatch condition is embedded in the operation service.

### MCP and personal ICUHUB grants

Live MCP descriptors are rediscovered for describe, invoke, and confirm. Interactive MCP operations require user authentication; API-key callers cannot execute them. Personal ICUHUB operations use the caller's active exact grant, not a global credential or a newly linked substitute. Revoked, missing, relinked, or unauthorized grants fail closed.

### Browser delivery

Upload, stream, download, and UI-bound operations are not coerced into JSON ASGI execution. After required confirmation they return `requires_ui` with the trusted descriptor and canonical arguments. The generic browser client performs the direct handoff. Client-reported transfer completion is not persisted by the operation core as backend success.

## Secure HTTP JSON inputs

An HTTP JSON string leaf marked `writeOnly: true`, commonly generated from `SecretStr`, is a declared secure input. The chat UI collects it in a masked field. Secrets must not be requested or supplied as ordinary chat text.

Before a proposal is persisted, declared secret values are replaced with metadata-only salted SHA-256 commitments. Confirmation supplies plaintext separately:

```json
{
  "secrets": {
    "/body/credential_imports/0/value": "plaintext-entered-in-masked-field"
  }
}
```

Pointers are rooted at the operation arguments. The backend requires exactly the declared pointer set and verifies each value against the stored commitment. Verified values exist only in memory for execution. Plaintext is not written to session operation rows, messages, errors, or logs. The commitment is neither encryption nor a reusable credential handle.

Secure delivery is supported only for HTTP JSON operations. MCP, module, direct-tool, upload, stream, download, UI, and non-JSON secure deliveries reject rather than switching transports or leaking values. Undeclared credential-shaped arguments are also rejected. Opaque `_secret_id`, `_secret_ref`, `_credential_id`, and `_credential_ref` values remain references, not inline credentials.

Multipart arguments persist metadata-only binary placeholders:

```json
{
  "__aila_binary__": {
    "name": "sample.bin",
    "size": 1234,
    "media_type": "application/octet-stream"
  }
}
```

A placeholder is valid only at a schema-declared binary position. Real `File` objects remain in browser memory and are inserted by the generic multipart handoff.

## Coverage and exclusions

Static catalog construction accounts for every mounted HTTP method/path, module capability action, and direct registry tool as either one descriptor or an exclusion with a reason. Duplicate IDs and unclassified sources fail validation. The coverage report exposes source totals, discovered count, exclusions, duplicates, and unclassified entries without turning those counts into a public stability guarantee.

Exclusions cover authentication and OAuth flows, undocumented or protocol surfaces, mounted non-operation applications, chat/operation recursion, unsafe inline-secret or credential-management payloads, credential-capable deployment configuration, and module profiles with an explicit audited exclusion. Uploads, streams, downloads, and UI routes are classified deliveries rather than automatic exclusions.

MCP coverage is live and caller-dependent. A tool appears only while currently advertised and authorized; removed or unauthorized tools disappear on rediscovery.

## Frontend responsibilities

The shared SPA should:

1. Submit messages with stable request idempotency keys and render the returned turn, not an invented answer.
2. Replay session events from the returned cursor and reconcile durable message history.
3. Keep transport state separate from turn state; reconnecting or closing SSE does not execute controls.
4. Use the generic operation descriptor to render arguments, risk, delivery, and confirmation.
5. Confirm or reject a specific durable action and display `unknown` without offering an unsafe automatic retry.
6. Keep secure values and files out of chat text and use the secure confirmation or browser handoff contract.
7. Refetch authoritative task, operation, and resource state after accepted or terminal notifications.

Related documents: [ARCHITECTURE.md](ARCHITECTURE.md), [LLD.md](LLD.md), [DATA_FLOW.md](DATA_FLOW.md), [API_ERRORS.md](API_ERRORS.md), and [documentation index](README.md).
