# ConfigRegistry

ConfigRegistry is AILA's typed, deployment-wide runtime configuration layer. It resolves Pydantic schema fields and declared dynamic-key families from environment variables, PostgreSQL, and schema defaults. It is separate from the process-start infrastructure settings in `src/aila/config.py`.

## Resolution contract

For `namespace.key`, the default environment variable is `AILA_<NAMESPACE>_<KEY>` with both components uppercased.

```mermaid
flowchart TD
    R[Read namespace.key] --> E{Environment variable present?}
    E -->|yes| C[Cast to declared type and return]
    E -->|no| K{Fresh in-process cache entry?}
    K -->|yes| V[Return cached value]
    K -->|no| D{ConfigEntryRecord row exists?}
    D -->|yes| DC[Cast, cache, and return DB value]
    D -->|no| S{Schema default exists?}
    S -->|yes| SD[Cache and return schema default]
    S -->|no| N[Return None]
```

The effective precedence is therefore **environment > DB > default**. Environment reads bypass the DB and cache. A DB write does not remove an environment override, so the stored value can differ from the effective value.

`get()` is asynchronous and `get_sync()` is the synchronous equivalent. An optional explicit `env_name` is supported by async `get()` for a caller-specific variable name. Unregistered reads can return a raw environment string or `None`; writes require a registered schema and a declared static field or dynamic family.

### Type and constraint validation

The registry's generic scalar casting supports `str`, `int`, `float`, and `bool`. Boolean text accepts `true/1/yes` and `false/0/no`, case-insensitively. Other annotation shapes are not a general environment serialization format; follow the owning schema's consumer contract.

`set()` casts and validates the full Pydantic field contract before writing, including bounds and length metadata. Schemas can declare a dependency closure so cross-field validators run against current dependent values. Invalid writes raise `ValueError`; the API translates that to HTTP 422 without echoing a potentially secret raw value.

## API operations

All config reads require an authenticated user or API key. Writes require a platform-level, god-tier administrator because entries have no team column and affect the whole deployment. Selecting an effective team does not grant that privilege to a team-scoped admin.

| Operation | Endpoint |
|---|---|
| List entries, paginated | `GET /config?page=1&page_size=50` |
| List one namespace | `GET /config/{namespace}` |
| Read one entry | `GET /config/{namespace}/{key}` |
| Inspect onboarding fields | `GET /config/platform/schema` (platform admin) |
| Write a value | `PUT /config/{namespace}/{key}` |

Example write:

```bash
curl -X PUT http://127.0.0.1:8000/config/platform/heartbeat_interval_s \
  -H "Authorization: Bearer $ADMIN_JWT" \
  -H "Content-Type: application/json" \
  -d '{"value":"45"}'
```

A read response distinguishes the layers:

| Field | Meaning |
|---|---|
| `value` | Stored DB fallback |
| `env_key`, `env_value` | Derived environment name and its value, if present |
| `default_value` | Materialized schema default |
| `effective_value` | Value selected by precedence |
| `effective_source` | `env`, `db`, or `default` |
| `overridden_by_env` | Whether an environment value masks the DB row |

List endpoints use `page` and `page_size` with a maximum page size of 250. Secret-shaped keys are redacted for non-admin readers; keys ending in `_secret_ref` display a reference label. Do not use config responses as a secret-distribution mechanism.

The write endpoint is rate-limited to 60 requests per minute. Platform onboarding writes also run their specific prerequisite and safety validation.

## CLI operations

From a configured repository environment:

```bash
python -m aila config list
python -m aila config get platform.redis_url
python -m aila config set platform.heartbeat_interval_s 45
```

The CLI loads `.env`, registers known schemas, and talks directly to the configured database. It is an operator-local administration surface, not an unauthenticated remote API. `config get` returns the resolved value; `config list` annotates entries whose environment override is active.

## Registration and schema ownership

A module registers its Pydantic schema under its module ID during tool/config registration. Registration is asynchronous:

```python
await config_registry.register("example", ExampleConfigSchema)
```

