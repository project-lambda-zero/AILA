# API errors and redaction

AILA has two principal route error envelopes plus middleware-specific JSON variants. The exception or middleware path, not the HTTP status alone, determines the shape. Clients must handle the documented variants and use the live [OpenAPI schema](OPENAPI_NOTES.md) for route-specific success and response declarations.

## Envelope selection

| Source | HTTP behavior | Body |
| --- | --- | --- |
| `fastapi.HTTPException` raised by a route or dependency | Preserves the exception status and headers | `ErrorResponse`: `detail`, `code`, `errors` |
| Typed `AILAError` subclass | Uses its declared `http_status`, or 500 if the class does not declare one | `ErrorEnvelope`: `code`, `message`, `hint`, `trace_id` |
| FastAPI `RequestValidationError` | 422 | `ErrorEnvelope` with `code="VALIDATION_ERROR"` |
| Request body exceeds the configured limit | 413 | `ErrorEnvelope` with `code="PAYLOAD_TOO_LARGE"` |
| Team-context middleware rejects the request | Middleware status | Direct JSON containing only `detail` |
| Idempotency middleware detects a conflict | 409 | Direct JSON with `detail` and `code`; no `errors` field |
| CSRF middleware rejects a cookie-authenticated mutation | 403 | Direct JSON with `detail` and non-null `code="csrf_invalid"` |
| Otherwise-unhandled exception | 500 | `ErrorEnvelope` from the generic handler, or `ErrorResponse` if the outer middleware catches it first |

Slowapi rate-limit responses are produced by the framework's rate-limit handler. A 429 can therefore have a framework-specific body and `Retry-After`; do not infer an AILA envelope solely from that status.

## `ErrorResponse`

Routes and authentication dependencies that raise `HTTPException` return:

```json
{
  "detail": "Human-readable route or dependency message",
  "code": null,
  "errors": null
}
```

Fields:

- `detail` is the route-authored exception detail. It must be safe for the caller and must not contain credentials, provider responses, SQL, stack traces, or sensitive local paths.
- `code` is normally `null` on this path.
- `errors` is normally `null`. Request validation no longer uses this shape because `RequestValidationError` is handled as `ErrorEnvelope`.

The last-resort middleware can return status 500 with `detail="Internal server error"` and null `code` and `errors`.

## `ErrorEnvelope`

Typed, validation, body-size, and generic-handler errors return:

```json
{
  "code": "VALIDATION_ERROR",
  "message": "Request validation failed",
  "hint": "Fix the highlighted input fields and retry.",
  "trace_id": "request-correlation-id-or-null"
}
```

Fields:

- `code` is the machine-readable taxonomy code.
- `message` is a static operator-safe string. The typed handler does not copy `str(exc)` into this field.
- `hint` comes from the central hint registry, with a default hint when no code-specific entry exists.
- `trace_id` is the request correlation ID when that context has been bound. It can be `null`, including when an outer middleware rejects the request first.

Request validation responses intentionally do not include Pydantic's rejected `input` or `ctx` values. Server-side validation logs project only location, message, and type and apply source-text redaction.

## Typed error catalog

The current platform exception taxonomy includes:

| Code | HTTP | Meaning |
| --- | ---: | --- |
| `AUTHENTICATION_ERROR` | 401 | Authentication failed in a service or provider boundary |
| `RATE_LIMIT_ERROR` | 429 | An external provider asked the caller to back off |
| `NOT_FOUND_ERROR` | 404 | The requested resource was not found |
| `VALIDATION_ERROR` | 422 | Request or domain validation failed |
| `UPSTREAM_ERROR` | 502 | An upstream dependency failed |
| `TIMEOUT_ERROR` | 504 | The operation exceeded its deadline |
| `MISSING_API_KEY` | 503 | A required model or provider key is not configured |
| `SSH_CONNECTION_FAILED` | 502 | The target could not be reached over SSH |
| `ROUTER_ERROR` | 500 | Internal request routing failed |
| `MODULE_PLATFORM_NOT_READY` | 503 | A module runtime is not ready |
| `CONFIG_VALUE_MISSING` | 500 | Required platform configuration is missing |
| `DUPLICATE_RESOURCE` | 409 | A uniqueness rule rejected a duplicate write |
| `WORKER_UNREACHABLE` | 503 | Background worker infrastructure cannot be reached |
| `PAYLOAD_TOO_LARGE` | 413 | The streamed or declared body exceeded the configured limit |
| `INTERNAL_ERROR` | 500 | The generic typed handler caught an otherwise-unhandled exception |

An `AILAError` subclass without declared `code` and `http_status` receives a class-name-derived code and HTTP 500. Its client message remains the generic internal-error message. New typed errors should declare `code`, `http_status`, and a safe static `user_message` rather than relying on that fallback.

## Common HTTP paths

