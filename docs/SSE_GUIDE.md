# Server-sent events guide

AILA uses Server-Sent Events for live notifications, task progress, durable session updates, and selected module streams. The endpoints do not share one cursor or replay contract. Choose the stream by resource and implement that stream's frame format exactly.

See [CHAT_OPERATIONS.md](CHAT_OPERATIONS.md) for chat commands, [API_ERRORS.md](API_ERRORS.md) for error bodies, and the [documentation index](README.md) for architecture links.

## Authentication and event access

Every stream listed here requires authentication. Most accept either an interactive-user or API-key bearer JWT; routes with a narrower role requirement apply it in addition. Do not put bearer tokens in SSE query strings.

Authorization has two layers:

1. The route resolves the caller, role, and effective team scope.
2. The route verifies access to the requested session, task, project, investigation, or campaign before opening the response.

A 404 can mean the resource is absent or outside the caller's scope. Session streams are restricted to the owning user and team. Task and scan streams use `TaskRepository` visibility. The global stream is pinned to the authenticated user and effective team. Module streams apply their own resource and role checks.

Interactive users normally send the team scope through the shared API client. `GET /events/stream` additionally accepts an authorized `team_id` query parameter because it is the shell's long-lived global stream. Conflicting header and query scopes are rejected. API-key callers cannot use a team override.

The browser uses `authorizedFetch()` and `useSseStream()` from `frontend/src/api/sse.ts`, not native `EventSource`, because the transport must set bearer and team headers. The hook parses SSE incrementally, reconnects with bounded exponential backoff, respects `Retry-After`, aborts on team-scope changes, and can send the last received event ID as a stream-specific query parameter on reconnect.

## Stream inventory

| Endpoint | Backing and purpose | Resume contract |
| --- | --- | --- |
| `GET /events/stream` | In-process user-and-team live notification fan-out | No replay; refetch affected queries after reconnect |
| `GET /scans/{run_id}/events` | Redis `ProgressStream` for a visible scan task | `last_id` or `Last-Event-ID`; defaults to replay from `0` |
| `GET /tasks/{task_id}/events` | Redis `ProgressStream` for a visible task | `last_id` or `Last-Event-ID`; defaults to replay from `0` |
| `GET /sessions/{session_id}/events` | PostgreSQL transactional outbox for one owned chat session | Non-negative `after` sequence or `Last-Event-ID` |
| `GET /vr/projects/{project_id}/events` | Database polling of typed project events | `since_iso` or composite `Last-Event-ID` |
| `GET /vr/investigations/{investigation_id}/messages/stream` | Database polling of investigation messages | `since_iso`, optional `branch_id`, or composite `Last-Event-ID` |
| `GET /malware/investigations/{investigation_id}/messages/stream` | Database polling of malware investigation messages | `since_id` message cursor |
| `GET /pentest/live/campaigns/{campaign_id}/events` | PostgreSQL transactional outbox for a visible campaign | `last_id` sequence or `Last-Event-ID`; operator role required |

Use the authenticated `/openapi.json` for any additional module streams exposed by a particular installation.

## Global live notifications

### `GET /events/stream`

Frames have an SSE `event:` line and a JSON `data:` envelope:

```text
event: session.changed
data: {"type":"session.changed","data":{"session_id":"<id>","change":"updated"},"user_id":"<id>","team_id":"<id>","timestamp":"<iso-8601>"}

: ping
```

Current shell-consumed event types include `investigation.status_changed`, `project.status_changed`, `session.changed`, and `session.message_changed`; other platform producers can use the same envelope.

The connection sends comment pings every 15 seconds and closes after 300 seconds. The client should reconnect. This is a live fan-out, not a durable journal: events emitted while disconnected are not replayed. The shell invalidates relevant TanStack Query caches after reconnect rather than treating the ring buffer as complete history.

The endpoint is rate limited, so the SPA maintains one shared subscription through `LiveEventsProvider` instead of opening one per page.

## Scan and task progress

### Endpoints

```text
GET /scans/{run_id}/events?last_id=0
GET /tasks/{task_id}/events?last_id=0
```

