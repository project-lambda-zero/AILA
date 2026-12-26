"""Static and focused script regressions for the disposable OCI host contract.

These tests deliberately do not claim live Docker/cgroup acceptance. The real
recreated-host command is documented in docs/DEPLOYMENT.md.
"""
from __future__ import annotations

import asyncio
import os
import shlex
import shutil
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml

from aila.platform.services.sandbox.backends.base import probe_binary
from tools.pentest.smoke_live_oci import _dind_launch, _limited_inner_launch

_REPO = Path(__file__).resolve().parents[3]
_ACCEPTANCE = _REPO / "tools" / "pentest" / "acceptance"
_DOCKERFILE = (_ACCEPTANCE / "Dockerfile").read_text(encoding="utf-8")
_ENTRYPOINT = _ACCEPTANCE / "entrypoint.sh"
_ENTRYPOINT_TEXT = _ENTRYPOINT.read_text(encoding="utf-8")
_COMPOSE_PATH = _REPO / "infra" / "utilities" / "docker-compose.sandbox-host.yml"
_WORKFLOW_TEXT = (_REPO / ".github" / "workflows" / "pentest-live-acceptance.yml").read_text(encoding="utf-8")
_DIND_IMAGE = "docker@sha256:" + "ab" * 32


class _SbinProbeSSH:
    def __init__(self) -> None:
        self.command = ""

    async def run_command_full(
        self,
        integration,
        command: str,
        timeout_seconds: float | None = None,
        connect_timeout: float = 15.0,
    ) -> tuple[str, str, int]:
        del integration, timeout_seconds, connect_timeout
        self.command = command
        # Simulate a non-login PATH without sbin: only the explicit fallback
        # finds the package installed by conntrack-tools.
        return "/usr/sbin/conntrack\n", "", 0


def test_probe_binary_finds_conntrack_when_path_has_no_sbin() -> None:
    ssh = _SbinProbeSSH()
    host = SimpleNamespace(host="sandbox.internal", port=22)

    resolved = asyncio.run(probe_binary(ssh, host, "conntrack"))  # type: ignore[arg-type]

    assert resolved == "/usr/sbin/conntrack"
    for directory in ("/usr/local/bin", "/usr/local/sbin", "/usr/bin", "/usr/sbin", "/bin", "/sbin"):
        assert f"{directory}/conntrack" in ssh.command


def test_image_provisions_deterministic_account_and_exact_sudoers() -> None:
    assert "conntrack-tools" in _DOCKERFILE
    assert "usermod -p '*' aila" in _DOCKERFILE
    assert "install -d -m 0755 -o aila -g aila /home/aila" in _DOCKERFILE
    assert "chown 0:0 /etc/sudoers.d/aila" in _DOCKERFILE
    assert "chmod 0440 /etc/sudoers.d/aila" in _DOCKERFILE

    rules = [line for line in _DOCKERFILE.splitlines() if "NOPASSWD:" in line]
    assert len(rules) == 4
    for binary in ("nft", "ip", "conntrack", "kill"):
        rule = next(line for line in rules if f"/{binary}," in line)
        for directory in ("/usr/local/bin", "/usr/local/sbin", "/usr/bin", "/usr/sbin", "/bin", "/sbin"):
            assert f"{directory}/{binary}" in rule


@pytest.mark.skipif(shutil.which("sh") is None, reason="POSIX shell unavailable")
def test_entrypoint_rejects_missing_public_key_before_provisioning() -> None:
    env = os.environ.copy()
    env.pop("ACCEPT_SSH_PUBKEY", None)

    completed = subprocess.run(
        [str(shutil.which("sh")), str(_ENTRYPOINT)],
        env=env,
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )

    assert completed.returncode != 0
    assert "ACCEPT_SSH_PUBKEY is required" in completed.stderr


def test_entrypoint_asserts_ownership_modes_key_and_sshd_policy() -> None:
    assert "assert_metadata /home/aila \"$account_metadata:755\"" in _ENTRYPOINT_TEXT
    assert "assert_metadata /home/aila/.ssh \"$account_metadata:700\"" in _ENTRYPOINT_TEXT
    assert "assert_metadata /home/aila/.ssh/authorized_keys \"$account_metadata:600\"" in _ENTRYPOINT_TEXT
    assert "assert_metadata /etc/sudoers.d/aila 0:0:440" in _ENTRYPOINT_TEXT
    assert "ssh-keygen -l -f /home/aila/.ssh/authorized_keys" in _ENTRYPOINT_TEXT
    assert '[ "$shadow_password" = \'*\' ]' in _ENTRYPOINT_TEXT
    assert "/usr/sbin/sshd -t" in _ENTRYPOINT_TEXT
    for policy in ("pubkeyauthentication yes", "passwordauthentication no", "permitrootlogin no"):
        assert policy in _ENTRYPOINT_TEXT


