# AILA Data Flow Design

[Documentation index](README.md) | [High-level design](HLD.md) | [Low-level design](LLD.md) | [Topology](TOPOLOGY.md) | [Communication matrix](COMMATRIX.md)

## Scope and notation

These flows describe current payload movement and durability. Rectangles are processes, cylinders are data stores, and external nodes are separately operated entities. A queue arrow means accepted work, not completed domain work. Optional integrations appear only on paths that use them.

Primary sources are [sessions.py](../src/aila/api/routers/sessions.py), [chat.py](../src/aila/platform/tasks/chat.py), [turn_runner.py](../src/aila/platform/agents/turn_runner.py), [icuhub.ts](../frontend/src/api/icuhub.ts), [icuhub_gateway.py](../src/aila/platform/mcp/icuhub_gateway.py), and [automation/runner.py](../src/aila/platform/automation/runner.py).

## Context and data-store classification

```mermaid
flowchart LR
    User[External: operator] --> Browser[Browser console]
    Client[External: API client] --> API[AILA API]
    Browser --> API
    Browser -. credentials and connector config .-> Hub[External: ICUHUB]
    API --> Workers[AILA workers]
    Workers --> Tools[External: MCP, LLM, SSH, targets, vendors]
    API --> PG[(PostgreSQL)]
    API --> Redis[(Redis)]
    Workers --> PG
    Workers --> Redis
    API --> Files[(Shared files)]
    Workers --> Files
    API --> Hub
    Workers --> Hub
```

| Store or entity | Data owned there | Secret classification |
|---|---|---|
| PostgreSQL | Users/teams, sessions/messages/turns, operation proposals, tasks/cursors, module records, outbox events, schedules, configuration, grant/connection metadata, ciphertext secret records, report/evidence metadata. | Contains password/API-key/refresh hashes and ciphertext, but recoverable provider/connector secrets are not stored as plaintext by `SecretStore`. Domain transcripts and findings can still be sensitive. |
| Redis | ARQ jobs and status keys, task coordination, idempotency responses, JWT denial, event wakeups, config invalidation, health and dead-letter data. | May contain task JSON and cached non-token HTTP responses. Token-bearing/no-store responses are excluded from idempotency caching. Do not use it as the only durable record. |
| Shared filesystem | Keyring, source/sample staging, raw attachments, generated reports/PDFs, sealed or explicitly plaintext evidence, backups. | Keyring is master secret material. Source, samples, attachments, reports, and plaintext evidence are sensitive content and need filesystem ACLs and shared-path controls. |
| Browser memory/storage | In-memory AILA access token and generations; workstream/team UI state in browser storage. | AILA refresh token is HttpOnly. ICUHUB browser tokens and connector secret drafts are not put in React query state, cookies, or browser storage. URL fragments temporarily carry email capabilities until consumed and removed. |
| ICUHUB | Account/consent state, connector configuration and credentials, personal grants, vendor connection state. | Vendor credential values and connector secrets belong here, not in AILA grant metadata. AILA's deployment client secret is separately sealed in AILA `SecretStore`. |
| LLM/vendor services | Prompt/context/completion payloads and provider-side logs according to operator configuration. | Treat source, evidence, tool results, and arguments sent to a provider as external disclosure. AILA redacts designated secure operation inputs but does not make arbitrary domain content non-sensitive. |
| Analyzer/sandbox/target | Evidence directories, tool output, execution state, remote artifacts, target responses. | Separate security domains. SSH credentials use references/sealed storage; remote evidence remains there unless explicitly retrieved. |

## Chat and session flow

