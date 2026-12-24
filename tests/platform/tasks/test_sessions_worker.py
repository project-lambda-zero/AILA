"""Real ARQ registration, deployment consumers, and live principal revalidation."""
from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from uuid import uuid4

import pytest
import yaml

from aila.platform.contracts import utc_now
from aila.platform.sessions.service import TurnSnapshot
from aila.platform.tasks import chat
from aila.platform.tasks.template import _REGISTRY
from aila.platform.tasks.worker import WorkerSettings
from aila.storage.database import async_session_scope
from aila.storage.db_models import ApiKeyRecord, UserRecord

_ROOT = Path(__file__).resolve().parents[3]


def _turn() -> TurnSnapshot:
    now = utc_now()
    return TurnSnapshot(
        id="turn-1",
        session_id="session-1",
        user_id="user-1",
        team_id="team-a",
        role="operator",
        auth_type="user",
        auth_snapshot={"home_team_id": "team-a", "icuhub_grant_id": None},
        user_message_id="message-1",
        assistant_message_id=None,
        idempotency_key="request-1",
        request_hash="hash-1",
        status="queued",
        task_id="task-1",
        attempt=1,
        provider_checkpoint=None,
        tool_steps_used=0,
        error=None,
        created_at=now,
        updated_at=now,
        started_at=None,
        completed_at=None,
    )


def test_real_worker_settings_registers_sessions_handler() -> None:
    task_name = chat.run_chat_turn.__name__
    registered = _REGISTRY.get_task(task_name)
    assert registered is not None
    assert registered.track == "sessions"
    arq_function = next(fn for fn in WorkerSettings.functions if fn.name == task_name)
    assert arq_function.coroutine is chat.run_chat_turn
    from aila.platform.tasks.sweeps import all_periodic_sweeps

    sweeps = all_periodic_sweeps()
    assert "sessions.orphan_turns" in sweeps
    assert "sessions.expired_unbound_attachments" in sweeps


def test_local_and_compose_consumers_start_sessions_worker() -> None:
    start = (_ROOT / "start.sh").read_text(encoding="utf-8")
    start_linux = (_ROOT / "start-linux.sh").read_text(encoding="utf-8")
    worker_default = next(
        line for line in start.splitlines() if line.startswith(': "${WORKERS:=')
    )
    assert " sessions" in worker_default
    assert "sessions" in start_linux
    compose = yaml.safe_load(
        (_ROOT / "infra/utilities/docker-compose.full.yml").read_text(encoding="utf-8")
    )
    service = compose["services"]["worker-sessions"]
    assert service["command"] == ["worker", "-q", "sessions"]
    assert "aila_data:/app/data" in service["volumes"]


@pytest.mark.asyncio
@pytest.mark.parametrize("mutation", ["inactive", "role", "home_team", "membership"])
async def test_user_revalidation_rejects_live_security_changes(
    test_db: None,
    mutation: str,
) -> None:
    async with async_session_scope() as db:
        user = UserRecord(username=f"chat-revalidate-{uuid4().hex}", role="operator")
        user.team_id = "team-a"
        if mutation == "inactive":
            user.is_active = False
        elif mutation == "role":
            user.role = "admin"
        elif mutation == "home_team":
            user.team_id = "team-b"
        db.add(user)
        await db.commit()
        await db.refresh(user)
        turn = replace(
            _turn(),
            user_id=user.id,
            team_id="team-b" if mutation == "membership" else "team-a",
        )

    with pytest.raises(PermissionError):
        await chat._revalidate_principal(turn)


@pytest.mark.asyncio
async def test_worker_revalidation_rejects_revoked_api_key(
    test_db: None,
) -> None:
    async with async_session_scope() as db:
        key = ApiKeyRecord(
            hashed_key=uuid4().hex,
            key_prefix=f"prefix-{uuid4().hex[:8]}",
            role="admin",
            label="revoked-chat-worker",
            created_by="test-fixture",
            created_at=utc_now(),
            revoked_at=utc_now(),
        )
        db.add(key)
        await db.commit()
        await db.refresh(key)
        turn = replace(
            _turn(),
            user_id=key.id,
            team_id=key.team_id,
            role=key.role,
            auth_type="api_key",
            auth_snapshot={"home_team_id": key.team_id, "icuhub_grant_id": None},
        )

    with pytest.raises(PermissionError, match="inactive or revoked"):
        await chat._revalidate_principal(turn)
