# ICUHUB self-service onboarding

This guide covers the current personal ICUHUB integration in **Settings > Connectors**. It distinguishes AILA's account-link service from ICUHUB, which owns the integration user, personal connections, vendor credentials, grants, operation policy, and approval decisions.

AILA accounts remain administrator-controlled. ICUHUB local signup, when enabled by the deployment, creates only an ICUHUB identity and personal tenant. It does not create an AILA user, merge identities by email, or infer an AILA team from an ICUHUB tenant.

## Prerequisites

- An active AILA user account. API keys and shared service identities cannot create a personal link.
- An ICUHUB deployment and a configured AILA confidential consumer client: base URL, client ID, client secret, exact callback URL, and link-return URL.
- Matching HTTPS origins outside explicit loopback development, with browser CORS access from AILA to ICUHUB.
- ICUHUB local authentication and signup enabled for local accounts, or configured enterprise OIDC. Signup works without SMTP and immediately creates a usable account. SMTP enables pending-account email verification; recovery additionally requires real delivery and `ICUHUB_RECOVERY_ENABLED=true`.
- Vendor credentials and vendor tenant authorization appropriate for each connection.

A god-tier AILA administrator configures the deployment client. AILA stores that client secret encrypted through `SecretStore`; it is not a vendor credential or a substitute for a user's grant. See [Deployment](DEPLOYMENT.md) and [Environment variables](ENV_VARS.md).

## Trust boundaries

| Component | Handles | Does not receive |
|---|---|---|
| AILA API | Exact user/team binding, state, nonce, PKCE S256, an encrypted ten-minute link-transaction cookie, grant identifiers, scopes, status, and nonsecret connection metadata | ICUHUB passwords, verification or recovery tokens, browser-session tokens, raw vendor passwords, tokens, or client secrets |
| Browser account flow | ICUHUB signup, sign-in, verification, recovery, consent, and optional enterprise OIDC navigation | An AILA-asserted ICUHUB user id or team-derived tenant identity |
| Browser connector client | Public connector manifests, connection configuration, vendor secret creation and rotation, health checks, and connection management | Long-lived browser tokens or vendor secrets in AILA API requests, cookies, browser storage, or TanStack Query |
| ICUHUB | Local or enterprise identity, personal tenant, credentials, connections, grants, selected connections, operation policy, approvals, and vendor OAuth coordination | AILA administrator credentials or an implicit shared connection |

Each browser-originated ICUHUB management request obtains a fresh single-use bearer token from AILA. The token is scoped, has a maximum lifetime of 300 seconds, and is used directly against ICUHUB with cookies omitted, no cache, no redirect following, and no referrer. AILA does not cache the token or persist raw vendor secret values.

## 1. Connect an ICUHUB account

1. Sign in to AILA and open **Settings > Connectors**.
2. Review the connector catalog if useful. Public catalog and manifest browsing is available before linking.
3. Select **Connect ICUHUB account**. Account Connect starts `full` authorization, not the management-only bootstrap mode. Reauthorization also uses `full`.
4. Complete the ICUHUB authentication prompt:
   - For a local account, use the enabled sign-in and registration forms. Without SMTP, the new account is immediately usable; with SMTP, complete email verification before signing in. Recovery is available only when explicitly enabled with real delivery.
   - For enterprise authentication, follow the configured OIDC path.
5. Review the requested full scopes: `offline_access`, `connections:read`, `connections:manage`, `operations:execute`, and `actions:execute`. Execution scopes are highlighted because they permit connector operations, not just metadata access.
6. Select the exact personal connections to authorize and approve or deny consent. A new grant starts with **no connections selected**; use the individual checkboxes or the explicit **Select all connections** action. When connections exist, approval requires at least one deliberate selection. When no personal connections exist, approving the empty selection grants no existing connection access and enables first-connection creation.
7. During reauthorization, only connections in the exact existing grant are preselected. Newly created or previously unauthorized connections are marked **Not in current grant** and remain unselected until you opt in. Denying or closing consent grants nothing.

AILA validates the callback's state, nonce, PKCE transaction, audience, scopes, grant, and exact selected connections. A full grant may contain an empty connection selection as a least-privilege starting point. AILA discards the initial access token and stores only the opaque grant and nonsecret identity metadata.

**First connection:** an ICUHUB account with no existing personal connection can complete AILA's full Account Connect with an empty selection, then create a personal connection. The new connection is not included automatically: creation starts an explicit full reauthorization so the user can select it. AILA does not silently switch Account Connect to bootstrap or create a shared fallback connection.

After linking, the available actions are **Reauthorize connections**, **Resync metadata**, and **Revoke ICUHUB grant**. Reauthorization opens a new explicit full consent; it does not silently add connections. Revocation first opens a confirmation dialog naming the personal account and explaining that dependent operations stop until full reauthorization. Cancel and **Keep ICUHUB grant** leave the grant unchanged.

## 2. Create a personal connection

For an active link, choose a product in the connector catalog. AILA loads the public manifest and derives a credential-only simple setup form.

