# AILA Security Model

This document describes the authentication, authorization, team-isolation, credential, ICUHUB, request-middleware, and sandbox controls implemented in the current backend and console. It is a design and operator reference, not a proof that a deployment has been configured securely.

Related references: [database domains](DB_SCHEMA.md), [platform persistence](database/platform.md), and [data protection](DATA_PROTECTION.md).

## Trust boundaries and principals

AILA accepts two principal types through the unified `require_user_or_api_key` dependency:

| Principal | Long-term credential | Stored verifier | Request credential |
|---|---|---|---|
| Local user | Username and password, or OIDC identity | Argon2id password hash for local login; OIDC subject for federated identity | `user_access` Bearer JWT |
| API key | One-time raw API key | bcrypt hash and short identification prefix | `access` Bearer JWT |

Both produce an `AuthContext` containing principal id, current role, authentication type, home team, effective resource team, and permanent platform-admin status. Personal ICUHUB operations additionally require `auth_type == "user"` and an active `user_records` row.

The main external boundaries are the browser-to-AILA API connection, AILA-to-PostgreSQL/Redis, worker-to-tool and SSH connections, optional OIDC providers, optional ICUHUB, and the remote sandbox host. Vendor credentials for ICUHUB connections do not cross the AILA API in the browser-direct flow.

## Bootstrap and account lifecycle

### First boot

When `user_records` is empty, startup requires `AILA_ADMIN_PASSWORD` and creates an active home-less `admin` user with the admin role. Startup fails if the password is absent. There is no default password. Remove the bootstrap password from the process environment after account creation.

`AILA_BOOTSTRAP_KEY` is an independent optional path. If no API keys exist, its value is hashed and stored as an admin key. Remove it after bootstrap. When the first admin user is created, existing API keys with no user link are attached to that user.

Set a stable high-entropy `AILA_JWT_SECRET_KEY` before issuing tokens. If it is absent, each process generates a random signing secret and existing tokens stop validating after restart.

### Local users and OIDC

Administrators create and update users through `/users`. Deactivation is `is_active=false`; authentication checks the current row and rejects deactivated users. Password login returns the same client-facing failure for unknown, inactive, OIDC-only, and wrong-password cases, while recording a more specific server-side audit reason.

Administrator password creation and reset use the HaveIBeenPwned k-anonymity range check. Failure to reach that service does not block the operation, so it is a supplemental breached-password check, not the password policy's only control.

OIDC supports Microsoft, Google, and generic providers:

- Provider client secrets are stored through SecretStore and never returned by provider read APIs.
- Authorization uses a ten-minute signed `oidc_state` value in both an HttpOnly SameSite=Lax cookie and the upstream state parameter. The callback requires an exact match.
- Google and generic providers use issuer discovery and JWKS verification; Microsoft uses its confidential-client flow.
- A newly provisioned user requires the provider's `default_team_id`.
- A validated scalar `role` claim or the first valid entry in a `roles` claim supplies the initial role; absent or unrecognized values fall back to operator.
- Successful callback issues the same in-memory access token and HttpOnly refresh-cookie session as password login.

OIDC provider administration is restricted to permanent platform administrators.

## Token and cookie lifecycle

| Token | Default lifetime | Transport and persistence |
|---|---|---|
| User access, `typ=user_access` | 1 hour | Returned in JSON and sent as Bearer. The console keeps it in memory only. |
| User refresh, `typ=user_refresh` | 7 days | Sent in the HttpOnly `aila_refresh` cookie. Its SHA-256 hash, expiry, revocation, and client metadata are persisted. A non-browser caller can still use the legacy JSON-body field. |
| API-key access, `typ=access` | 30 days | Returned in JSON. Configurable for new tokens through `platform.jwt_access_expiry_s`. |
| API-key refresh, `typ=refresh` | 90 days | Returned in JSON and accepted by `/auth/refresh`. Configurable for new tokens through `platform.jwt_refresh_expiry_s`. |

User login and refresh responses set `refresh_token` to NULL. Query-string refresh tokens are not accepted. Refresh validates the signature, token type, current user, and persisted hash row. The user refresh token value is not rotated, but its cookie Max-Age and CSRF cookie are reissued.