Progress data is JSON with `stage`, `message`, `percent`, and `timestamp` fields when supplied by the producer. Redis stream IDs are emitted on SSE `id:` lines:

```text
id: 1712345678901-0
data: {"stage":"inventory","message":"Collecting inventory","percent":25,"timestamp":"<iso-8601>"}

event: done
data: {"status":"DONE"}
```

Scan streams can also emit an initial connected frame and heartbeat/status frames while a stage is quiet. `event: done` reports the terminal task status. It is not a claim that every domain artifact is valid; fetch the task or result resource afterward.

### Cursor precedence

For both endpoints:

1. An explicit `last_id` query parameter wins. It must be `0` or `<milliseconds>-<sequence>`, at most 64 characters. Invalid values return 400.
2. Otherwise a valid `Last-Event-ID` header is used.
3. Otherwise the cursor is `0`, which replays the retained progress stream from its beginning.

Catch-up reads entries strictly after the cursor, then live reading resumes after the last replayed ID. This prevents the boundary event from being delivered twice by the normal catch-up/live handoff. Redis retention still bounds how much history exists.

### Redis unavailable

If the Redis pool is not configured, these routes return HTTP 200 with one informational SSE `data:` frame and close:

```text
data: {"message":"Redis not configured -- no progress stream available"}
```

This is an unavailable progress transport, not task completion. Poll the authoritative task or scan status instead.

## Durable session events

### Opening the stream

```text
GET /sessions/{session_id}/events?after=0
Accept: text/event-stream
```

Each event has a numeric SSE `id:` equal to its outbox sequence. The JSON body is:

```json
{
  "event_id": "event-identity",
  "stream_id": "session:session-identity",
  "sequence": 1,
  "event_type": "turn.queued",
  "payload": {},
  "created_at": "2026-01-01T00:00:00+00:00"
}
```

Current event families include `turn.*`, `assistant.delta`, `tool.*`, `question.*`, and `operation.updated`. Payloads vary by event type. Clients should ignore unknown event types safely while preserving sequence order.

`assistant.delta` carries text deltas, not independent complete messages. The durable assistant message and terminal turn state remain authoritative for history.

### Cursor rules

- `after` is a non-negative decimal sequence. Events strictly after it are replayed.
- `Last-Event-ID` uses the same sequence format when `after` is absent.
- If both are supplied, they must identify the same sequence or the route returns 400.
- Missing both starts at sequence 0 and replays retained events from the beginning.
- `Last-Event-ID` values longer than the accepted decimal range, non-decimal values, and values above the sequence ceiling return 400.

PostgreSQL rows are the payload source. Redis provides wake-up hints; if wake-ups fail, polling still delivers rows. Heartbeats are SSE comments. If the consumer falls too far behind, the server emits `event: resync` with `reason="slow_consumer"` and closes. If the cursor's successor was pruned, it emits `reason="cursor_expired"`. Replay infrastructure failure produces `event: error` with `reason="replay_unavailable"`.

On any such terminal frame, discard assumptions about continuity and replay from the beginning or re-read authoritative session state. The frontend's session event journal accepts only strictly increasing sequences and resets on resync.

### JSON replay alternative

Without `Accept: text/event-stream`, the same GET returns `DataEnvelope[SessionTurnEventsResponse]`. It accepts `after` and `limit`, where limit is 1 through 500. The body contains `events`, `next_sequence`, and `has_more`, which is useful for bounded backfill without holding a stream open.

Closing either transport does not cancel chat execution. Use the explicit turn cancellation endpoint described in [CHAT_OPERATIONS.md](CHAT_OPERATIONS.md).

## VR project and investigation streams

```text
GET /vr/projects/{project_id}/events?since_iso=<iso-8601>
GET /vr/investigations/{investigation_id}/messages/stream?since_iso=<iso-8601>&branch_id=<branch>
```

These streams poll database rows and emit typed `VREventEnvelope` JSON. Project events multiplex investigation and campaign activity. Investigation messages can optionally be filtered by `branch_id`.

Row-backed frames use a composite SSE ID:

```text
id: 2026-01-01T00:00:00+00:00|row-identity
data: {"type":"message.created","ts":"2026-01-01T00:00:00+00:00","project_id":"<id>","payload":{}}
```

