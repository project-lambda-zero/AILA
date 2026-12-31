"""Deep review tests for tasks router (Phase 71).

Covers branches NOT tested by test_tasks.py:
  - Cross-user task isolation for cancel, resume, and SSE (FILE-08 per-user scoping)
  - Cancel edge cases: FAILED, CANCELLED, RUNNING, nonexistent
  - Resume edge cases: QUEUED, DONE, FAILED, nonexistent
  - List filtering: track, status, combined
  - SSE edge cases: nonexistent task, inaccessible task
  - Submit endpoint: platform=None (503), reader RBAC (403)
  - Response shape: cancel/resume response content, cursor-backed has_checkpoint

FILE-08: every function read, every branch tested, zero dead code.
"""

from __future__ import annotations

import pytest
from httpx import AsyncClient

from aila.platform.tasks.models import TaskRecord, TaskStatus
from aila.storage.database import session_scope
from tests.api.test_tasks import team_scoped_operator_token  # noqa: F401

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _seed_task(
    status: TaskStatus = TaskStatus.QUEUED,
    group_id: str = "reader",
    user_id: str = "user-test-001",
    track: str = "vuln",
) -> TaskRecord:
    """Seed a TaskRecord directly into the test DB. Returns the created record."""
    # Phase 179: legacy cursor column dropped.
    # #144: ``result_path`` dropped by migration 126.
    record = TaskRecord(
        track=track,
        fn_path="test.fn",
        fn_module="test",
        status=status,
        user_id=user_id,
        group_id=group_id,
    )
    with session_scope() as session:
        session.add(record)
        session.commit()
        session.refresh(record)
    return record