API-key refresh returns a new access token, not a new refresh token. Revoking the key invalidates both its access and refresh tokens.

All access tokens carry a `jti`. Authentication performs these checks:

1. Verify HS256 signature, expiry, and expected token type.
2. Require a `jti` and query the Redis denylist.
3. Fail with 503 if Redis cannot answer the revocation query; do not authenticate on an unknown revocation state.
4. Load the current user or API-key record, with the auth-state cache as an optimization, and reject inactive or revoked identities.
5. Resolve current role, home team, and authorized effective team.

Logout revokes the current access-token `jti` for its remaining lifetime, marks the presented refresh-token row revoked, and clears both auth cookies. Redis failure prevents a false successful revocation response. Session-management endpoints list and revoke the current user's refresh rows without exposing token hashes.

### Browser storage and CSRF

- `aila_refresh`: HttpOnly, SameSite=Lax, Path=/, seven-day Max-Age.
- `aila_csrf`: intentionally readable by the SPA, SameSite=Lax, Path=/, seven-day Max-Age.
- Both are Secure when the request URL or first `X-Forwarded-Proto` value is HTTPS. Deployments must configure trusted proxy handling correctly.
- The access token is not written to local storage, session storage, or cookies. A reload uses `/auth/refresh/user`; concurrent renewals share one request.
- Cross-tab logout writes only a token-free invalidation signal.

For POST, PUT, PATCH, and DELETE requests carrying `aila_refresh` without a Bearer token, `CSRFMiddleware` requires `X-CSRF-Token` to match `aila_csrf` using constant-time comparison. GET, HEAD, and OPTIONS are exempt. Bearer-authenticated requests are exempt because they are not cookie-authenticated. Requests with neither credential continue to the route, which still decides whether authentication is required.

SameSite=Lax supports top-level OIDC callback GETs. The double-submit check protects cookie-authenticated mutations; it does not replace output encoding, CSP, or XSS prevention.

## RBAC and administrative scope

The role hierarchy is:

```text
admin > operator > reader
```

`require_role` enforces a minimum role using the current database-backed `AuthContext`. A route's minimum role is not its complete authorization policy: routes can additionally require permanent platform-admin status, real-user authentication, team ownership, operation approval, or an active personal grant.

Permanent platform administrator, also called god-tier in code, means:

```text
role == admin AND home_team_id IS NULL
```

Selecting an effective team changes resource visibility, not this permanent identity. Global control-plane operations such as OIDC provider management, MCP catalog administration, prompt/lifecycle promotion, and direct platform sandbox execution can require this status explicitly. A team-scoped admin is not equivalent.

Direct tool invocation also checks the tool's invocation declaration. An operator cannot invoke every registered tool merely by reaching the route.

## Effective teams and data isolation

### Scope resolution

`X-AILA-Team-ID` is the normal effective-team transport. `GET /events/stream` can instead accept `team_id` as a query parameter. Supplying both with different values is rejected.

| Caller | No override | Authorized override |
|---|---|---|
| Permanent platform-admin user | Global resource view, `team_id=NULL` | Any active team; permanent platform-admin status remains true |
| Other user with home team | Home team, after active-team validation | Another active team only with an explicit `team_member_records` edge |
| Non-admin user or key without home team | Rejected | No global fallback |
| API key with home team | Home team, after active-team validation | Overrides are rejected because they require user authentication |
| Home-less admin API key | Global resource view | Overrides are rejected |

`/me/team-scopes` returns the real user's authorized choices. Team registry and membership administration under `/admin/teams` is restricted to permanent platform administrators. Teams are soft-deleted, and deleted teams cannot be selected.

The role label on `team_member_records` is administrative metadata. It does not independently elevate or reduce request RBAC; the user's current global role remains authoritative.

### ORM filtering and its limits

Request and worker entry points bind `TeamContext` into a context variable. Sessions inherit it unless given an explicit context. A SQLAlchemy `do_orm_execute` listener adds `WHERE team_id = ...` to SELECT statements for entities with a `team_id` column when the context is non-global.

Important limits:

