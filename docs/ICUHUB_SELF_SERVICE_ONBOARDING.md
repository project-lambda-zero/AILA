# ICUHUB self-service onboarding

## Goal

An authenticated ordinary AILA user can create or link an ICUHUB account from **Settings > Connectors** without an external OIDC authority. Enterprise OIDC remains an optional alternative. AILA account creation itself remains administrator-controlled.

## Trust boundaries

- ICUHUB passwords, password-recovery tokens, email-verification tokens, and vendor secrets never transit AILA.
- AILA never accepts a trusted user-id/email header, creates an ICUHUB identity from an AILA team, or supplies a shared/service-account fallback.
- AILA continues to persist only the opaque ICUHUB subject, grant, scopes, and nonsecret connection metadata.
- Local and enterprise identities converge on the existing ICUHUB `EndUser`, personal tenant, `UserIdentity`, consumer authorization-code, and grant model. No automatic identity linking by email or team.
- PATs, device authorization, AILA-asserted identity, and AILA self-registration are outside this feature.

## Local account lifecycle

1. Local authentication and local signup have independent opt-in settings, both disabled by default.
2. Signup accepts a normalized unique email, display name, and password only on an ICUHUB HTTPS page. Password-only accounts require at least 15 characters and breached-password screening. ICUHUB stores only Argon2id hashes.
3. Signup creates a pending pre-tenant account and a high-entropy, hashed, expiring verification token. It never creates a tenant, grant, PAT, or active `EndUser` before verification.
4. Verification consumes the token atomically and creates the personal tenant, user, and `issuer="local"` identity mapping using the existing ownership model. Repeated signup/resend/recovery responses do not reveal account existence or replace an existing password.
5. Login and recovery use generic errors, constant-work unknown-account behavior, shared multi-key throttles, and short-lived server-side browser sessions. Signup and recovery fail closed when deployment SMTP is not configured.
6. Browser sessions use opaque hashed tokens in `__Host-` Secure, HttpOnly, SameSite=Lax cookies, rotation after authentication/recovery, CSRF tokens, exact Origin checks, bounded expiry, and revocation on disable/reset. They are accepted only on designated browser/auth/consent routes, never as API or MCP bearer credentials.
7. Verification and recovery links render an ICUHUB page and consume tokens by POST. Secrets never appear in AILA URLs, logs, audit records, or query strings without redaction.

## Consumer authorization and first connection

1. `/oauth/authorize` validates and persists the consumer client, exact redirect, scopes, state, nonce, and S256 challenge before local signup/login or configured enterprise OIDC. Only an opaque authorization-request id survives authentication.
2. AILA's initial link sends `authorization_mode=bootstrap` and requests only `offline_access`, `connections:read`, and `connections:manage`. This named bootstrap mode permits zero selected connections and no execution scopes. Normal and reauthorization requests omit the field; upstream defaults to `full`. Conflicting mode/scope combinations are rejected and scopes alone never select the mode.
3. After callback, the existing AILA browser-direct connector UI creates the first personal connection. Vendor secrets continue directly to ICUHUB.
4. Immediately after first creation, AILA starts a second explicit consent using the full scope set. The user selects the exact connection; only then does the grant gain `operations:execute` and `actions:execute`. Future connections are never added silently.
5. Existing grants and their selected connections remain unchanged. Empty selection is permitted only for the bootstrap scope/mode in application and database paths.

## Enterprise OIDC

Configured enterprise OIDC remains an alternative first factor feeding the same browser authorization session and existing consumer flow. Local authentication does not require external JWKS availability. External OIDC validation and browser client settings remain independently optional; incomplete selected configuration fails closed.

## AILA integration corrections

The existing client must conform to the upstream OAuth wire contract:

- form-encode Basic credential components before Base64 encoding;
- send `audience=icuhub-api` during authorization-code exchange;
- use form encoding for delegated-token renewal;
- model and validate actual response fields, including audience, tenant, and selected connections;
- preserve exact user/team/grant binding and secret-free persistence.

No AILA schema migration is required for local versus enterprise authentication. AILA team and ICUHUB tenant remain separate concepts; no tenant inference is introduced.

## Deployment

- The combined Compose overlay permits local-only, OIDC-only, or combined identity modes.
- Local-only mode does not require `ICUHUB_OIDC_*` values or external JWKS egress.
- SMTP is required when signup or recovery is enabled.
- The upstream runtime pin and migration gate advance only after the new migration and focused tests exist.
- Local account tables, verification/recovery tokens, browser sessions, and throttle state are pre-tenant or system-owned, least-privilege, and covered by upstream migrations.

## Acceptance

- Ordinary signed-in AILA user: create account, verify email, sign in, bootstrap link, create first connection, explicitly authorize it, and use connector operations.
- Enterprise OIDC users retain the same downstream consent/callback behavior.
- Disabled local auth/signup/recovery modes reject the corresponding routes.
- Verification/recovery replay, expiry, concurrent consumption, throttling, disablement, and session revocation fail closed.
- No password, raw verification/recovery token, session token, PAT, or vendor secret is persisted or logged by AILA.
- Static/mocked tests are not represented as live SMTP, IdP, browser, or vendor acceptance.