Supported simple fields include:

| Manifest shape | Rendered input |
|---|---|
| Fortify Software Security Center (SSC) base URL, username, and password | **Base URL**, **Username**, **Password** |
| Fortify on Demand (FoD) base URL, client ID, and client secret | **Base URL**, **Client ID**, **Client secret** |
| Token credentials | Human labels for token, API token, API key, access token, bearer token, authentication token, personal access token, and private token aliases |
| Nested recognized fields | The same simple labels, while the client preserves the manifest's nested configuration and secret paths |

The form hides fixed technical defaults and operation flags. It enables declared non-destructive capabilities and keeps destructive capabilities disabled. Secret fields follow `writeOnly`, `SecretRef`, and enrollment declarations rather than property names, so credential values never enter ordinary configuration. Conditional and optional recognized credentials remain available for the connector's supported authentication choices. Required noncredential vendor settings use human-labeled text, numeric, boolean, choice, or list controls when a safe default is not declared; internal schema references and raw JSON are never exposed. Pattern-constrained fields should declare a human-readable `description` and a valid string entry in JSON Schema `examples`; the form presents that guidance persistently and with mismatch errors instead of exposing the raw regular expression.

To create the connection:

1. Enter the base URL and required credential fields. URLs must use HTTP or HTTPS; production deployments should use HTTPS.
2. Select **Test integration**.
3. The browser sends the manifest-derived configuration and credential values directly to ICUHUB for validation and save authorization. ICUHUB tests the integration before saving it; a failed test saves nothing, so correct the reported fields and try again. Healthy and degraded results are reported distinctly; a degraded result retains its warnings rather than appearing as clean success.
4. AILA clears the entered secret values from the form state and query data. It does not run a separate health check on the new connection before authorization.
5. After a successful save, AILA starts another explicit `full` authorization. Select the new connection in the ICUHUB consent panel to add it to the grant.
6. After authorization, open the connection's management controls and select **Check health** when you want to revalidate connectivity.

Creation does not gate authorization on a health check. A connection that is created but not selected remains outside the grant. Once authorized, an unhealthy connection remains available for review, rotation, health rechecks, or deletion. An approval-required response is not reported as a successful mutation. New connections are never added to an existing grant silently.

## 3. Manage connections

For a selected connection, the console supports:

- Health checks and metadata resynchronization.
- Pause and resume.
- Adoption of newly deployed non-destructive operations and actions without recreating the connection.
- Secret rotation for manifest-declared fields. Rotation values go directly to ICUHUB and are cleared after the request.
- Vendor OAuth when the manifest declares support. AILA validates the returned authorization URL before navigation.
- Deletion with an explicit confirmation that credentials will also be deleted.

**Enable all non-destructive capabilities** does not enable destructive operations. Write enablement is sent only when the connector manifest exposes that setting. Pending approval, revoked grants, disabled connections, and failed validation are failures or pending states, not successful execution.

## Failure states and recovery

| State or symptom | Action |
|---|---|
| `not_configured` | Ask a god-tier administrator to configure all deployment-client fields and its encrypted secret. |
| `unlinked` or `revoked` | Start Account Connect and complete full authorization. |
| `reauthorization_required` | Reauthorize the exact user/team/grant binding and reselect connections. If ICUHUB rejects a browser token because the upstream grant is invalid, AILA marks the local link for reauthorization, clears stale connection metadata, refreshes the displayed account state, and does not require a second upstream resync. |
| `unavailable` | Verify ICUHUB health, network policy, TLS, CORS, and deployment-client configuration before retrying. |
| Connection created but unhealthy | Authorize the connection, review vendor URL, credentials, vendor authorization, and ICUHUB egress, then use **Check health** again. |
| `approval_required` | Complete the ICUHUB approval process; do not treat the request as committed. |
| Grant revoked, disabled, expired, or superseded during an operation | Resync metadata and reauthorize if appropriate. AILA does not fall back to another user's or team's grant. |

Do not place passwords, tokens, client secrets, callback codes, verification tokens, recovery tokens, or private tenant data in logs, screenshots, issues, or support requests.

## Focused verification

Relevant automated coverage lives in:

- `frontend/src/console/IcuHubConnectors.test.tsx`
- `frontend/src/console/IcuHubSimpleConnectionForm.test.tsx`
- `frontend/src/console/IcuHubAccountFlow.test.tsx`
- `frontend/src/api/icuhub.test.tsx`
- `tests/api/test_icuhub_links.py`
- `tests/platform/services/test_icuhub_tokens.py`

Run focused frontend and backend tests when changing this flow. Live acceptance must separately exercise real ICUHUB signup or OIDC, SMTP verification and recovery when enabled, full consent, browser-direct secret submission, health validation, connection reauthorization, and vendor behavior. Mocked tests do not establish live SMTP, IdP, browser, or vendor acceptance.

See [Security model](SECURITY_MODEL.md), [Data protection](DATA_PROTECTION.md), and [Communication matrix](COMMATRIX.md) for related controls and transport details.
