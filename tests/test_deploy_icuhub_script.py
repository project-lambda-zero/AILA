"""Behavioral tests for the combined AILA + ICUHUB deployment installer."""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]
SECRET_KEYS = (
    "ICUHUB_KEK_HOST_FILE",
    "ICUHUB_CONSUMER_OAUTH_SIGNING_KEY_HOST_FILE",
    "ICUHUB_CONSUMER_OAUTH_CLIENT_SECRET_HOST_FILE",
)
SAFE_REVISIONS = (
    "0008_personal_identity_contract",
    "0009_consumer_grants",
    "0010_vendor_oauth",
    "0011_deferred_action_grants",
    "0012_raw_batch_retention",
    "0013_local_authentication",
    "0014_consumer_browser_onboarding",
    "0015_personal_owner_map_runtime_insert",
    "0016_consent_grant_bindings",
    "0017_empty_full_grants",
    "0018_local_browser_session_csrf_contract",
    "0019_operation_snapshots",
)
STAGED_REVISIONS = (
    "0001_initial",
    "0002_system_functions",
    "0003_system_lookups",
    "0004_exception_state",
    "0005_action_natural_key",
    "0006_personal_identity_expand",
    "0007_personal_identity_backfill",
)

MOCK_DOCKER = r"""#!/usr/bin/env bash
set -euo pipefail

# Record exact argument boundaries without evaluating or reading any secrets.
{
  printf '\036docker\037'
  printf '%s\037' "$@"
} >> "$MOCK_DOCKER_LOG"

args=("$@")
volume_exists="${MOCK_DOCKER_VOLUME_EXISTS:-1}"
if [[ -n ${MOCK_DOCKER_LIFECYCLE_STATE:-} && -f $MOCK_DOCKER_LIFECYCLE_STATE ]]; then
  volume_exists=1
fi

if [[ ${1:-} == compose && ${2:-} == version ]]; then
  exit 0
fi
if [[ ${1:-} == info ]]; then
  exit 0
fi
if [[ ${1:-} == volume ]]; then
  case ${2:-} in
    inspect)
      [[ $volume_exists == 1 ]]
      exit $?
      ;;
    ls)
      if [[ $volume_exists == 1 ]]; then
        printf '%s\n' icuhub_postgres_data
      fi
      exit 0
      ;;
  esac
fi

if [[ ${1:-} == compose ]]; then
  index=1
  operation=""
  while (( index < $# )); do
    case ${args[$index]} in
      --project-name|--env-file|-f)
        (( index += 2 ))
        ;;
      *)
        operation="${args[$index]}"
        break
        ;;
    esac
  done

  case "$operation" in
    run)
      if [[ -n ${MOCK_DOCKER_LIFECYCLE_STATE:-} ]]; then
        for argument in "$@"; do
          if [[ $argument == icuhub-migrate ]]; then
            printf '%s\n' '0019_operation_snapshots' > "$MOCK_DOCKER_LIFECYCLE_STATE"
            break
          fi
        done
      fi
      exit 0
      ;;
    version|config|up|stop|down)
      exit 0
      ;;
    exec)
      is_sql=0
      for argument in "$@"; do
        if [[ $argument == icuhub-postgres ]]; then
          is_sql=1
          break
        fi
      done
      # API and frontend health probes succeed immediately.
      if (( is_sql == 0 )); then
        exit 0
      fi

      sql="${args[${#args[@]}-1]}"
      if [[ $sql == "SELECT to_regclass('alembic_version') IS NOT NULL;" ]]; then
        if [[ ${MOCK_ICUHUB_SQL_FAILURE:-} == version-table ]]; then
          printf 'mock version-table query failure\n' >&2
          exit 1
        fi
        printf '%s\n' "${MOCK_ICUHUB_VERSION_TABLE:-t}"
        exit 0
      fi
      if [[ $sql == "SELECT (to_regclass('tenant') IS NOT NULL) OR (to_regclass('connection') IS NOT NULL);" ]]; then
        if [[ ${MOCK_ICUHUB_SQL_FAILURE:-} == initial-tables ]]; then
          printf 'mock initial-tables query failure\n' >&2
          exit 1
        fi
        printf '%s\n' "${MOCK_ICUHUB_INITIAL_TABLES:-f}"
        exit 0
      fi
      if [[ $sql == "SELECT version_num FROM alembic_version ORDER BY version_num;" ]]; then
        if [[ ${MOCK_ICUHUB_SQL_FAILURE:-} == revisions ]]; then
          printf 'mock revisions query failure\n' >&2
          exit 1
        fi
        if [[ -n ${MOCK_DOCKER_LIFECYCLE_STATE:-} && -f $MOCK_DOCKER_LIFECYCLE_STATE ]]; then
          cat "$MOCK_DOCKER_LIFECYCLE_STATE"
        else
          printf '%s\n' "${MOCK_ICUHUB_REVISIONS-0008_personal_identity_contract}"
        fi
        exit 0
      fi
      printf 'unsupported mock SQL query\n' >&2
      exit 91
      ;;
  esac
fi

printf 'unsupported mock docker invocation\n' >&2
exit 90
"""


