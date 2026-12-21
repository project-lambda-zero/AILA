"""Focused personal execution-identity tests for task submission and recovery."""
from __future__ import annotations

import json
import sys
import types
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from sqlmodel import select

from aila.api.auth import AuthContext
from aila.platform.services.icuhub import (
    ICUHUB_EXECUTION_PRINCIPAL,
    IcuHubExecutionPrincipal,
    IcuHubGrantInactiveError,
    IcuHubGrantRequiredError,
)
from aila.platform.tasks.context import TaskContext
from aila.platform.tasks.models import TaskRecord, TaskStatus
from aila.platform.tasks.queue import (
    TaskQueue,
    _compute_task_input_hash,
    _current_task_execution_user_id,
    _current_task_icuhub_grant_id,
    _current_task_owner_user_id,
    _current_task_user_id,
    _load_recovery_identity,
    _resolve_submission_identity,
    resolve_root_icuhub_grant,
    set_transaction_local_identity,
)
from aila.platform.tasks.storage import TaskRepository
from aila.platform.tasks.template import (
    _direct_dispatch_scope,
    _DirectDispatchIdentity,
    platform_task,
)
from aila.storage.database import async_session_scope
from aila.storage.db_models import IcuHubAccountLinkRecord, UserRecord

pytestmark = pytest.mark.asyncio

_FN_PATH = "aila.modules.vr.identity_test.run"


def _task_fn():
    module_name = "aila.modules.vr.identity_test"
    module = types.ModuleType(module_name)

    async def run(**_kwargs: object) -> dict[str, object]:
        return {}

    run.__module__ = module_name
    run.__qualname__ = "run"
    module.run = run  # type: ignore[attr-defined]
    sys.modules[module_name] = module
    return run


def _queue(monkeypatch: pytest.MonkeyPatch) -> tuple[TaskQueue, AsyncMock]:
    monkeypatch.setenv("AILA_PLATFORM_REDIS_URL", "redis://identity-test")
    queue = TaskQueue(config_registry=None, module_id="vr")
    queue._drain_requested = AsyncMock(return_value=False)  # type: ignore[method-assign]
    enqueue = AsyncMock(return_value=True)
    queue._arq_enqueue_async = enqueue  # type: ignore[method-assign]
    return queue, enqueue


async def _user(*, team_id: str = "team-a") -> UserRecord:
    suffix = uuid4().hex
    async with async_session_scope() as session:
        user = UserRecord(
            username=f"identity-{suffix}",
            role="operator",
        )
        user.team_id = team_id
        session.add(user)
        await session.commit()
        await session.refresh(user)
        return user


def _record(
    *,
    user_id: str = "system",
    owner_user_id: str | None = None,
    execution_user_id: str | None = None,
    grant_id: str | None = None,
    status: TaskStatus = TaskStatus.QUEUED,
    investigation_id: str | None = None,
) -> TaskRecord:
    kwargs = {"investigation_id": investigation_id} if investigation_id else {"value": 1}
    return TaskRecord(
        track="vr",
        fn_path=_FN_PATH,
        fn_module="vr",
        status=status,
        user_id=user_id,
        owner_user_id=owner_user_id,
        execution_user_id=execution_user_id,
        icuhub_grant_id=grant_id,
        group_id="operator",
        team_id="team-a",
        kwargs_json=json.dumps(kwargs),
        input_hash=uuid4().hex,
    )


