#!/usr/bin/env bash
# Deploy the opt-in AILA + pinned ICUHUB Compose stack without changing the
# AILA-only deployment path. Persistent volumes are never deleted.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASE_COMPOSE="$REPO_ROOT/infra/utilities/docker-compose.full.yml"
ICUHUB_COMPOSE="$REPO_ROOT/infra/utilities/docker-compose.full.icuhub.yml"
ENV_FILE="$REPO_ROOT/.env"
ICUHUB_VOLUME="icuhub_postgres_data"
ICUHUB_REVISION="a850ad9dbdac6931ab3faab5b3e523f568008ded"
HEALTH_TIMEOUT_SECONDS="${DEPLOY_ICUHUB_HEALTH_TIMEOUT:-300}"

COMPOSE=(
  docker compose
  --project-name aila-full
  --env-file "$ENV_FILE"
  -f "$BASE_COMPOSE"
  -f "$ICUHUB_COMPOSE"
)

log() {
  printf '\n==> %s\n' "$*"
}

die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
Usage: scripts/deploy_icuhub.sh --fresh | --upgrade | --down

  --fresh    Initialize AILA and migrate a new ICUHUB database. Refuses an
             existing ICUHUB PostgreSQL volume.
  --upgrade  Migrate an initialized AILA + ICUHUB deployment to current heads.
  --down     Stop the combined stack without deleting any volumes.

The repo-root .env and all required ICUHUB secret files are mandatory for
fresh/upgrade. No secret values are printed by this script.
EOF
}

ACTION=""
if [[ $# -eq 1 ]]; then
  case "$1" in
    --fresh) ACTION="fresh" ;;
    --upgrade) ACTION="upgrade" ;;
    --down) ACTION="down" ;;
    -h|--help)
      usage
      exit 0
      ;;
    *) ;;
  esac
fi
if [[ -z "$ACTION" ]]; then
  usage >&2
  exit 2
fi
[[ "$HEALTH_TIMEOUT_SECONDS" =~ ^[1-9][0-9]*$ ]] || \
  die "DEPLOY_ICUHUB_HEALTH_TIMEOUT must be a positive integer."

command -v docker >/dev/null 2>&1 || die "docker is required."
docker compose version >/dev/null 2>&1 || die "the docker compose plugin is required."
docker info >/dev/null 2>&1 || die "the Docker daemon is not reachable."
[[ -f "$BASE_COMPOSE" ]] || die "missing $BASE_COMPOSE"
[[ -f "$ICUHUB_COMPOSE" ]] || die "missing $ICUHUB_COMPOSE"
[[ -f "$ENV_FILE" ]] || die "missing repo-root .env; create it from .env.example first."

# Validate interpolation, required variables, service commands, and bind mounts
# without emitting the fully rendered configuration (which contains secrets).
"${COMPOSE[@]}" config --quiet

