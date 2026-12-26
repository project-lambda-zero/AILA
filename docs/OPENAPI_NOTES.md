# OpenAPI notes

The generated OpenAPI document is the authoritative inventory of mounted platform and module HTTP routes. This guide explains AILA's response, streaming, documentation-access, and operation-catalog conventions. See [API_ERRORS.md](API_ERRORS.md) for the complete error behavior and the [documentation index](README.md) for related architecture documents.

## Accessing the schema

With the API on its default local listener:

- Swagger UI: `http://localhost:8000/docs`
- ReDoc: `http://localhost:8000/redoc`
- JSON schema: `http://localhost:8000/openapi.json`

All three require a valid user or API-key bearer token. They are explicitly registered by `create_app()` because FastAPI's default public documentation routes are disabled. The OAuth2 redirect helper used by Swagger is authenticated as well.

Do not treat the schema as a public unauthenticated discovery surface in deployment.

## How the schema is composed

`create_app()` mounts platform-owned routers and then calls the same cached module-factory discovery used by the runtime. Each module's `route_specs()` supplies a prefix and deferred router factory. Consequently:

- a conforming module route appears without editing a central OpenAPI router list;
- a disabled or invalid module does not contribute a partial schema;
- the generated document reflects the modules that actually mounted in that process;
- route, router, and operation counts are derived data and should not be hard-coded in documentation or clients.

The `/metrics` mounted ASGI application and documentation helper routes are not ordinary module operation endpoints.

## Success envelopes

Many JSON routes declare `DataEnvelope[T]`:

```json
{
  "data": {},
  "error": null,
  "meta": {}
}
```

- `data` contains the route payload.
- `error` is null on a successful wrapped response.
- `meta` is an object. Paginated lists commonly place `total`, `offset`, and `limit` there.

Some routes return a concrete response model directly, a file, a redirect, or a stream. Always inspect the selected operation's `response_model` and `responses` rather than wrapping or unwrapping every response by assumption.

Operation invocation is another important distinction: HTTP 200 can contain a nested result such as `awaiting_confirmation`, `accepted`, `requires_ui`, `failed`, or `unknown`. The transport status does not replace that domain status.

## Error schemas

Two main error bodies coexist:

```text
ErrorResponse = { detail, code, errors }
ErrorEnvelope = { code, message, hint, trace_id }
```

`HTTPException` uses `ErrorResponse`. Typed `AILAError`, request validation, body-size rejection, and the generic typed handler use `ErrorEnvelope`. An outer exception middleware can still emit the 500 `ErrorResponse`. Rate limiting uses slowapi's handler.

Middleware short-circuits add JSON variants that are not complete versions of either shape: team-context rejection emits only `detail`; idempotency 409 responses emit `detail` and `code` without `errors`; CSRF rejection emits `detail` and non-null `code="csrf_invalid"`.

Individual route `responses` need not enumerate every middleware-generated failure. API clients therefore need to support both route envelopes and the middleware variants even when a particular OpenAPI operation lists only one shape. The full selection and redaction rules are in [API_ERRORS.md](API_ERRORS.md).

## Declaring route responses

Prefer an explicit `response_model` for normal JSON responses. Use `responses` when an endpoint has multiple success statuses, several media types, a stream, or a response that cannot be represented by one model.

For a streaming response, document the media type and frame contract rather than claiming the stream is a JSON array:

```python
@router.get(
    "/resources/{resource_id}/events",
    response_class=StreamingResponse,
    responses={
        200: {
            "description": "Replayable resource events",
            "content": {
                "text/event-stream": {
                    "schema": {
                        "type": "string",
                        "description": "SSE frames with id and JSON data fields.",
                    }
                }
            },
        }
    },
)
```

For dual status responses, declare each status and its model. For downloads and uploads, declare the actual media types and binary schema positions. Do not publish placeholder response models that imply fields the route never returns.

## Chat and streaming schema

`POST /sessions/{session_id}/messages` is a JSON-only durable submission endpoint returning HTTP 202. `Accept: text/event-stream` on that POST does not produce a token stream.

The streaming companion is `GET /sessions/{session_id}/events`:

- with `Accept: text/event-stream`, it returns an SSE response;
- without that accept type, it returns a bounded JSON `DataEnvelope[SessionTurnEventsResponse]` page.

This dual behavior belongs in the route's OpenAPI declaration and client code. See [SSE_GUIDE.md](SSE_GUIDE.md) for cursors and frame schemas and [CHAT_OPERATIONS.md](CHAT_OPERATIONS.md) for turn execution.

## Operation-catalog use of OpenAPI

`OperationService` reads mounted `APIRoute` objects and their OpenAPI documents to generate HTTP operation descriptors. It derives:

- operation identity from OpenAPI `operationId` or FastAPI's unique route ID;
- separate `path`, `query`, and `body` input sections;
- output schemas from the selected success response;
- JSON, task, upload, stream, download, and UI delivery;
- read, write, destructive, external, and sensitive risk;
- authentication and role requirements from route dependencies where declared.

A JSON delivery with a 202 success response is classified as task delivery. Streaming response classes and `text/event-stream` content identify stream delivery. Multipart and octet-stream request content identifies upload delivery.

Supported documentation extensions include:

| Extension | Purpose |
| --- | --- |
| `x-aila-examples` | Examples shown in operation discovery |
| `x-aila-delivery` | Explicit delivery override using a supported delivery value |
| `x-aila-risk` | Explicit risk override using a supported risk value |
| `x-aila-sensitive` | Mark a schema as sensitive so unsafe generic exposure is rejected |

Standard OpenAPI `writeOnly: true` on a string leaf declares a secure HTTP JSON input. This keeps the operation discoverable while invoking the secure confirmation flow. Secret-shaped non-write-only leaves and sensitive credential-management surfaces can be excluded instead. Opaque secret or credential references are not the same as inline secret values.

OpenAPI component references are resolved for catalog input and output schemas. Missing or cyclic references are not replaced with invented fields. Operation coverage records exclusions, duplicates, and unclassified sources; duplicate IDs must be fixed rather than hidden.

See [CHAT_OPERATIONS.md](CHAT_OPERATIONS.md) for execution, confirmation, and secure-input rules.

## Documentation checklist for API changes

1. Declare accurate request and response models, status codes, and media types.
2. Give every route a useful summary and stable operation ID behavior.
3. Document stream frames and cursor parameters on SSE routes.
4. Preserve both route error envelopes, the documented middleware variants, and safe route-authored `HTTPException.detail` text.
5. Mark explicit operation risk or delivery only when method and media-type inference is insufficient.
6. Use `writeOnly` and `SecretStr` for eligible HTTP JSON secret inputs; do not make secrets ordinary chat text.
7. Regenerate and inspect `/openapi.json` with the modules used by the target deployment. Confirm new routes and schemas appear and operation coverage has no duplicate or unclassified source.
8. Update [API_ERRORS.md](API_ERRORS.md), [SSE_GUIDE.md](SSE_GUIDE.md), or [CHAT_OPERATIONS.md](CHAT_OPERATIONS.md) when their public contract changes.

Related design documents: [ARCHITECTURE.md](ARCHITECTURE.md), [LLD.md](LLD.md), [COMMATRIX.md](COMMATRIX.md), and [DATA_FLOW.md](DATA_FLOW.md).