def _find_bash() -> str | None:
    if os.name != "nt":
        return shutil.which("bash")
    # Windows' first bash.exe can be WSL, which cannot consume these Win32
    # subprocess paths. Prefer Git Bash's MSYS runtime when running there.
    for variable in ("ProgramFiles", "ProgramFiles(x86)"):
        root = os.environ.get(variable)
        if root:
            candidate = Path(root) / "Git" / "bin" / "bash.exe"
            if candidate.is_file():
                return str(candidate)
    return None


BASH = _find_bash()
pytestmark = pytest.mark.skipif(BASH is None, reason="a compatible Bash runtime is unavailable")


class _DeployRepo:
    def __init__(self, tmp_path: Path) -> None:
        self.root = tmp_path / "repo"
        self.root.mkdir()
        for relative in (
            "scripts/deploy_icuhub.sh",
            "infra/utilities/docker-compose.full.yml",
            "infra/utilities/docker-compose.full.icuhub.yml",
        ):
            destination = self.root / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(REPO_ROOT / relative, destination)

        self.script = self.root / "scripts" / "deploy_icuhub.sh"
        self.script.chmod(0o755)
        self.log_path = self.root / "docker-argv.log"
        self.secret_values: list[str] = []
        env_lines: list[str] = []
        secret_dir = self.root / "operator-secrets"
        secret_dir.mkdir()
        for key, filename in zip(
            SECRET_KEYS,
            ("kek", "consumer-signing-key", "consumer-client-secret"),
            strict=True,
        ):
            path = secret_dir / filename
            value = f"test-only-{filename}-secret-payload"
            path.write_text(value, encoding="utf-8")
            self.secret_values.append(value)
            env_lines.append(f"{key}={path.as_posix()}")
        self.env_path = self.root / ".env"
        self.env_path.write_text("\n".join(env_lines) + "\n", encoding="utf-8", newline="\n")

        self.mock_bin = self.root / "mock-bin"
        self.mock_bin.mkdir()
        mock_docker = self.mock_bin / "docker"
        mock_docker.write_text(MOCK_DOCKER, encoding="utf-8", newline="\n")
        mock_docker.chmod(0o755)

    def set_secret_path(self, key: str, value: str) -> None:
        lines = self.env_path.read_text(encoding="utf-8").splitlines()
        prefix = f"{key}="
        for index, line in enumerate(lines):
            if line.startswith(prefix):
                lines[index] = prefix + value
                break
        else:
            raise AssertionError(f"missing generated setting {key}")
        self.env_path.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")

    def run(
        self,
        action: str,
        *,
        revisions: str = "0008_personal_identity_contract",
        version_table: str = "t",
        initial_tables: str = "f",
        volume_exists: bool = True,
        sql_failure: str = "",
        lifecycle_state: bool = False,
    ) -> subprocess.CompletedProcess[str]:
        assert BASH is not None
        env = os.environ.copy()
        for key in SECRET_KEYS:
            env.pop(key, None)
        env.update(
            {
                "PATH": os.pathsep.join((str(self.mock_bin), env.get("PATH", ""))),
                "MOCK_DOCKER_LOG": self.log_path.as_posix(),
                "MOCK_DOCKER_VOLUME_EXISTS": "1" if volume_exists else "0",
                "MOCK_ICUHUB_VERSION_TABLE": version_table,
                "MOCK_ICUHUB_INITIAL_TABLES": initial_tables,
                "MOCK_ICUHUB_REVISIONS": revisions,
                "MOCK_ICUHUB_SQL_FAILURE": sql_failure,
                "MOCK_DOCKER_LIFECYCLE_STATE": (
                    (self.root / "icuhub-lifecycle-revision").as_posix()
                    if lifecycle_state
                    else ""
                ),
                "DEPLOY_ICUHUB_HEALTH_TIMEOUT": "1",
            }
        )
        completed = subprocess.run(
            [BASH, self.script.as_posix(), action],
            cwd=self.root,
            env=env,
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )
        exposed_text = completed.stdout + completed.stderr + self._raw_log()
        for value in self.secret_values:
            assert value not in exposed_text
        return completed

    def _raw_log(self) -> str:
        if not self.log_path.exists():
            return ""
        return self.log_path.read_text(encoding="utf-8")

    def docker_calls(self) -> list[list[str]]:
        # Record separator starts each invocation; unit separator terminates
        # each argument, including arguments containing whitespace/newlines.
        return [
            record.split("\x1f")[:-1]
            for record in self._raw_log().split("\x1e")
            if record
        ]