```mermaid
sequenceDiagram
    actor U as Operator
    participant B as Browser
    participant A as FastAPI sessions router
    participant D as PostgreSQL
    participant R as Redis/ARQ sessions
    participant W as Sessions worker
    participant L as LLM and operation providers

    U->>B: Message, attachments, Idempotency-Key
    B->>A: POST /sessions/{id}/messages with bearer, team and content
    A->>D: Lock session; validate turn key/hash and active-turn fence
    A->>D: Commit user message, queued turn, bindings, outbox event
    A->>R: Enqueue opaque turn identity on sessions track
    A-->>B: JSON 202 with queued turn, attempt, message and cursor
    W->>R: Accept exact task
    W->>D: Reload turn, principal snapshot, history, attachments
    W->>D: Revalidate live user/key, role, team, exact grant
    W->>D: start_turn with expected attempt; checkpoint provider state
    W->>L: Authorized prompt/history/operation context
    L-->>W: Deltas, tool/operation requests, questions, final reply
    W->>D: Deltas/events, proposals, checkpoints, assistant message, terminal state
    B->>A: GET /sessions/{id}/events with after or Last-Event-ID
    A->>D: Replay durable outbox after cursor
    A-->>B: Bounded JSON page or SSE frames; resync on slow/expired consumer
```

Key rules:

- The browser disconnect does not cancel the worker. Cancellation is a durable turn transition and worker acknowledgement.
- Message submission is always JSON HTTP 202. Event negotiation belongs only to the read-only events GET: bounded JSON by default, SSE when requested.
- The turn key covers session, user, content, and ordered attachment identity. Reuse with different content conflicts. One active turn per session is enforced with row locks and a uniqueness backstop.
- Expected attempt fences every checkpoint, event, completion, failure, and cancellation write. Stale attempts cannot overwrite a newer retry.
- Raw attachments use shared files; parsed chunks and public metadata use PostgreSQL. Binding requires ready, unexpired, same-owner/team objects and commits with the turn.
- Redis wakes durable session readers, but PostgreSQL supplies their event payloads. Queue acceptance and assistant completion are separate states.
- Other event surfaces are not the same transport: `/events/stream` is process-local user/team fanout with Redis domain-event bridging and five-minute connections; task/scan progress uses Redis Streams. Neither replaces the durable session outbox.

## Reasoning and tool flow

```mermaid
flowchart TD
    Start[Workflow invokes branch turn] --> Load[Load investigation, branch, case state, steering, prior outcomes]
    Load --> Auth[Resolve authorized tools, prompt version, persona and model role]
    Auth --> Key[Hash investigation + branch + turn + prompts]
    Key --> Cache{Unexpired LLM decision in PostgreSQL cache?}
    Cache -->|yes| Decision[Validate cached ReasoningTurnDecision]
    Cache -->|no| LLM[External configured LLM]
    LLM --> Decision
    Decision --> Persist[Persist decision, messages, case-state update and cache]
    Persist --> Action{Action}
    Action -->|reasoning or recall| Next[Next durable turn or workflow state]
    Action -->|tool_run| Parse[Parse bounded server.tool command]
    Parse --> Allow[Module allowlist, live catalog, schema and argument checks]
    Allow --> MCP[audit_mcp, android_mcp, REA, reverser_belt, knowledge or ICUHUB]
    MCP --> Result[Persist raw tool message and bounded observable delta]
    Result --> Next
    Action -->|submit| Gates[Module submit and evidence gates]
    Gates --> Outcome[Persist canonical outcome or rejection feedback]
    Outcome --> Next
```

Durable reasoning data is branch `case_state_json`, branch messages, outcomes, and the LLM idempotency table. Tool payloads and observable deltas are evidence records, not transient stdout. Reserved observable namespaces belong to tools and engine directives; agent scratchpad is bounded.

An LLM cache hit prevents a duplicate model request after a crash. It does not roll back or deduplicate a subsequent external tool side effect. ToolRouter reroutes only infrastructure failures to another eligible instance. An application error from a healthy tool remains the tool's semantic result.

ICUHUB tool calls use the exact task-bound personal grant and derive an action idempotency key from grant, tool, namespace, and canonical arguments. Accepted/pending/approval states stay nonterminal. `outcome_unknown` goes to reconciliation rather than automatic success or blind replay.

## ICUHUB direct-credential flow

### Account link and grant metadata