- The listener filters ORM reads, not arbitrary SQL or every write.
- Models without `team_id` require owner-specific or global authorization logic.
- Service code must stamp ownership correctly and must not use an unscoped session for ordinary tenant work.
- Raw SQL, bulk operations, external objects, and filesystem artifacts need explicit scope checks.
- Personal ICUHUB tables add forced PostgreSQL RLS; ordinary team-scoped tables do not thereby acquire RLS.

## Secret and credential storage

| Material | Control |
|---|---|
| Local passwords | Argon2id hashes in `user_records`; plaintext is not persisted. |
| API keys | bcrypt hashes in `apikeyrecord`; only a short prefix is retained for identification. |
| User refresh tokens | SHA-256 hash in `refresh_token_records`; raw token is in the HttpOnly cookie. |
| AILA JWT signing | HS256 with `AILA_JWT_SECRET_KEY`; configure a stable deployment secret. |
| Provider, SSH, OIDC, integration, and similar application secrets | AES-256-GCM ciphertext in `secretrecord`, with external keyring material. |
| ICUHUB deployment client secret | SecretStore value referenced by `icuhub.client_secret_ref`; plaintext configuration is not the storage path. |
| ICUHUB user and vendor credentials | ICUHUB-owned; browser-direct submission keeps them out of AILA's API and database. |

`SecretStore` uses a fresh 12-byte nonce and binds ciphertext to scope, secret key, key version, and algorithm as associated data. The JSON keyring is outside PostgreSQL. Losing it makes stored ciphertext unrecoverable; a database backup alone is therefore not a complete secret backup.

On POSIX, keyring writes request owner-only mode 0600. Windows uses `icacls` to remove inheritance and grant the current owner full control, but ACL hardening is best-effort and logs a warning on failure. Operators must verify filesystem permissions and protect keyring backups.

Rotation adds a version, re-encrypts each master-key record, retains old versions for failures, and journals counts and failed record identifiers without plaintext. A partial rotation result requires follow-up; it is not reported as complete success.

SecretStore itself has no environment-variable fallback. Individual callers can define an explicit fallback, as the LLM provider does for its API key, so review the consuming service rather than assuming one universal resolution chain.

## ICUHUB browser-direct boundary

ICUHUB is optional and separately operated. AILA stores personal grant and nonsecret connection metadata; ICUHUB owns account credentials, vendor connections and secrets, offline grants, operation policy, and approval decisions.

### Account link and consent

1. A permanent platform administrator configures the deployment client's base URL, client id, callback and console return URLs, and secret. Only the SecretStore reference remains in ConfigRegistry.
2. Account Connect and reauthorization default to `authorization_mode="full"`; they are not an initial management-only bootstrap grant.
3. AILA creates state, nonce, and PKCE S256 verifier/challenge. It encrypts the ten-minute transaction into an HttpOnly, Secure, SameSite=Lax callback-path cookie.
4. The AILA Settings account flow calls ICUHUB directly with credentialed CORS JSON for sign-in, signup, verification, recovery, and consent. ICUHUB passwords, account-session tokens, and email capabilities do not transit the AILA backend.
5. Consent can return only to the exact allowed AILA callback path. The callback requires the existing AILA refresh cookie and a valid refresh row, validates the transaction, exchanges the code, stores opaque grant/subject/scope metadata, clears the transaction cookie, and redirects with a local result marker.
6. Creating a connection sends its configuration and secret fields directly to ICUHUB, then validates connectivity. After successful validation, the UI starts another explicit `full` authorization so the operator selects the exact connections to authorize. Creation does not silently add the new connection to the grant.

Verification and recovery capabilities arrive in the AILA URL fragment, are consumed by the connector, and are removed from browser history before use.

### Per-call tokens and direct requests

Every ICUHUB-origin connection or credential request first calls `/me/integrations/icuhub/browser-token`. AILA resolves the exact active real-user grant and effective resource team and returns an `icuhub-api` token and service URL. Responses are marked private/no-store.

The console requires a 1 to 300 second lifetime and the requested scope. Each direct call requests a fresh token and uses:

- `Authorization: Bearer` with `credentials: "omit"`;
- `cache: "no-store"`, `redirect: "error"`, and `referrerPolicy: "no-referrer"`;
- exact-origin URL validation and bounded response bodies;
- identity and team-generation checkpoints so a login or scope change cannot silently complete an old operation under a new identity.

