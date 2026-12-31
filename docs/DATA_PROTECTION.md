# Data Protection and Redaction

AILA combines LLM prompt classification, configurable redaction, call-site input sanitization, response sanitization, bounded audit retention, encrypted secrets, and protected workflow error messages. These controls reduce specific disclosure risks; they are not a complete data-loss-prevention system or a guarantee that every sensitive value is detected.

Related references: [security model](SECURITY_MODEL.md), [schema overview](DB_SCHEMA.md), and [LLM persistence](database/execution.md#llm-persistence).

## LLM pipeline position

The registered pipeline defaults to:

```text
classify -> provider call -> validate -> gate -> verify -> seal
```

Classification is the pre-call step. Gate and verification can make nested model calls; nested calls still classify, validate, and seal, while skipping recursive gate and verify steps.

Per-task configuration can enable or disable known steps and reorder the known pre/post lists. Unknown names are dropped. Classification, validation, gate, verification, and seal default to fail-closed on unexpected step errors, unless a task explicitly configures fail-open behavior. Intentional classification and confidence rejections propagate regardless of that fail mode.

## Data posture

The `platform.data_posture_mode` ConfigRegistry key controls classification. As with other registry values, `AILA_PLATFORM_DATA_POSTURE_MODE` is the environment override and takes precedence over the persisted value.

| Mode | Behavior |
|---|---|
| `transparent` | Skip pattern classification, label the call PUBLIC, and perform no classification redaction. Use only when this disclosure behavior is acceptable for the selected model endpoint. |
| `standard` | Classify all string message content. RESTRICTED content blocks by default or is redacted when the task type explicitly selects `redact`. |
| `paranoid` | Classify all string message content and always redact RESTRICTED matches instead of blocking the call. |

A missing posture behaves as standard. The shipped development environment example selects transparent mode; that is a development choice, not a production recommendation.

Configure a posture explicitly before using a third-party model endpoint:

```text
platform.data_posture_mode = standard
```

## Classification and redaction

Classification scans each message's string `content`, aggregates matches, and assigns the highest level. Non-string content is skipped by this regex classifier.

| Pattern | Level | Detection and redaction |
|---|---|---|
| `rfc1918_ip` | RESTRICTED | Private IPv4 ranges; replaced with `[REDACTED-IP]` when restricted redaction is active. |
| `public_ip` | INTERNAL | Other IPv4 addresses. Private addresses already matched by the private-range pattern are not double-counted. |
| `fqdn` | INTERNAL | Hostnames with at least three labels. Common filename extensions and version-like strings are excluded. |
| `ssh_key` | RESTRICTED | Private-key header; replaced with `[REDACTED-KEY]`. |
| `credential` | RESTRICTED | Assignment-shaped passwords, tokens, API keys, secrets, access keys, and private keys; replaced with `[REDACTED-CRED]`. |
| `cve_id` | PUBLIC | CVE identifiers; does not escalate classification and has no redaction tag. |

Only RESTRICTED patterns are replaced by this step. INTERNAL classification is metadata, not a request to redact every internal host or address.

In standard posture, the task key is:

```text
platform.llm_pipeline_classify_restricted_behavior_<task_type>
```

Only the value `redact` selects redaction. Missing or other values select `fail`, which raises `ClassificationBlockedError` before the provider call. Paranoid posture bypasses this per-task decision and redacts. Transparent posture returns before pattern scanning.

Redaction mutates the outgoing message list and records replacement counts in pipeline context. It is regex-based and can miss unstructured credentials, encoded secrets, non-string content, and sensitive meaning that does not match a pattern.

Extensions can register additional `SensitivePattern` definitions at startup. Treat new patterns as code changes with focused tests for false positives, match overlap, and redaction behavior.

## Input sanitization

`sanitize_input` is a utility invoked by call sites, not an automatic pipeline step. It:

1. applies Unicode NFKC normalization;
2. removes zero-width and direction-override characters;
3. removes registered case-insensitive prompt-injection patterns.

Built-in patterns cover common system-override phrases, system tags, role prefixes, delimiter lines, and role-labelled code fences. Additional injection patterns can be registered by name.

Use it at trust boundaries where external text is incorporated into a prompt. It does not prove that the remaining text is benign, and it is not a substitute for separating instructions from data, tool allowlists, operation confirmation, or scoped credentials.

Routed knowledge retrieval has a separate relevance and sanitization/classification gate. Agent code should use that routed path rather than inserting arbitrary stored knowledge directly into prompts.

## Output sanitization

After pipeline processing, the LLM client applies `sanitize_output` before returning response content to callers and downstream persistence. It removes the registered script/iframe/object/embed patterns, `javascript:` markers, inline event-handler assignments, and disallowed control characters while preserving tab, newline, and carriage return.

The seal step runs before this final response enrichment, so the seal covers the pipeline response while callers receive sanitized content. This is a narrow response cleanup, not a general-purpose HTML sanitizer. Browser components must still render untrusted text safely and avoid unsafe HTML injection.

## Audit and retained content

### Classification events

Classification events contain task type, model and provider routing metadata, classification, matched pattern names, redaction state, and posture. They do not include the prompt body in the classification event payload.

### Audit seals

`auditsealrecord` stores seal and input/output hashes, model and task type, prompt content hash and version where available, classification, confidence, validation result, posture, and key id.

Full prompt and response bodies are disabled by default. Opt in per task type with:

```text
platform.llm_seal_store_content_<task_type> = true
```

When enabled:

- the message list and response are candidates for persistence;
- new rows are encrypted when seal HMAC key material is available;
- successful encryption clears the plaintext content columns;
- encryption failure currently falls back to plaintext content columns and logs a warning.

The administrator LLM-content endpoint returns plaintext seal content when present. It does not decrypt the encrypted seal columns. Enabling the toggle therefore does not guarantee that the current UI can display every retained body.

Treat this option as sensitive-content retention. It affects only future LLM calls; enabling it cannot recover a body that was not stored for an existing call. Before enabling it, review and document who can read plaintext content, how long rows remain, whether PostgreSQL dumps and backups retain them, how deletion is propagated, and the limitation that encrypted-but-undecryptable content is distinct from missing content. Use the neutral preview/missing-body state during troubleshooting unless this broader retention has been approved.

### Cost previews

`llm_cost_records` independently persists bounded last-user-message and response previews, normally up to 200 characters each after whitespace normalization. Before storage, the client applies the recursive replay-redaction projection; if that projection fails, the preview is withheld or marked accordingly.

Consequently, disabling full seal content does not mean that every LLM row is content-free. Exports and retention reviews must include cost previews as well as seals, transcripts, messages, tool results, and domain evidence.

## Workflow errors and operational logs

`safe_exc_message` controls exception text written to `workflow_state_transitions`:

- ordinary exceptions persist only their class name;
- exceptions derived from `WorkflowSafeMessage` can persist their explicit message;
- the transition writer bounds persisted error text;
- full tracebacks go to server-side logs rather than the durable transition message.

The platform also provides `redact_command_line` and `redact_secrets` for command lines, provider errors, known secret assignments, bearer values, and common bare API-key shapes. These helpers protect the boundaries where they are called; their existence does not prove that every arbitrary log field has been redacted.

Server logs, external tracing, and provider logs remain operator-controlled data stores. Apply deployment-level access and retention policy to them.

## Reports, evidence, sessions, and files

- `reportartifactrecord` stores report paths; CSV/JSON report content remains on the filesystem. Report-file retention can remove content while leaving descriptors.
- `artifactrecord` can store text bodies inline and is not implicitly encrypted.
- `evidence_artifact` describes encrypted chunks stored outside PostgreSQL. The database row contains offsets, hashes, paths, lengths, and key version, not plaintext evidence bytes.
- Session attachment descriptors and parsed text chunks can contain sensitive document content even though original bytes are external.
- Conversation messages, operation arguments, reasoning transcripts, pentest evidence, and module findings are domain data, not automatically redacted by the LLM classifier.
- X-Ray **Export raw investigation data (JSON)** includes the investigation record and metadata, loaded conversations and reasoning, evidence/ledger records, and dispatch or tool-operation state without redaction. The confirmation identifies the case and effective team. Downloading moves this content outside AILA access and retention controls; use approved storage, sharing, retention, and deletion channels. It is not a curated report.
- `secretrecord` protects application secret values with AES-256-GCM, but other database fields are not transparently encrypted by that mechanism.

PostgreSQL dumps, report directories, evidence storage, attachment storage, logs, and the secret keyring require separate protection and coordinated recovery planning. Do not place real credentials or private identifiers in documentation, fixtures, tickets, or example output.

## Operator configuration checklist

1. Select `standard` or `paranoid` unless an intentional transparent-data policy applies to the model endpoint.
2. Keep restricted behavior at `fail` unless a task has a reviewed reason to send redacted content.
3. Add focused classification tests for custom sensitive formats and for non-string content handling.
4. Call input sanitization at external-text prompt boundaries and use routed knowledge retrieval.
5. Leave full seal-content retention off unless there is a reviewed operational need.
6. Include cost previews, transcripts, artifacts, evidence, and external logs in data inventories.
7. Protect the database, keyring, object stores, reports, and backups independently.
8. Test redaction with representative data, but do not describe regex matching as exhaustive secret detection.
