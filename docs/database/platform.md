# Platform and Identity Persistence

This guide describes platform-owned account, team, session, ICUHUB, secret, configuration, and fleet tables. It records stable responsibilities and important keys rather than duplicating complete DDL.

Parent: [Database guide](README.md) and [schema overview](../DB_SCHEMA.md). Authorization behavior is defined in the [security model](../SECURITY_MODEL.md).

## Identity and authentication

| Table | Responsibility and important state |
|---|---|
| `user_records` | Local or OIDC user identity. Stores username, optional email and OIDC subject, Argon2id password hash or NULL, global role, active flag, home `team_id`, login and audit timestamps. `group_id` is a separate legacy grouping attribute. |
| `apikeyrecord` | API-key identity. Stores bcrypt hash, short display prefix, role, label, creator, optional user link, home `team_id`, creation and revocation timestamps. The raw key is not persisted. |
| `refresh_token_records` | User browser-session metadata. Stores the SHA-256 refresh-token hash, user and team ownership, expiry, revocation, creation IP and user agent. It never stores the raw refresh token. |
| `oidc_provider_records` | Microsoft, Google, or generic OIDC provider configuration. Holds issuer/client metadata, scopes, enabled state and default team. `client_secret_encrypted` is a reference to SecretStore material, not a plaintext client secret. |

User access tokens and API-key tokens are JWTs, not database session rows. Their `jti` values support Redis revocation. `refresh_token_records` is the revocation and session-management surface for user refresh tokens; API-key refresh tokens remain stateless and become unusable when their key is revoked.

The first-boot administrator and optional bootstrap API key are creation paths, not separate table types. After bootstrap, administrators manage the same records through the user, key, OIDC, and team APIs.

## Teams and resource scope

| Table | Responsibility |
|---|---|
| `team_records` | Stable team id, unique name, description, timestamps, and soft-deletion marker. Historical rows keep the team id resolvable after deletion. |
| `team_member_records` | Explicit additional membership edge between a user and a team, with a unique `(team_id, user_id)` constraint and a membership-role label. |

`user_records.team_id` is the home team. `team_member_records` authorizes selection of additional effective teams. The membership-role label is not the request RBAC decision: request authorization uses the current user's global role from `user_records`, plus route-specific platform-admin or ownership checks.

Many platform and module records inherit `TeamScopedMixin`, which supplies an indexed nullable `team_id`. Request and worker boundaries bind a `TeamContext`; the ORM listener adds a team predicate to SELECT statements on models carrying that column. Models without the column are global or owner-scoped and need their own access rules.

A platform administrator is an admin whose home team is NULL. Selecting an effective resource team does not remove that permanent platform-admin identity. Non-admin principals without an authorized team are denied rather than receiving global visibility.

## Conversation sessions

| Table | Responsibility |
|---|---|
| `session_records` | Conversation identity, owning user, effective team, title, creation time, and archive time. A NULL team is an explicit platform-scope session for an unselected platform administrator. |
| `session_turn_records` | Durable execution state for one user submission and assistant reply. Includes immutable auth snapshot, user/team ownership, idempotency key and request hash, status, task id, attempt, provider checkpoint, tool-step count, errors, and lifecycle timestamps. |
| `session_message_records` | Ordered user and assistant messages. `content` is the plain-text projection; `parts_json` retains rich chat parts and attachment or tool references. |

A partial unique index permits only one active turn per session for queued, running, waiting-for-user, or cancelling states. A separate unique constraint scopes idempotency to user, session, and key. These are database invariants, not only UI conventions.

## Governed operations and questions

| Table | Responsibility |
|---|---|
| `session_operation_records` | Principal-bound operation proposal and truthful outcome. Stores canonical arguments, operation and request identifiers, risk, delivery, fingerprint, idempotency, status, result or error, and confirmation/completion timestamps. It can bind the exact personal ICUHUB grant used for execution. |
| `session_question_records` | Provider-checkpointed question blocking a turn. Stores prompt, structured options, response policy, status, response, and settlement timestamps. |

Operation rows deliberately exclude request authorization headers and vendor credential values. Execution uses the canonical stored arguments rather than trusting a second browser-supplied argument set after confirmation.