Tokens are not stored in React state, TanStack Query, cookies, or browser storage. Direct calls do not retry a mutation with another identity or token. Public catalog and manifest calls carry no credentials.

MCP list and call paths obtain fresh `icuhub-mcp` tokens through the same broker contract. Revocation, disablement, or supersession marks only the affected grant inactive and invalidates dependent catalogs/sessions. Missing, foreign, inactive, or superseded grants fail closed. There is no shared team connection, service-account vendor credential, or global bearer fallback.

See [ICUHUB persistence](database/platform.md#icuhub-metadata) for the owner-RLS records.

## Sandbox execution

`SandboxService` is the platform entry point for untrusted or agent-derived execution. If no backend or SSH host is provisioned, it raises `SandboxUnavailableError`; it never falls back to an un-isolated local process. The SSH user must be explicitly configured and non-root.

Common controls include:

- clamped wall-clock timeout and configured CPU/memory/process defaults;
- validated relative input paths and confined output globs, rejecting traversal and shell metacharacters;
- owner-only per-run remote workspaces and cleanup;
- bounded stdout, stderr, and output-file collection, with truncation reporting;
- network refusal unless platform policy allows it and the backend enforces egress.

| Backend | Isolation and networking |
|---|---|
| nsjail | Unprivileged uid/gid, read-only system binds, writable per-run workspace, tmpfs, and rlimits. It shares the host kernel. Its host-namespace networking has no per-run destination enforcement, so the service rejects networked specs. |
| Firecracker | KVM microVM, read-only rootfs, separate work drive, configured vCPU/memory, and a guest-runner contract. Operator-provisioned tap networking has no per-run destination enforcement, so the service rejects networked specs. |
| OCI | Digest-pinned local image with no pull, non-root numeric uid/gid, read-only root filesystem, all capabilities dropped, no-new-privileges, CPU/memory/pid limits, private tmpfs, and only the run workspace mounted read-write. |

OCI networking is `none` by default. A networked run requires an exact numeric destination/port/protocol allowlist. The backend creates a per-run bridge and nftables rules, drops non-allowlisted forwarding and input, never joins the host network, and blanks image-baked proxy variables. Missing egress tooling fails the run.

Live pentest actions use fixed manifest builders rather than accepting arbitrary shell, argv, image, or template text from the planner. Network, targets, capabilities, and credentials are independent scope grants. Networked manifests require exact bindings and a pinned image; budget counters and reservations constrain requests, authentication attempts, intrusive actions, concurrency, tokens, turns, cost, and traffic. Credential values are staged only for the sandbox run and their uses are audited by handle.

Direct `/platform/sandbox` administration requires permanent platform-admin status. Its history table stores argv and result shape, not stdin/stdout/stderr transcripts.

## HTTP request protections

- CORS uses an explicit origin list. Credentialed CORS is disabled if a wildcard is configured.
- Security headers, correlation ids, CSRF, ambient team context, idempotency, error envelopes, and Prometheus middleware are installed by the application factory.
- The request-body middleware enforces the configured byte cap for both Content-Length and streamed bodies. The default is 200 MiB, not a per-route assumption.
- Public health consists of `/health` and `/status`; `/health/comprehensive` requires an admin. `/metrics` is mounted without router authentication and should be restricted at the deployment edge if it must not be public.
- `/docs`, `/redoc`, and `/openapi.json` require a user or API key.
- Rate limits supplement, but do not replace, authentication and authorization.

## Deployment checklist

1. Configure stable JWT and keyring material outside the database and verify file permissions.
2. Remove first-boot password and API-key environment values after provisioning.
3. Use TLS, a concrete CORS allowlist, and correct trusted-proxy scheme forwarding.
4. Assign every non-admin identity a home team; grant additional teams only through explicit membership.
5. Restrict `/metrics` and management ports at the deployment edge where required.
6. Back up PostgreSQL, keyring, evidence, reports, and attachment storage as separate sensitivity domains.
7. Provision a non-root sandbox host and verify the selected backend's isolation and egress prerequisites.
8. Treat ICUHUB as a separate trust domain and test its callback, CORS, consent, revocation, and direct-token flow in the target deployment.
9. Review [data protection](DATA_PROTECTION.md) before selecting transparent LLM posture or retaining full prompt/response content.