@pytest.fixture
def deploy_repo(tmp_path: Path) -> _DeployRepo:
    return _DeployRepo(tmp_path)


def _compose_operation(call: list[str]) -> str | None:
    if call[:2] != ["docker", "compose"]:
        return None
    index = 2
    while index < len(call):
        if call[index] in {"--project-name", "--env-file", "-f"}:
            index += 2
            continue
        return call[index]
    return None


def _is_aila_migration(call: list[str]) -> bool:
    return _compose_operation(call) == "run" and "alembic" in call and call[-2:] == ["upgrade", "head"]


def _is_icuhub_migration(call: list[str]) -> bool:
    return _compose_operation(call) == "run" and "icuhub-migrate" in call


def _is_fresh_initialization(call: list[str]) -> bool:
    return _compose_operation(call) == "run" and "scripts/db_init.py" in call


def _is_remaining_startup(call: list[str]) -> bool:
    return call[-3:] == ["up", "-d", "--build"] and _compose_operation(call) == "up"


def _assert_no_migration_or_remaining_startup(calls: list[list[str]]) -> None:
    assert not any(_is_aila_migration(call) for call in calls)
    assert not any(_is_icuhub_migration(call) for call in calls)
    assert not any(_is_fresh_initialization(call) for call in calls)
    assert not any(_is_remaining_startup(call) for call in calls)


@pytest.mark.parametrize("revision", SAFE_REVISIONS)
def test_upgrade_safe_revision_migrates_in_order_then_starts_remaining_services(
    deploy_repo: _DeployRepo, revision: str
) -> None:
    completed = deploy_repo.run("--upgrade", revisions=revision)

    assert completed.returncode == 0, completed.stdout + completed.stderr
    calls = deploy_repo.docker_calls()
    aila_migrations = [index for index, call in enumerate(calls) if _is_aila_migration(call)]
    icuhub_migrations = [index for index, call in enumerate(calls) if _is_icuhub_migration(call)]
    remaining_startups = [index for index, call in enumerate(calls) if _is_remaining_startup(call)]
    assert len(aila_migrations) == 1
    assert len(icuhub_migrations) == 1
    assert len(remaining_startups) == 1
    assert aila_migrations[0] < icuhub_migrations[0] < remaining_startups[0]
    assert not any(_is_fresh_initialization(call) for call in calls)
    assert "AILA + ICUHUB container health checks passed" in completed.stdout


def test_fresh_installation_head_is_accepted_by_immediate_upgrade(
    deploy_repo: _DeployRepo,
) -> None:
    fresh = deploy_repo.run(
        "--fresh", volume_exists=False, lifecycle_state=True
    )
    assert fresh.returncode == 0, fresh.stdout + fresh.stderr

    upgrade = deploy_repo.run(
        "--upgrade", volume_exists=False, lifecycle_state=True
    )

    assert upgrade.returncode == 0, upgrade.stdout + upgrade.stderr
    calls = deploy_repo.docker_calls()
    assert sum(_is_fresh_initialization(call) for call in calls) == 1
    assert sum(_is_aila_migration(call) for call in calls) == 1
    assert sum(_is_icuhub_migration(call) for call in calls) == 2
    assert sum(_is_remaining_startup(call) for call in calls) == 2
    revision_queries = [
        call for call in calls
        if call[-1:] == ["SELECT version_num FROM alembic_version ORDER BY version_num;"]
    ]
    assert len(revision_queries) == 1