async def test_initial_human_api_key_and_system_identity(
    test_db: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    del test_db
    human = await _user()
    queue, _enqueue = _queue(monkeypatch)
    fn = _task_fn()

    human_handle = await queue.submit(
        track="vr",
        fn=fn,
        kwargs={"value": 1},
        user_id=human.id,
        group_id=human.role,
        team_id="team-a",
    )
    api_key_id = str(uuid4())
    api_handle = await queue.submit(
        track="vr",
        fn=fn,
        kwargs={"value": 1},
        user_id=api_key_id,
        group_id="operator",
        team_id="team-a",
    )
    system_handle = await queue.submit(
        track="vr",
        fn=fn,
        kwargs={"value": 1},
        team_id="team-a",
    )

    async with async_session_scope() as session:
        rows = {
            row.id: row
            for row in (await session.exec(
                select(TaskRecord).where(
                    TaskRecord.id.in_([  # type: ignore[union-attr]
                        human_handle.task_id,
                        api_handle.task_id,
                        system_handle.task_id,
                    ])
                )
            )).all()
        }
    personal = rows[human_handle.task_id]
    assert personal.owner_user_id == human.id
    assert personal.execution_user_id == human.id
    assert personal.user_id == human.id
    assert personal.icuhub_grant_id is None
    for task_id, legacy_id in ((api_handle.task_id, api_key_id), (system_handle.task_id, "system")):
        row = rows[task_id]
        assert row.user_id == legacy_id
        assert row.owner_user_id is None
        assert row.execution_user_id is None
        assert row.icuhub_grant_id is None


async def test_same_kwargs_dedup_is_partitioned_by_user(
    test_db: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    del test_db
    first_user = await _user()
    second_user = await _user()
    queue, enqueue = _queue(monkeypatch)
    fn = _task_fn()

    async def submit(user: UserRecord):
        return await queue.submit(
            track="vr",
            fn=fn,
            kwargs={
                "same": "kwargs",
                "investigation_id": "shared-investigation",
                "branch_id": "shared-branch",
            },
            user_id=user.id,
            group_id="operator",
            team_id="team-a",
        )

    first = await submit(first_user)
    second = await submit(second_user)
    first_again = await submit(first_user)

    assert first.task_id != second.task_id
    assert first_again.task_id == first.task_id
    assert enqueue.await_count == 2
    async with async_session_scope() as session:
        first_row = await session.get(TaskRecord, first.task_id)
        second_row = await session.get(TaskRecord, second.task_id)
    assert first_row is not None
    assert second_row is not None
    assert first_row.input_hash != second_row.input_hash


def test_dedup_hash_includes_team_and_grant() -> None:
    base = {
        "user_id": "user",
        "owner_user_id": "owner",
        "execution_user_id": "user",
        "team_id": "team-a",
        "icuhub_grant_id": "grant-a",
    }
    original = _compute_task_input_hash(_FN_PATH, {"same": 1}, base)
    for key, changed in (
        ("team_id", "team-b"),
        ("icuhub_grant_id", "grant-b"),
        ("owner_user_id", "other-owner"),
        ("execution_user_id", "other-execution"),
    ):
        identity = dict(base)
        identity[key] = changed
        assert _compute_task_input_hash(_FN_PATH, {"same": 1}, identity) != original


async def test_continuation_inherits_exact_parent_grant(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = IcuHubExecutionPrincipal(
        user_id="resumer",
        team_id="team-a",
        grant_id="grant-original",
        icuhub_subject="subject",
    )
    resolver = AsyncMock(return_value=principal)
    monkeypatch.setattr(
        "aila.platform.services.icuhub.resolve_icuhub_principal",
        resolver,
    )
    tokens = (
        (_current_task_user_id, _current_task_user_id.set("resumer")),
        (_current_task_owner_user_id, _current_task_owner_user_id.set("owner")),
        (_current_task_execution_user_id, _current_task_execution_user_id.set("resumer")),
        (_current_task_icuhub_grant_id, _current_task_icuhub_grant_id.set("grant-original")),
    )
    try:
        identity = await _resolve_submission_identity(
            user_id=None,
            team_id="team-a",
            owner_user_id=None,
            execution_user_id=None,
            icuhub_grant_id=None,
        )
    finally:
        for variable, token in reversed(tokens):
            variable.reset(token)

    assert identity == ("resumer", "owner", "resumer", "grant-original")
    resolver.assert_awaited_once_with(
        "resumer",
        team_id="team-a",
        grant_id="grant-original",
    )


async def test_direct_task_and_nested_continuation_keep_selected_scope_and_grant(
    test_db: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    del test_db
    queue, enqueue = _queue(monkeypatch)
    principal = IcuHubExecutionPrincipal(
        user_id="god-user",
        team_id="selected-team",
        grant_id="grant-selected",
        icuhub_subject="subject-god",
    )
    resolver = AsyncMock(return_value=principal)
    monkeypatch.setattr(
        "aila.platform.services.icuhub.resolve_icuhub_principal",
        resolver,
    )
    monkeypatch.setattr(
        "aila.api.auth.resolve_current_user_auth",
        AsyncMock(return_value=types.SimpleNamespace(
            team_id="selected-team", is_platform_admin=True
        )),
        raising=False,
    )
    child_fn = _task_fn()
    observed: dict[str, object] = {}

    async def parent(ctx: TaskContext) -> dict[str, object]:
        observed["context"] = ctx
        observed["principal"] = ICUHUB_EXECUTION_PRINCIPAL.get()
        child = await queue.submit(
            track="vr",
            fn=child_fn,
            kwargs={"value": uuid4().hex},
        )
        observed["child_id"] = child.task_id
        return {}

    parent.__module__ = "aila.modules.vr.identity_test"
    parent.__qualname__ = f"parent_{uuid4().hex}"
    wrapped = platform_task(track="vr", module_id="vr")(parent)
    identity = _DirectDispatchIdentity(
        user_id="god-user",
        team_id="selected-team",
        auth_type="user",
        icuhub_grant_id="grant-selected",
    )

    with _direct_dispatch_scope(identity):
        await wrapped({"job_id": str(uuid4()), "job_try": 1})

    parent_context = observed["context"]
    assert isinstance(parent_context, TaskContext)
    assert parent_context.team_id == "selected-team"
    assert parent_context.execution_user_id == "god-user"
    assert parent_context.icuhub_grant_id == "grant-selected"
    assert observed["principal"] == principal
    assert ICUHUB_EXECUTION_PRINCIPAL.get() is None

    async with async_session_scope() as session:
        child_row = await session.get(TaskRecord, observed["child_id"])
    assert child_row is not None
    assert child_row.team_id == "selected-team"
    assert child_row.owner_user_id == "god-user"
    assert child_row.execution_user_id == "god-user"
    assert child_row.icuhub_grant_id == "grant-selected"
    assert enqueue.await_count == 1
    assert [call.args for call in resolver.await_args_list] == [
        ("god-user",),
        ("god-user",),
    ]
    assert all(
        call.kwargs == {
            "team_id": "selected-team",
            "grant_id": "grant-selected",
        }
        for call in resolver.await_args_list
    )


async def test_explicit_system_recovery_never_inherits_personal_identity() -> None:
    tokens = (
        (_current_task_user_id, _current_task_user_id.set("owner")),
        (_current_task_owner_user_id, _current_task_owner_user_id.set("owner")),
        (_current_task_execution_user_id, _current_task_execution_user_id.set("owner")),
        (_current_task_icuhub_grant_id, _current_task_icuhub_grant_id.set("grant")),
    )
    try:
        identity = await _resolve_submission_identity(
            user_id="system",
            team_id="team-a",
            owner_user_id=None,
            execution_user_id=None,
            icuhub_grant_id=None,
        )
    finally:
        for variable, token in reversed(tokens):
            variable.reset(token)
    assert identity == ("system", None, None, None)


async def test_recovery_uses_latest_matching_execution_identity(test_db: None) -> None:
    del test_db
    investigation_id = str(uuid4())
    older = _record(
        user_id="owner",
        owner_user_id="owner",
        execution_user_id="owner",
        grant_id="grant-old",
        investigation_id=investigation_id,
        status=TaskStatus.CANCELLED,
    )
    older.created_at = datetime.now(UTC) - timedelta(minutes=2)
    latest = _record(
        user_id="resumer",
        owner_user_id="owner",
        execution_user_id="resumer",
        grant_id="grant-current",
        investigation_id=investigation_id,
        status=TaskStatus.CANCELLED,
    )
    latest.created_at = datetime.now(UTC)
    unrelated = _record(
        user_id="other",
        owner_user_id="other",
        execution_user_id="other",
        grant_id="grant-other",
        investigation_id=str(uuid4()),
        status=TaskStatus.CANCELLED,
    )
    async with async_session_scope() as session:
        session.add(older)
        session.add(latest)
        session.add(unrelated)
        await session.commit()

    identity = await _load_recovery_identity(
        _FN_PATH,
        {"investigation_id": investigation_id},
    )
    assert identity == ("owner", "resumer", "grant-current", "team-a")


async def test_failed_requeue_preserves_execution_identity(
    test_db: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    del test_db
    monkeypatch.setenv("AILA_PLATFORM_REDIS_URL", "redis://identity-test")
    task = _record(
        user_id="resumer",
        owner_user_id="owner",
        execution_user_id="resumer",
        grant_id="grant-current",
        status=TaskStatus.FAILED,
    )
    async with async_session_scope() as session:
        session.add(task)
        await session.commit()
        task_id = task.id

    enqueue = AsyncMock(return_value=True)
    with patch("aila.platform.tasks.queue._enqueue_arq_job", new=enqueue):
        count = await TaskQueue(config_registry=None, module_id="vr").requeue_failed()
    assert count == 1
    async with async_session_scope() as session:
        reloaded = await session.get(TaskRecord, task_id)
    assert reloaded is not None
    assert reloaded.status == TaskStatus.QUEUED
    assert reloaded.owner_user_id == "owner"
    assert reloaded.execution_user_id == "resumer"
    assert reloaded.icuhub_grant_id == "grant-current"


async def test_explicit_resume_switches_execution_but_not_owner(
    test_db: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    del test_db
    owner = await _user()
    resumer = await _user()
    async with async_session_scope() as session:
        await set_transaction_local_identity(
            session,
            user_id=resumer.id,
            team_id="team-a",
        )
        session.add(IcuHubAccountLinkRecord(
            user_id=resumer.id,
            team_id="team-a",
            grant_id="grant-resumer",
            icuhub_subject="resumer-subject",
        ))
        task = _record(
            user_id=owner.id,
            owner_user_id=owner.id,
            execution_user_id=owner.id,
            grant_id="grant-old",
            status=TaskStatus.PAUSED,
        )
        session.add(task)
        await session.commit()
        task_id = task.id
        old_hash = task.input_hash

    monkeypatch.setenv("AILA_PLATFORM_REDIS_URL", "redis://identity-test")
    enqueue = AsyncMock(return_value=True)
    with patch("aila.platform.tasks.storage._enqueue_arq_job", new=enqueue):
        async with async_session_scope() as session:
            resumed = await TaskRepository.set_queued_from_paused(
                session,
                task_id,
                AuthContext(
                    user_id=resumer.id,
                    role="operator",
                    auth_type="user",
                    team_id="team-a",
                ),
                icuhub_grant_id="grant-resumer",
            )
    assert resumed is True
    enqueue.assert_awaited_once()
    async with async_session_scope() as session:
        reloaded = await session.get(TaskRecord, task_id)
    assert reloaded is not None
    assert reloaded.owner_user_id == owner.id
    assert reloaded.execution_user_id == resumer.id
    assert reloaded.user_id == resumer.id
    assert reloaded.icuhub_grant_id == "grant-resumer"
    assert reloaded.input_hash != old_hash
    assert reloaded.status == TaskStatus.QUEUED


async def test_personal_resume_requires_resumer_grant(test_db: None) -> None:
    del test_db
    task = _record(
        user_id="owner",
        owner_user_id="owner",
        execution_user_id="owner",
        grant_id="grant-old",
        status=TaskStatus.PAUSED,
    )
    async with async_session_scope() as session:
        session.add(task)
        await session.commit()
        task_id = task.id

    with pytest.raises(IcuHubGrantRequiredError):
        async with async_session_scope() as session:
            await TaskRepository.set_queued_from_paused(
                session,
                task_id,
                AuthContext(
                    user_id="owner",
                    role="operator",
                    auth_type="user",
                    team_id="team-a",
                ),
            )


async def test_system_resume_does_not_acquire_personal_identity(
    test_db: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    del test_db
    task = _record(status=TaskStatus.PAUSED)
    async with async_session_scope() as session:
        session.add(task)
        await session.commit()
        task_id = task.id

    monkeypatch.setenv("AILA_PLATFORM_REDIS_URL", "redis://identity-test")
    with patch(
        "aila.platform.tasks.storage._enqueue_arq_job",
        new=AsyncMock(return_value=True),
    ):
        async with async_session_scope() as session:
            resumed = await TaskRepository.set_queued_from_paused(
                session,
                task_id,
                AuthContext(
                    user_id="human-operator",
                    role="operator",
                    auth_type="user",
                    team_id="team-a",
                ),
            )
    assert resumed is True
    async with async_session_scope() as session:
        reloaded = await session.get(TaskRecord, task_id)
    assert reloaded is not None
    assert reloaded.user_id == "system"
    assert reloaded.owner_user_id is None
    assert reloaded.execution_user_id is None
    assert reloaded.icuhub_grant_id is None


def test_task_context_exposes_nullable_historical_identity() -> None:
    context = TaskContext(
        task_id="historical",
        job_try=1,
        user_id="legacy-user",
        team_id="team-a",
    )
    assert context.owner_user_id is None
    assert context.execution_user_id is None
    assert context.icuhub_grant_id is None


async def test_root_submission_uses_current_grant_only_for_interactive_user(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    resolver = AsyncMock(return_value=IcuHubExecutionPrincipal(
        user_id="owner",
        team_id="team-a",
        grant_id="grant-current",
        icuhub_subject="subject",
    ))
    monkeypatch.setattr("aila.platform.services.icuhub.resolve_icuhub_principal", resolver)

    assert await resolve_root_icuhub_grant(
        auth_type="user", user_id="owner", team_id="team-a",
    ) == "grant-current"
    resolver.assert_awaited_once_with("owner", team_id="team-a", grant_id=None)

    resolver.reset_mock()
    assert await resolve_root_icuhub_grant(
        auth_type="api_key", user_id="api-key", team_id="team-a",
    ) is None
    resolver.assert_not_awaited()
    with pytest.raises(IcuHubGrantRequiredError):
        await resolve_root_icuhub_grant(
            auth_type="api_key",
            user_id="api-key",
            team_id="team-a",
            required=True,
        )


async def test_root_submission_fails_closed_for_required_or_explicit_inactive_grant(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "aila.platform.services.icuhub.resolve_icuhub_principal",
        AsyncMock(side_effect=IcuHubGrantInactiveError("inactive")),
    )
    assert await resolve_root_icuhub_grant(
        auth_type="user", user_id="owner", team_id="team-a",
    ) is None
    with pytest.raises(IcuHubGrantInactiveError):
        await resolve_root_icuhub_grant(
            auth_type="user", user_id="owner", team_id="team-a", required=True,
        )
    with pytest.raises(IcuHubGrantInactiveError):
        await resolve_root_icuhub_grant(
            auth_type="user",
            user_id="owner",
            team_id="team-a",
            grant_id="grant-selected",
        )


async def test_root_submission_requires_explicit_grant_for_icuhub_source(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "aila.platform.services.icuhub.resolve_icuhub_principal",
        AsyncMock(side_effect=IcuHubGrantRequiredError("unlinked")),
    )
    assert await resolve_root_icuhub_grant(
        auth_type="user", user_id="owner", team_id="team-a",
    ) is None
    with pytest.raises(IcuHubGrantRequiredError):
        await resolve_root_icuhub_grant(
            auth_type="user", user_id="owner", team_id="team-a", required=True,
        )