These are frequent route outcomes, not a second error taxonomy. Inspect the body to determine which envelope applies.

| Status | Typical causes | Client action |
| ---: | --- | --- |
| 400 | Invalid cursor, conflicting scope selectors, or malformed route input | Correct the request; do not retry unchanged |
| 401 | Missing, malformed, expired, revoked, or inactive caller credentials | Reauthenticate or refresh the interactive session |
| 403 | Role too low, team override unauthorized, inactive scope, or grant not permitted | Use an authorized identity and scope |
| 404 | Resource absent or deliberately hidden because it is outside caller scope | Verify identifiers and list resources through an authorized route |
| 409 | Active-turn conflict, terminal task state, stale attempt, duplicate resource, idempotency-key reuse, or operation fingerprint drift | Read current state and create a fresh command where appropriate |
| 413 | Body larger than `AILA_MAX_REQUEST_BYTES` | Reduce the body or change the operator-controlled limit |
| 422 | Pydantic request validation or typed domain validation | Correct the declared request schema |
| 429 | Endpoint or provider rate limit | Honor `Retry-After` when present and use bounded backoff |
| 500 | Internal failure | Capture any `trace_id` and inspect server logs |
| 502 | Upstream or SSH dependency failure | Check dependency reachability before retrying |
| 503 | Runtime not ready, revocation state unavailable, worker unavailable, SSE capacity reached, or required key missing | Check health and retry only when the condition is transient |
| 504 | Upstream deadline exceeded | Inspect the target and retry under the route's retry policy |

A 404 can be an access-control response. It does not prove that an object does not exist.

## Authentication and scope failures

Interactive users authenticate through the user login flow and use user access JWTs. API-key callers exchange an active key for an API-key access JWT. Every authenticated request also checks current account or key state and JWT revocation state. Redis revocation-state failure is fail-closed with 503 rather than silently accepting a token.

Role order is `admin > operator > reader`. Effective team scope is separate from role. Non-admin callers require an active team. A user can select another authorized active team through the supported team-scope transport; API-key callers cannot override their team this way. Only an administrator without a home team receives the unscoped platform-administrator view.

Cookie-authenticated mutations additionally require the CSRF contract. Bearer-authenticated requests are not cookie CSRF requests. OpenAPI, session, operation, and event endpoints all require authentication even though their paths are readable in source.

For identity details see [SECURITY_MODEL.md](SECURITY_MODEL.md).

## Request-size enforcement

`BodySizeLimitMiddleware` defaults to a 200 MiB ceiling, configurable with `AILA_MAX_REQUEST_BYTES`. It rejects an oversized declared `Content-Length` immediately and also counts actual ASGI body chunks, so chunked requests cannot bypass the cap by omitting or understating length.

The 413 response uses `ErrorEnvelope` and reports the configured rounded MiB limit. This middleware can run before correlation binding, so `trace_id` may be null.

## Redaction and diagnostic handling

### Client responses

- Typed errors expose only their declared static `user_message`, except 500-class and undeclared legacy classes, which use `An internal error occurred.`
- Generic internal errors never include a stack trace or raw exception string.
- Validation responses omit rejected values and validation context.
- `HTTPException.detail` is returned by design. Route authors are responsible for making it non-sensitive.

### Workflow persistence

`safe_exc_message()` normally persists only the exception class name. A workflow can expose a deliberate message by raising `WorkflowSafeMessage`; the writer bounds that text. This prevents arbitrary handler text, identifiers, paths, and provider content from entering workflow transition records by default.

### Server logs and chat operations

Server-side logs retain diagnostic exception information for operators. Protect log access accordingly. Operation errors use a separate sanitized `OperationError` contract; an interrupted confirmed mutation can have status `unknown` so the UI does not claim either success or a safely repeatable failure.

Do not put secrets in URLs, exception details, operation arguments, idempotency keys, or test fixtures. Declared secure HTTP JSON chat inputs use the confirmation-only mechanism in [CHAT_OPERATIONS.md](CHAT_OPERATIONS.md).

## Client handling pattern

1. Check transport status and `Content-Type`; SSE and downloads are not JSON error bodies after streaming begins.
2. If the JSON has `detail`, read that field plus optional `code` and `errors`; middleware variants can omit fields from `ErrorResponse`.
3. If it has `message` and `code`, read it as `ErrorEnvelope` and retain `trace_id` for support.
4. For operation invocation responses, inspect the nested operation result status rather than treating HTTP 200 as proof that the operation completed.
5. Retry only transient statuses and explicitly retryable results. Never automatically repeat a consequential operation with `unknown` outcome.
6. On 409, fetch current state or rediscover the operation instead of blindly reusing stale input.

Related documents: [OpenAPI notes](OPENAPI_NOTES.md), [SSE guide](SSE_GUIDE.md), [chat operations](CHAT_OPERATIONS.md), and [documentation index](README.md).