For every static field, registration inserts a missing `ConfigEntryRecord` containing the schema default. Existing rows are left unchanged, so operator values survive restarts and redeployments. Registration does not remove rows for fields deleted from a later schema.

Current schema locations are:

| Namespace | Source |
|---|---|
| `platform` | `src/aila/platform/config.py`, `PlatformConfigSchema` |
| `vulnerability` | `src/aila/modules/vulnerability/config_schema.py` |
| `vr` | `src/aila/modules/vr/config_schema.py` |
| `malware` | `src/aila/modules/malware/config_schema.py` |
| `forensics` | `src/aila/modules/forensics/config_schema.py` |
| `pentest` | `src/aila/modules/pentest/config_schema.py` plus its inherited live schema |
| `icuhub` | `src/aila/platform/services/icuhub/config.py`, registered by deployment-client provisioning |

Module schemas inherit `ModuleConfigBase`, which sets `extra="forbid"`. LLM model selection remains platform-owned through `platform.llm_default_model` and dynamic per-task keys rather than module-specific model fields.

## Dynamic keys and aliases

Open-ended keys use `__dynamic_families__`. Each family declares a prefix, scalar type, and optional default. The longest matching prefix wins. Examples include:

- `platform.llm_model_<task_type>` and `platform.llm_max_tokens_<task_type>`.
- `platform.llm_monthly_budget_usd_<team_id>`.
- `platform.llm_cost_per_1k_prompt_<model_slug>` and the completion counterpart.
- Pipeline thresholds, verifier models, gate consensus, and step-order controls.
- `platform.calibration_threshold_<outcome_kind>`.

A dynamic key is validated and written through the same API as a static field. It appears in list results after a DB row exists. Unknown keys that match neither a field nor a family are rejected on write.

Schemas can also declare exact aliases in `__config_aliases__`. Reads, writes, DB rows, and environment names resolve to the canonical field. The pentest live schema uses this for its dotted operator-facing names. Aliases are not fuzzy matching and never create a second stored value.

## Cache and cross-process behavior

The default in-process TTL is 60 seconds. A successful `set()`:

1. Validates the candidate and skips the write when the resolved old value already equals it.
2. Inserts or updates the canonical DB row.
3. Clears the local key cache.
4. Increments a shared Redis invalidation version when Redis is available.
5. Emits security-change audit/domain events where applicable.

Peer processes poll the Redis version with a one-second throttle and discard entries populated before a newer version. If Redis is unavailable or unconfigured, peers rely on the normal TTL. `warm_cache()` pre-populates registered static values without exempting them from later invalidation.

Runtime-editable does not mean every consumer hot-reloads. Several services read at construction and several workflow schemas document that changes affect only new runs. Restart or rerun the relevant consumer when its ownership documentation requires it. Environment and `.env` edits always require process recreation.

## Settings versus ConfigRegistry

| Concern | `Settings` | `ConfigRegistry` |
|---|---|---|
| Purpose | Database URL, report/keyring paths, JWT secret, API binding, OIDC cookie policy | Runtime provider, queue, module, safety, and feature tuning |
| Lifetime | Cached process-start object | Resolved on access with TTL/invalidation |
| Mutation | Recreate the process | Authenticated DB write or environment override |
| Storage | Environment only | Environment plus `ConfigEntryRecord` plus schema default |
| Module ownership | Never add module fields | Module registers its own schema |

Do not bypass ConfigRegistry with new module-level `os.getenv()` reads. Doing so loses DB resolution, schema validation, source reporting, and invalidation behavior.

## Operational checks

- Inspect `effective_source` before concluding that a DB update did not apply.
- Check `.env` as well as the inherited process environment; repository loading uses `override=True`.
- Verify every API and worker receives the intended environment. Config rows are global, but environment overrides can differ by process.
- After a write, allow for Redis propagation/TTL and consumer-specific snapshot behavior.
- Keep secret material in `SecretStore` or the deployment's secret manager and store only references where the owning contract requires it.

Related: [ENV_VARS.md](ENV_VARS.md) and [DEPLOYMENT.md](DEPLOYMENT.md).