@pytest.mark.parametrize("revision", STAGED_REVISIONS)
def test_upgrade_staged_revision_refuses_with_owner_map_and_inspection_guidance(
    deploy_repo: _DeployRepo, revision: str
) -> None:
    completed = deploy_repo.run("--upgrade", revisions=revision)

    assert completed.returncode == 1
    assert f"revision/state {revision}" in completed.stderr
    assert "owners.json" in completed.stderr
    assert "migrate --owner-map" in completed.stderr
    assert "0006_personal_identity_expand" in completed.stderr
    assert "0007_personal_identity_backfill" in completed.stderr
    assert "mandatory inspection" in completed.stderr
    assert "quarantine_reason" in completed.stderr
    assert "owner_user_id" in completed.stderr
    _assert_no_migration_or_remaining_startup(deploy_repo.docker_calls())


@pytest.mark.parametrize(
    ("revisions", "expected_error"),
    (
        ("", "ICUHUB alembic_version has no revision"),
        (
            "0008_personal_identity_contract\n0009_consumer_grants",
            "ICUHUB alembic_version must contain exactly one nonempty revision",
        ),
        ("0099_future", "unknown ICUHUB revision '0099_future'"),
    ),
    ids=("missing", "multiple", "unknown"),
)
def test_upgrade_invalid_revision_state_fails_closed_without_fresh_initialization(
    deploy_repo: _DeployRepo, revisions: str, expected_error: str
) -> None:
    completed = deploy_repo.run("--upgrade", revisions=revisions)

    assert completed.returncode == 1
    assert expected_error in completed.stderr
    _assert_no_migration_or_remaining_startup(deploy_repo.docker_calls())


@pytest.mark.parametrize(
    ("version_table", "sql_failure", "expected_error"),
    (
        ("t", "version-table", "cannot query ICUHUB version storage"),
        ("f", "initial-tables", "cannot query initial ICUHUB tables"),
        ("t", "revisions", "cannot read ICUHUB alembic_version"),
    ),
)
def test_upgrade_sql_query_failure_fails_closed_without_fresh_initialization(
    deploy_repo: _DeployRepo, version_table: str, sql_failure: str, expected_error: str
) -> None:
    completed = deploy_repo.run(
        "--upgrade",
        version_table=version_table,
        sql_failure=sql_failure,
    )

    assert completed.returncode == 1
    assert expected_error in completed.stderr
    _assert_no_migration_or_remaining_startup(deploy_repo.docker_calls())


def test_fresh_refuses_existing_icuhub_volume_before_starting_services(deploy_repo: _DeployRepo) -> None:
    completed = deploy_repo.run("--fresh", volume_exists=True)

    assert completed.returncode == 1
    assert "--fresh refuses to reuse the existing ICUHUB volume" in completed.stderr
    calls = deploy_repo.docker_calls()
    assert any(call[:3] == ["docker", "volume", "ls"] for call in calls)
    assert not any(_compose_operation(call) in {"up", "stop", "run", "exec", "down"} for call in calls)


@pytest.mark.parametrize("secret_key", SECRET_KEYS)
def test_relative_secret_file_path_is_rejected_before_docker_state_changes(
    deploy_repo: _DeployRepo, secret_key: str
) -> None:
    deploy_repo.set_secret_path(secret_key, "relative/secrets/secret-file")

    completed = deploy_repo.run("--upgrade")

    assert completed.returncode == 1
    assert f"{secret_key} must be an absolute host file path" in completed.stderr
    calls = deploy_repo.docker_calls()
    assert not any(call[:2] == ["docker", "volume"] for call in calls)
    assert not any(_compose_operation(call) in {"up", "stop", "run", "exec", "down"} for call in calls)