## Attachments

| Table | Responsibility |
|---|---|
| `session_attachment_records` | Owner-scoped staged attachment descriptor: filename, media type, byte size, SHA-256, storage key, parse status, metadata, error, binding and expiry timestamps. |
| `session_attachment_chunk_records` | Bounded parsed text chunks with sequence and document-native source locator, linked to the attachment and owner scope. |

Attachment bytes are addressed by storage key rather than embedded as a database blob. Rows retain enough ownership, digest, and parser state to bind text back to the source document.

## ICUHUB metadata

| Table | Responsibility |
|---|---|
| `icuhub_account_links` | One personal link per AILA user. Stores the pinned team at link time, opaque grant id and ICUHUB subject, optional account label, scopes, status, grant generation, verification/revocation timestamps, and status reason. Grant id is unique. |
| `icuhub_connection_metadata` | User-owned, resynchronizable display projection for an ICUHUB connection. Stores connection id and kind, slug and display name, status, allowed operations, manifest version, health and enrollment metadata, configured secret-field names, and sync timestamps. |

Both tables have foreign-key ownership, owner uniqueness constraints, and PostgreSQL RLS enabled and forced by migration. The owner policy compares `user_id` with transaction-local `app.user_id`; application services set that value with `set_config(..., true)` and also enforce active grant and team rules.

These tables do not contain ICUHUB passwords, account-session tokens, vendor secrets, connection configuration secrets, offline refresh material, or issued browser/MCP bearer tokens. `configured_secrets_json` contains field names only. AILA's deployment client secret is stored separately in SecretStore and referenced from configuration.

## Secrets and configuration

| Table | Responsibility |
|---|---|
| `secretrecord` | Versioned AES-256-GCM ciphertext, nonce, backend and algorithm identifiers, scope/key pair, safe display hint, and timestamps. The scope/key pair is unique. |
| `configentryrecord` | Typed ConfigRegistry value by namespace and key. Registration supplies missing defaults; reads resolve environment, persisted value, then schema default. |
| `providerconfigrecord` | Older flat provider-configuration store keyed by a dotted configuration string. It is distinct from typed ConfigRegistry entries. |
| `seedversionrecord` | Last successfully applied seed version per module. |

`secretrecord` ciphertext is unusable without the external JSON keyring. Encryption uses fresh nonces and associated data derived from scope, key, version, and algorithm. Key rotation adds a key version and re-encrypts records while retaining prior versions for unmigrated rows. Rotation records counts and failures in the platform journal, not plaintext.

Managed systems, pentest integrations, OIDC providers, and other consumers usually persist a secret id or reference. Do not copy decrypted values into their domain rows or configuration payloads.

## Fleet and asset metadata

| Table | Responsibility |
|---|---|
| `managedsystemrecord` | SSH-reachable system identity, connection metadata, role, host-key settings, and secret references for passwords, private keys, or passphrases. |
| `system_port_records` | Last collected listening-port and process inventory with staleness markers. |
| `system_service_records` | Last collected systemd service state with staleness markers. |
| `system_connection_records` | Observed topology edges between registered systems. |
| `system_metadata_records` | Collected operating system, network, compute, memory, disk, and uptime metadata. |
| `asset_tag_vocab_records` | Administrator-managed tag-key vocabulary. |

Vulnerability-specific asset tags and findings are module-owned; see [module persistence](modules.md#vulnerability).

## User-facing platform metadata

| Table | Responsibility |
|---|---|
| `notification_records` | Per-user notification body, category, source reference, and read state. |
| `widget_layout_records` | Per-user console widget layout JSON. |
| `scheduled_report_records` | Team-scoped scheduled report definition, cron expression, recipients, configuration, enabled state, and last-run timestamps. |
| `permanentmemoryrecord` | Team-scoped namespaced key/value memory that survives individual runs. |
| `finding_workflow_records` | Cross-module finding workflow state history with actor, team, and notes. |

Scheduled report definitions are separate from generic automation schedules and task execution records. A schedule row does not itself prove that a worker ran or completed an occurrence.