# Resolve only the requested key from the process environment or .env. Do not
# source .env: it is Compose configuration, not a shell program.
env_value() {
  local key="$1"
  local line value=""
  if [[ -v "$key" ]]; then
    printf '%s' "${!key}"
    return 0
  fi
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    if [[ "$line" =~ ^[[:space:]]*(export[[:space:]]+)?${key}[[:space:]]*=(.*)$ ]]; then
      value="${BASH_REMATCH[2]}"
    fi
  done < "$ENV_FILE"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  if [[ ${#value} -ge 2 && ${value:0:1} == '"' && ${value: -1} == '"' ]]; then
    value="${value:1:${#value}-2}"
  elif [[ ${#value} -ge 2 && ${value:0:1} == "'" && ${value: -1} == "'" ]]; then
    value="${value:1:${#value}-2}"
  elif [[ "$value" =~ ^(.*[^[:space:]])[[:space:]]+#.*$ ]]; then
    value="${BASH_REMATCH[1]}"
  fi
  printf '%s' "$value"
}

preflight_secret_files() {
  local key path
  for key in \
    ICUHUB_KEK_HOST_FILE \
    ICUHUB_CONSUMER_OAUTH_SIGNING_KEY_HOST_FILE \
    ICUHUB_CONSUMER_OAUTH_CLIENT_SECRET_HOST_FILE
  do
    path="$(env_value "$key")"
    [[ -n "$path" ]] || die "$key must be set to an absolute host file path."
    if [[ "$path" != /* && ! "$path" =~ ^[A-Za-z]:[\\/] ]]; then
      die "$key must be an absolute host file path, not a repository-relative path."
    fi
    [[ -f "$path" && -r "$path" ]] || \
      die "$key must reference a readable regular file; no secret content was read."
  done
}

refuse_staged_icuhub() {
  printf 'ERROR: Refusing unattended ICUHUB direct-head migration at revision/state %s.\n' "$1" >&2
  printf '%s\n' \
    'The revision cannot prove that the explicit owner map and mandatory human' \
    'inspection were completed. No ICUHUB data was migrated by this installer.' \
    '' \
    'Follow "Migrate existing installations" in the pinned ICUHUB README (commit' \
    "${ICUHUB_REVISION}), not a downgrade:" >&2
  cat >&2 <<'EOF'
  1. Stop every old ICUHUB API/worker, take a restorable backup, and preserve
     the existing KEK configuration and migration-role database access.
  2. For an unversioned or 0001-0005 installation, expand only to
     0006_personal_identity_expand. Create owners.json manually with
     schema_version=1 and one reviewed connection_id, oidc_issuer,
     oidc_subject, and display_name mapping per connection. Never infer owners.
  3. While exactly at 0006, apply that map with `migrate --owner-map
     owners.json`, then migrate to 0007_personal_identity_backfill to backfill
     ownership and rewrap eligible credentials.
  4. STOP after 0007. Require both connection.quarantine_reason and
     credential.quarantine_reason to be NULL everywhere. Inspect every intended
     connection.owner_user_id and every credential owner_user_id, connection_id,
     field_name, and aad_version=2. Any quarantine or incorrect binding is a
     stop condition; do not unquarantine by reassignment.
  5. Only after that inspection passes, migrate to head. Then rerun
     scripts/deploy_icuhub.sh --upgrade.

The pinned-image commands are:
  python -m icuhub migrate --to 0006_personal_identity_expand
  python -m icuhub migrate --owner-map owners.json
  python -m icuhub migrate --to 0007_personal_identity_backfill
  # perform the mandatory inspection above
  python -m icuhub migrate --to head
For Compose, replace `python -m icuhub` with the combined-files `docker compose
... run --rm icuhub-migrate` command and bind owners.json read-only. At 0006 or
0007, resume only at the runbook-directed step; never repeat a stage blindly.
Restore the backup rather than downgrading across the credential rewrap.
EOF
  exit 1
}

icuhub_sql() {
  local sql="$1"
  "${COMPOSE[@]}" exec -T icuhub-postgres sh -c \
    'export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -Atqc "$1"' \
    sh "$sql"
}

check_icuhub_upgrade_safe() {
  local has_version_table has_initial_tables versions_output version
  local -a versions
  has_version_table="$(icuhub_sql "SELECT to_regclass('alembic_version') IS NOT NULL;")" || \
    die "cannot query ICUHUB version storage; refusing to treat a query error as fresh."

  if [[ "$has_version_table" == "f" ]]; then
    has_initial_tables="$(icuhub_sql "SELECT (to_regclass('tenant') IS NOT NULL) OR (to_regclass('connection') IS NOT NULL);")" || \
      die "cannot query initial ICUHUB tables; refusing to treat a query error as fresh."
    case "$has_initial_tables" in
      t) refuse_staged_icuhub "unversioned with initial tenant/connection tables" ;;
      f) return 0 ;; # Missing version storage and initial tables: genuinely fresh.
      *) die "unrecognized ICUHUB initial-table probe result; refusing automatic migration." ;;
    esac
  elif [[ "$has_version_table" != "t" ]]; then
    die "unrecognized ICUHUB version-table probe result; refusing automatic migration."
  fi

  versions_output="$(icuhub_sql "SELECT version_num FROM alembic_version ORDER BY version_num;")" || \
    die "cannot read ICUHUB alembic_version; refusing automatic migration."
  [[ -n "$versions_output" ]] || \
    die "ICUHUB alembic_version has no revision; use the upstream staged migration runbook."
  mapfile -t versions <<< "$versions_output"
  [[ ${#versions[@]} -eq 1 && -n "${versions[0]}" ]] || \
    die "ICUHUB alembic_version must contain exactly one nonempty revision; refusing automatic migration."
  version="${versions[0]}"

  case "$version" in
    0008_personal_identity_contract|\
    0009_consumer_grants|\
    0010_vendor_oauth|\
    0011_deferred_action_grants|\
    0012_raw_batch_retention|\
    0013_local_authentication|\
    0014_consumer_browser_onboarding|\
    0015_personal_owner_map_runtime_insert|\
    0016_consent_grant_bindings|\
    0017_empty_full_grants|\
    0018_local_browser_session_csrf_contract|\
    0019_operation_snapshots)
      return 0
      ;;
    0001_initial|\
    0002_system_functions|\
    0003_system_lookups|\
    0004_exception_state|\
    0005_action_natural_key|\
    0006_personal_identity_expand|\
    0007_personal_identity_backfill)
      refuse_staged_icuhub "$version"
      ;;
    *)
      die "unknown ICUHUB revision '$version'; refusing automatic migration and requiring the pinned upstream migration runbook."
      ;;
  esac
}

wait_for() {
  local label="$1"
  shift
  local deadline=$((SECONDS + HEALTH_TIMEOUT_SECONDS))
  until "$@" >/dev/null 2>&1; do
    if ((SECONDS >= deadline)); then
      die "$label did not become ready within ${HEALTH_TIMEOUT_SECONDS}s; inspect the combined Compose service logs."
    fi
    sleep 2
  done
  printf '%s\n' "$label is ready."
}

probe_icuhub() {
  local path="$1"
  "${COMPOSE[@]}" exec -T icuhub-api python -c \
    'import sys, urllib.request; response = urllib.request.urlopen("http://127.0.0.1:8080" + sys.argv[1], timeout=5); response.read(1); response.close()' \
    "$path"
}

probe_aila() {
  "${COMPOSE[@]}" exec -T api python -c '
import json
import urllib.request
with urllib.request.urlopen("http://127.0.0.1:8000/health", timeout=5) as response:
    payload = json.load(response)
if payload.get("status") != "healthy":
    raise SystemExit("AILA /health status is not healthy")
'
}

probe_frontend() {
  "${COMPOSE[@]}" exec -T frontend node -e '
fetch("http://127.0.0.1:3000/", { signal: AbortSignal.timeout(5000) })
  .then(async (response) => {
    await response.arrayBuffer();
    if (!response.ok) throw new Error("frontend HTTP status " + response.status);
  })
  .catch(() => { process.exitCode = 1; });
'
}

if [[ "$ACTION" == "down" ]]; then
  log "Stopping AILA + ICUHUB (persistent volumes are preserved)"
  "${COMPOSE[@]}" down
  printf 'Combined stack stopped. No volumes were deleted.\n'
  exit 0
fi

preflight_secret_files

if [[ "$ACTION" == "fresh" && -n "$(docker volume ls --quiet --filter "name=^${ICUHUB_VOLUME}$")" ]]; then
  die "--fresh refuses to reuse the existing ICUHUB volume; use --upgrade for an initialized installation or follow your operator backup/retention runbook."
fi
if [[ "$ACTION" == "upgrade" ]] && ! docker volume inspect "$ICUHUB_VOLUME" >/dev/null 2>&1; then
  die "--upgrade requires the existing ICUHUB volume; use --fresh for a new installation."
fi

log "Starting PostgreSQL and Redis dependencies"
"${COMPOSE[@]}" up -d --build --wait --wait-timeout "$HEALTH_TIMEOUT_SECONDS" \
  postgres redis icuhub-postgres

# Existing application processes must not cross an ICUHUB schema/KEK boundary.
"${COMPOSE[@]}" stop icuhub-api icuhub-worker

if [[ "$ACTION" == "upgrade" ]]; then
  log "Checking ICUHUB migration safety"
  check_icuhub_upgrade_safe
  log "Applying AILA Alembic migrations through head"
  "${COMPOSE[@]}" run --rm --no-deps --build --entrypoint alembic \
    api -c /app/src/aila/alembic.ini upgrade head
else
  log "Initializing the fresh AILA database"
  "${COMPOSE[@]}" run --rm --no-deps --build --entrypoint python \
    api scripts/db_init.py
fi

log "Applying ICUHUB migrations through head"
"${COMPOSE[@]}" run --rm --no-deps --build icuhub-migrate

log "Starting the remaining AILA + ICUHUB services"
"${COMPOSE[@]}" up -d --build

wait_for "ICUHUB /healthz" probe_icuhub /healthz
wait_for "ICUHUB /readyz" probe_icuhub /readyz
wait_for "AILA /health (healthy JSON status)" probe_aila
wait_for "AILA frontend HTTP" probe_frontend

log "AILA + ICUHUB container health checks passed"
printf '%s\n' "This combined stack is not live-certified; complete separate IdP and vendor acceptance."
printf '%s\n' "Final step: using an authenticated god-tier admin session, PUT /admin/integrations/icuhub/client with the registered client configuration and secret (not shown here)."