```mermaid
sequenceDiagram
    actor U as Operator
    participant B as AILA browser Settings
    participant A as AILA API
    participant S as AILA SecretStore/PostgreSQL
    participant H as External ICUHUB

    U->>A: God-tier deployment client configuration
    A->>S: Seal client secret; store only secret reference and nonsecret endpoints
    U->>B: Start personal link
    B->>A: POST /me/integrations/icuhub/link
    A->>A: Create state, nonce, PKCE verifier/challenge
    A-->>B: Authorization URL + encrypted 10-minute HttpOnly transaction cookie
    B->>H: Direct account sign-in/signup/recovery/verification/consent JSON
    H-->>B: Authorization result for exact allowed AILA callback
    B->>A: Callback code + state + existing AILA refresh cookie
    A->>H: Server-side code exchange with PKCE
    A->>S: Persist opaque subject/grant/scopes and nonsecret metadata
    A-->>B: 303 to Settings with linked or link_failed marker
```

AILA account passwords, email capability tokens, PKCE verifier, authorization code, and vendor credentials are not saved as ordinary grant metadata. The transaction cookie is encrypted, short-lived, and cleared on callback. Email verification/recovery capabilities arrive in the AILA URL fragment, are consumed by the connector, and are removed from browser history before direct use.

### Direct connector credential and configuration calls

```mermaid
sequenceDiagram
    participant B as Browser connector client
    participant A as AILA API token broker
    participant D as AILA grant metadata
    participant H as External ICUHUB
    participant V as External connector vendor

    B->>A: POST browser-token with required management scope
    A->>D: Resolve exact user + effective team + active grant
    A->>H: Broker a scoped 1-300 second token
    A-->>B: Fresh token + validated ICUHUB service URL, no-store
    B->>H: Direct CORS request: Bearer, credentials omit, redirect error
    Note over B,H: Connection config and inline secret values cross this direct hop only
    H->>V: Vendor validation, OAuth, sync, or operation as configured
    H-->>B: Sanitized operation result or explicit approval/error
    B->>B: Clear secret inputs; never persist browser token
```

Every direct call requests a fresh token. The client checks identity/team generations around asynchronous steps, exact origin, required scope, and token lifetime. Mutations are not retried under another identity/token. Public connector catalogs/manifests are fetched without user credentials. Credential rotation follows the same direct path.

Agent-side ICUHUB MCP is different: an AILA worker calls ICUHUB MCP HTTP with a brokered token. In both patterns AILA stores grant ids, subjects, scopes, connection status, configured-secret field names, and health metadata, not the vendor secret values.

## Ingestion and evidence flows

### Source and sample ingestion

```mermaid
flowchart LR
    Upload[Browser upload, URL, Git or source descriptor] --> Validate[Module API validates owner, team and input]
    Validate --> Stage[Shared VR staging or content-addressed malware sample/source storage]
    Validate --> Target[PostgreSQL target/project row and MCP handles]
    Stage --> Queue[Module ingestion task]
    Target --> Queue
    Queue --> Prepare[Worker resolves shared absolute path]
    Prepare --> Remote{Target kind}
    Remote -->|source| Audit[audit_mcp index/read]
    Remote -->|binary or APK| RE[REA, reverser_belt, android_mcp]
    Remote -->|remote workstation| SSH[SSH staging/build tools]
    Audit --> Obs[Ingestion observations and source handles]
    RE --> Obs
    SSH --> Obs
    Obs --> DB[(Module target/observation/artifact rows)]
    Obs --> Investigate[Investigation workflow]
```

VR requires configured shared source staging for paths used by API, workers, and MCP. Malware uploads are content-addressed by hash; analysis workers and binary middleware resolve the stored path or binary id. Filesystem visibility is an operational prerequisite, not inferred from a committed target row.

### Forensics and live evidence

Forensics intake records project/evidence metadata and executes analyzer-side tools over SSH/SFTP. Disk, memory, network, log, and binary outputs become normalized artifact/lead/step/answer/writeup rows with provenance. Evidence stays on the analyzer unless an explicit retrieval pulls a file back; retrieved content and hashes are checked by the retrieval/hash-ledger path.

Pentest target transport and live actions produce observations, traffic, findings, and immutable evidence locators. Raw payloads are separated from secret-free normalized events. Sealed evidence uses `EvidenceStore`; deployments can explicitly select the plaintext evidence profile where content search requires it. Both profiles retain metadata and team/module authorization boundaries.