Cursor precedence:

1. Explicit `since_iso` wins and selects rows with timestamps strictly newer than it. Invalid values return 422.
2. Otherwise `Last-Event-ID` resumes strictly after its `(timestamp, row ID)` position, including later row IDs sharing that timestamp.
3. Otherwise the stream starts fresh at the current time.

Malformed, naive, or overlong header cursors are ignored and treated as fresh. An explicit `since_iso` therefore overrides the reconnect header.

## Malware investigation messages

```text
GET /malware/investigations/{investigation_id}/messages/stream?since_id=<message-id>&poll_interval_s=1
```

This stream polls visible message rows and emits each message summary as a JSON `data:` frame. `since_id` names the last message the client processed. The poll interval is bounded by the route.

This endpoint does not emit the composite VR SSE IDs or the numeric outbox envelope. Reconnect using the last applicable message ID and verify current route behavior rather than applying the session or VR cursor parser.

## Pentest campaign events

```text
GET /pentest/live/campaigns/{campaign_id}/events?last_id=0
Last-Event-ID: 0
```

The route requires operator role and campaign visibility. It uses the same PostgreSQL outbox replay machinery as session events: numeric sequences, SSE `id:` lines, JSON envelopes containing `event_id`, `stream_id`, `sequence`, `event_type`, `payload`, and `created_at`, heartbeat comments, and terminal resync behavior.

An explicit `last_id` takes precedence over `Last-Event-ID`. Invalid decimal cursors return 400. PostgreSQL remains authoritative if Redis wake-ups are unavailable.

## Connection and proxy behavior

Core streaming routes use `Content-Type: text/event-stream`; platform, task, scan, and session streams set `Cache-Control: no-cache` and `X-Accel-Buffering: no`. Reverse proxies should disable response buffering and compression delays for every SSE route and allow long-lived responses.

A process-wide SSE capacity guard can reject a new connection with 503 and `Retry-After`. Existing streams remain open. Endpoint rate limits can also produce 429. Honor either header and avoid immediate reconnect loops.

The frontend treats persistent 403 and 404 as fatal for the current stream. A 401 after credential renewal is also fatal. Other failures use reconnect backoff. Consumers should additionally handle server-requested resync and terminal `done` frames according to the stream type.

## Minimal curl patterns

Assume `TOKEN` already contains a valid access token. Do not place credentials in shell history or documentation.

Replay task progress:

```bash
curl -N "http://localhost:8000/tasks/$TASK_ID/events?last_id=0" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Accept: text/event-stream"
```

Submit a durable chat turn, then follow its separate event stream:

```bash
curl -X POST "http://localhost:8000/sessions/$SESSION_ID/messages" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $MESSAGE_REQUEST_ID" \
  -d '{"content":"Summarize current findings","attachment_ids":[]}'

curl -N "http://localhost:8000/sessions/$SESSION_ID/events?after=0" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Accept: text/event-stream"
```

The POST returns 202 JSON in both cases, regardless of whether the client also intends to open SSE.

## Consumer checklist

1. Authenticate with headers and authorize the resource before interpreting frames.
2. Select the correct cursor type: Redis ID, numeric outbox sequence, VR timestamp/row ID, or malware message ID.
3. Persist the last accepted ID and resume strictly after it where supported.
4. Treat live-only global events as cache-invalidation hints, not history.
5. Parse `event:`, `id:`, comments, and multi-frame chunks with an SSE parser, not line-fragile string splitting.
6. Deduplicate replayed events by stream identity and sequence or event ID.
7. Handle `done`, `resync`, replay errors, heartbeats, disconnects, 429, and 503 explicitly.
8. Refetch authoritative resource state after terminal frames or reconnect gaps.
9. Abort streams on logout, team-scope change, and component cleanup.
10. Never cancel a durable chat turn merely because its SSE transport closed.

Related documents: [DATA_FLOW.md](DATA_FLOW.md), [COMMATRIX.md](COMMATRIX.md), [OPENAPI_NOTES.md](OPENAPI_NOTES.md), and [PLATFORM_INTERNALS.md](PLATFORM_INTERNALS.md).