def test_entrypoint_rejects_private_threaded_or_misparented_cgroups() -> None:
    assert '""|/)' in _ENTRYPOINT_TEXT
    assert "private or invalid cgroup v2 namespace" in _ENTRYPOINT_TEXT
    assert "outside configured parent" in _ENTRYPOINT_TEXT
    assert '[ "$cgroup_type" = "domain" ]' in _ENTRYPOINT_TEXT
    assert "expected 'domain'" in _ENTRYPOINT_TEXT
    assert _ENTRYPOINT_TEXT.count("assert_cgroup_contract\n") == 3  # pre/post dockerd and post-binfmt checks
    assert _ENTRYPOINT_TEXT.index("assert_cgroup_contract\n\n# Start the private Docker daemon") < _ENTRYPOINT_TEXT.index(
        "dockerd-entrypoint.sh"
    )


def test_entrypoint_checks_sudo_binfmt_and_real_limited_inner_argv() -> None:
    for command in (
        "sudo -n /usr/local/bin/nft list ruleset",
        "sudo -n /usr/local/bin/ip link show",
        "sudo -n /usr/local/bin/conntrack -L",
        "sudo -n /usr/local/bin/kill -0 $$",
    ):
        assert command in _ENTRYPOINT_TEXT
    assert "--entrypoint /usr/bin/binfmt" in _ENTRYPOINT_TEXT
    assert "/proc/sys/fs/binfmt_misc/status" in _ENTRYPOINT_TEXT
    for argv in ("--pids-limit 32", "--memory 64m", "--cpus 1", "--user 65532:65532"):
        assert argv in _ENTRYPOINT_TEXT
    for limit_file in ("pids.max", "memory.max", "cpu.max"):
        assert f"/sys/fs/cgroup/{limit_file}" in _ENTRYPOINT_TEXT
    assert _ENTRYPOINT_TEXT.index("--pids-limit 32") < _ENTRYPOINT_TEXT.index("exec /usr/sbin/sshd -D -e")


def test_smoke_launch_helpers_pin_cgroup_contract_and_limited_inner_argv() -> None:
    outer = shlex.split(_dind_launch("docker", _DIND_IMAGE, "system.slice"))
    assert "--privileged" in outer
    assert "--cgroupns=host" in outer
    assert "--cgroup-parent=system.slice" in outer

    inner = shlex.split(_limited_inner_launch("docker", _DIND_IMAGE))
    assert inner[:4] == ["docker", "exec", "aila-pentest-live-smoke-dind", "docker"]
    assert inner[inner.index("--user") + 1] == "65532:65532"
    assert inner[inner.index("--pids-limit") + 1] == "32"
    assert inner[inner.index("--memory") + 1] == "64m"
    assert inner[inner.index("--cpus") + 1] == "1"
    assert "--network" in inner and inner[inner.index("--network") + 1] == "none"
    assert "--read-only" in inner
    probe = inner[-1]
    assert "pids.max" in probe and "memory.max" in probe and "cpu.max" in probe


def test_optional_compose_and_ci_recreate_with_the_same_cgroup_contract() -> None:
    compose_text = _COMPOSE_PATH.read_text(encoding="utf-8")
    compose = yaml.safe_load(compose_text)
    service = compose["services"]["sandbox-host"]
    assert service["profiles"] == ["sandbox-host-disposable"]
    assert service["privileged"] is True
    assert service["cgroupns"] == "host"
    assert service["cgroup_parent"] == "${AILA_SANDBOX_CGROUP_PARENT:-system.slice}"
    assert service["environment"]["ACCEPT_CGROUP_PARENT"] == service["cgroup_parent"]
    assert "/var/run/docker.sock" not in compose_text

    assert "--cgroupns=host --cgroup-parent=system.slice" in _WORKFLOW_TEXT
    assert "-e ACCEPT_CGROUP_PARENT=system.slice" in _WORKFLOW_TEXT


def test_docs_require_real_recreated_host_acceptance() -> None:
    deployment = (_REPO / "docs" / "DEPLOYMENT.md").read_text(encoding="utf-8")
    assert "--profile sandbox-host-disposable up --build --force-recreate -d" in deployment
    assert "--cgroup-parent" in deployment
    assert "Live acceptance remains incomplete until this command passes" in deployment
    assert "down -v" in deployment