```mermaid
flowchart TD
    Evidence[Remote evidence or target response] --> Normalize[Normalize metadata and provenance]
    Evidence --> Raw{Evidence profile / owning service}
    Raw -->|sealed| Seal[AES-GCM framed file + EvidenceArtifactRecord]
    Raw -->|plaintext| Plain[Plaintext content-addressed object + metadata]
    Raw -->|analyzer retained| Remote[Remote path + hash/provenance only]
    Normalize --> Domain[(Findings, observations, artifacts, leads, answers)]
    Seal --> Domain
    Plain --> Domain
    Remote --> Domain
    Domain --> Review[Agent review, operator query, report/export]
    Seal --> Review
    Plain --> Review
```

## Task, automation, and report flow

```mermaid
sequenceDiagram
    participant S as Schedule/API caller
    participant A as API automation runner
    participant D as PostgreSQL
    participant R as Redis/ARQ
    participant W as default or module worker
    participant X as Module action and external providers
    participant F as Shared report/artifact files

    S->>D: Enabled schedule with action, revision, executor, optional grant
    A->>D: Recover orphans; select due schedule and exact occurrence
    A->>R: Acquire occurrence lock
    A->>D: Insert unique schedule+occurrence run; coalesce older misses
    A->>D: Validate and claim current schedule revision
    A->>R: Submit deterministic task to default track
    A->>D: Persist task id and submitted occurrence outcome
    W->>D: Admit exact task, occurrence and schedule revision
    W->>X: Invoke module action with reauthorized identity
    X-->>W: Domain result, pending state or typed failure
    W->>D: Commit domain rows and occurrence outcome
    opt Declared report work
        W->>R: Submit reporting task
        W->>D: Read committed run/findings/narrative
        W->>F: Atomically write JSON/PDF bytes
        W->>D: Upsert report/task artifact metadata
    end
    S->>D: Read truthful schedule, task, domain and artifact status
```

Automation runs on the API supervisor's 60-second base tick. Redis locks reduce competing runners; the database occurrence uniqueness constraint is the backstop. Deterministic task identity and `preserve_on_ambiguous` prevent an unknown Redis outcome from causing a replacement job. `submitted` is not `completed`.

The action executes on `default`; module-specific continuations use their declared queues. PDF/report tasks use `reporting` where declared. Reports are derived from committed domain state, then file bytes and metadata are stored. A report pointer without its shared file is not a downloadable report.

## Secret versus metadata checklist

| Flow | Secret or sensitive payload | Permitted durable metadata/reference |
|---|---|---|
| AILA login | Password at login, access/refresh JWTs, CSRF value | Argon2id password hash, refresh-token hash, user/role/team/session ids, access JTI denial with remaining TTL |
| API keys | Plain key only at creation/use | Bcrypt hash, bounded prefix, owner/role/revocation metadata |
| Chat work | Message/evidence content sent to selected providers; auth headers only in request-scoped operation context | Turn id, request hash, role/team/grant snapshot, checkpoints, proposals and task id; no auth bytes in chat ARQ payload |
| SecretStore consumers | Provider/SSH/deployment-client plaintext during encrypt/decrypt/use | Ciphertext, nonce, algorithm, key version, hint, secret id/reference; keyring remains separate |
| ICUHUB browser management | Account passwords/capabilities, fresh browser tokens, connector secret values | Grant id/subject/scopes/status, connection ids, health, allowed operations, configured-secret field names |
| Evidence | Raw disk/memory/traffic/target payload and retrieved evidence | Artifact id, owner/team/module, stream, offset, length, SHA-256, storage locator, profile and key version |
| Reports/exports | Findings, narratives, raw evidence included by export policy | Run/task/report ids, artifact type/path, team, timestamps and completion state |

Related contracts: [SECURITY_MODEL.md](SECURITY_MODEL.md), [DATA_PROTECTION.md](DATA_PROTECTION.md), [CHAT_OPERATIONS.md](CHAT_OPERATIONS.md), and [ICUHUB_SELF_SERVICE_ONBOARDING.md](ICUHUB_SELF_SERVICE_ONBOARDING.md).