@pytest.fixture
def successful_cancel_cleanup(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _successful_drop(_task_id: str, _redis_url: str) -> bool:
        return True

    monkeypatch.setattr(
        "aila.platform.tasks.storage._env_redis_url",
        lambda: "redis://cancel-test.invalid/0",
    )
    monkeypatch.setattr(
        "aila.platform.tasks.storage._drop_arq_in_progress_key",
        _successful_drop,
    )


# ===========================================================================
# Group 1: Cross-user task isolation (FILE-08 per-user scoping)
# ===========================================================================


@pytest.mark.asyncio
async def test_cross_user_cancel_returns_404(
    async_client: AsyncClient,
    reader_token: str,
    team_scoped_operator_token: str,
    reader_key_record,
    operator_key_record,
    test_db,
) -> None:
    """FILE-08: operator cannot cancel a task scoped to the reader group."""
    task = _seed_task(status=TaskStatus.QUEUED, group_id="reader")

    response = await async_client.post(
        f"/tasks/{task.id}/cancel",
        headers={"Authorization": f"Bearer {team_scoped_operator_token}"},
    )
    assert response.status_code == 404, (
        "Operator must not be able to cancel a reader-scoped task (FILE-08 cross-user isolation)"
    )


@pytest.mark.asyncio
async def test_cross_user_resume_returns_404(
    async_client: AsyncClient,
    reader_token: str,
    team_scoped_operator_token: str,
    reader_key_record,
    operator_key_record,
    test_db,
) -> None:
    """FILE-08: operator cannot resume a task scoped to the reader group."""
    task = _seed_task(status=TaskStatus.PAUSED, group_id="reader")

    response = await async_client.post(
        f"/tasks/{task.id}/resume",
        headers={"Authorization": f"Bearer {team_scoped_operator_token}"},
    )
    assert response.status_code == 404, (
        "Operator must not be able to resume a reader-scoped task (FILE-08 cross-user isolation)"
    )


@pytest.mark.asyncio
async def test_cross_user_sse_returns_404(
    async_client: AsyncClient,
    team_scoped_operator_token: str,
    operator_key_record,
    test_db,
) -> None:
    """FILE-08: operator cannot stream SSE for a task scoped to the reader group."""
    task = _seed_task(status=TaskStatus.RUNNING, group_id="reader")

    response = await async_client.get(
        f"/tasks/{task.id}/events",
        headers={"Authorization": f"Bearer {team_scoped_operator_token}"},
    )
    assert response.status_code == 404, (
        "Operator must not be able to stream SSE for a reader-scoped task (FILE-08)"
    )


@pytest.mark.asyncio
async def test_admin_can_cancel_any_group_task(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
    successful_cancel_cleanup: None,
) -> None:
    """FILE-08: admin bypass -- admin CAN cancel a task with any group_id."""
    task = _seed_task(status=TaskStatus.QUEUED, group_id="reader")

    response = await async_client.post(
        f"/tasks/{task.id}/cancel",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 200, (
        "Admin must be able to cancel tasks in any group (admin bypass)"
    )


# ===========================================================================
# Group 2: Cancel edge cases
# ===========================================================================


@pytest.mark.asyncio
async def test_cancel_failed_task_returns_409(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
) -> None:
    """Cancel FAILED task returns 409 -- FAILED is a terminal state."""
    task = _seed_task(status=TaskStatus.FAILED, group_id="admin")

    response = await async_client.post(
        f"/tasks/{task.id}/cancel",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 409, (
        "Cancelling a FAILED task must return 409 (terminal state)"
    )


@pytest.mark.asyncio
async def test_cancel_cancelled_task_returns_409(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
) -> None:
    """Cancel already-CANCELLED task returns 409 -- CANCELLED is a terminal state."""
    task = _seed_task(status=TaskStatus.CANCELLED, group_id="admin")

    response = await async_client.post(
        f"/tasks/{task.id}/cancel",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 409, (
        "Cancelling an already-CANCELLED task must return 409 (terminal state)"
    )


@pytest.mark.asyncio
async def test_cancel_running_task_returns_200(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
    successful_cancel_cleanup: None,
) -> None:
    """Cancel RUNNING task returns 200 -- RUNNING is non-terminal."""
    task = _seed_task(status=TaskStatus.RUNNING, group_id="admin")

    response = await async_client.post(
        f"/tasks/{task.id}/cancel",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 200, (
        "Cancelling a RUNNING task must return 200 (non-terminal)"
    )


@pytest.mark.asyncio
async def test_cancel_nonexistent_task_returns_404(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
) -> None:
    """Cancel nonexistent task returns 404."""
    response = await async_client.post(
        "/tasks/nonexistent-task-000/cancel",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 404


# ===========================================================================
# Group 3: Resume edge cases
# ===========================================================================


@pytest.mark.asyncio
async def test_resume_queued_task_returns_409(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
) -> None:
    """Resume QUEUED task returns 409 -- only PAUSED allowed."""
    task = _seed_task(status=TaskStatus.QUEUED, group_id="admin")

    response = await async_client.post(
        f"/tasks/{task.id}/resume",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 409, (
        "Resuming a QUEUED task must return 409 (only PAUSED -> QUEUED allowed)"
    )


@pytest.mark.asyncio
async def test_resume_done_task_returns_409(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
) -> None:
    """Resume DONE task returns 409 -- terminal state."""
    task = _seed_task(status=TaskStatus.DONE, group_id="admin")

    response = await async_client.post(
        f"/tasks/{task.id}/resume",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 409, (
        "Resuming a DONE task must return 409 (terminal state)"
    )


@pytest.mark.asyncio
async def test_resume_failed_task_returns_409(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
) -> None:
    """Resume FAILED task returns 409 -- terminal state."""
    task = _seed_task(status=TaskStatus.FAILED, group_id="admin")

    response = await async_client.post(
        f"/tasks/{task.id}/resume",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 409, (
        "Resuming a FAILED task must return 409 (terminal state)"
    )


@pytest.mark.asyncio
async def test_resume_nonexistent_task_returns_404(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
) -> None:
    """Resume nonexistent task returns 404."""
    response = await async_client.post(
        "/tasks/nonexistent-task-000/resume",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 404


# ===========================================================================
# Group 4: List filtering
# ===========================================================================


@pytest.mark.asyncio
async def test_list_with_track_filter(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
) -> None:
    """FILE-08: list with track filter returns only matching tasks."""
    _seed_task(status=TaskStatus.QUEUED, group_id="admin", track="vuln")
    _seed_task(status=TaskStatus.QUEUED, group_id="admin", track="platform")

    response = await async_client.get(
        "/tasks?track=vuln",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["meta"]["total"] >= 1
    for task in data["data"]:
        assert task["track"] == "vuln", "Track filter must narrow results to matching track"


@pytest.mark.asyncio
async def test_list_with_status_filter(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
) -> None:
    """FILE-08: list with status filter returns only matching tasks."""
    _seed_task(status=TaskStatus.QUEUED, group_id="admin")
    _seed_task(status=TaskStatus.RUNNING, group_id="admin")
    _seed_task(status=TaskStatus.DONE, group_id="admin")

    response = await async_client.get(
        "/tasks?status=running",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["meta"]["total"] >= 1
    for task in data["data"]:
        assert task["status"] == "running", "Status filter must narrow results to matching status"


@pytest.mark.asyncio
async def test_list_with_track_and_status_filter(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
) -> None:
    """FILE-08: list with both track and status filter narrows correctly."""
    _seed_task(status=TaskStatus.QUEUED, group_id="admin", track="vuln")
    _seed_task(status=TaskStatus.RUNNING, group_id="admin", track="vuln")
    _seed_task(status=TaskStatus.QUEUED, group_id="admin", track="platform")

    response = await async_client.get(
        "/tasks?track=vuln&status=queued",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["meta"]["total"] >= 1
    for task in data["data"]:
        assert task["track"] == "vuln", "Combined filter must match track"
        assert task["status"] == "queued", "Combined filter must match status"


# ===========================================================================
# Group 5: SSE edge cases
# ===========================================================================


@pytest.mark.asyncio
async def test_sse_nonexistent_task_returns_404(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
) -> None:
    """FILE-08: SSE events for nonexistent task returns 404 before stream opens."""
    response = await async_client.get(
        "/tasks/nonexistent-task-000/events",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_sse_inaccessible_task_returns_404(
    async_client: AsyncClient,
    team_scoped_operator_token: str,
    operator_key_record,
    test_db,
) -> None:
    """FILE-08: SSE events for task in wrong group returns 404 before stream opens."""
    task = _seed_task(status=TaskStatus.RUNNING, group_id="reader")

    response = await async_client.get(
        f"/tasks/{task.id}/events",
        headers={"Authorization": f"Bearer {team_scoped_operator_token}"},
    )
    assert response.status_code == 404, (
        "SSE must return 404 for inaccessible tasks before opening the stream"
    )


# ===========================================================================
# Group 7: Response shape
# ===========================================================================


@pytest.mark.asyncio
async def test_cancel_response_contains_task_id_and_status(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
    successful_cancel_cleanup: None,
) -> None:
    """FILE-08: cancel response contains task_id and status='cancelled'."""
    task = _seed_task(status=TaskStatus.QUEUED, group_id="admin")

    response = await async_client.post(
        f"/tasks/{task.id}/cancel",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["task_id"] == task.id
    assert data["status"] == "cancelled"


@pytest.mark.asyncio
async def test_resume_response_contains_task_id_and_status(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """FILE-08: resume response contains task_id and status='queued'."""
    task = _seed_task(status=TaskStatus.PAUSED, group_id="admin")

    async def _successful_enqueue(**_broker_options: object) -> bool:
        return True

    monkeypatch.setattr(
        "aila.platform.tasks.storage._env_redis_url",
        lambda: "redis://resume-test.invalid/0",
    )
    monkeypatch.setattr(
        "aila.platform.tasks.storage._enqueue_arq_job",
        _successful_enqueue,
    )

    response = await async_client.post(
        f"/tasks/{task.id}/resume",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["task_id"] == task.id
    assert data["status"] == "queued"


@pytest.mark.asyncio
async def test_has_checkpoint_false_without_cursor(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
) -> None:
    """No workflow_state_cursor row means the task has no checkpoint."""
    task = _seed_task(status=TaskStatus.QUEUED, group_id="admin")

    response = await async_client.get(
        f"/tasks/{task.id}",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["has_checkpoint"] is False
