"""Integration tests for /tasks API routes (Phase 54, Plan 06).

Requirements covered:
  MOD-09 (resume PAUSED→QUEUED), MOD-12 (has_checkpoint field), MOD-13 (group_id scoping)
  TASK-08, TASK-09 (SSE endpoint returns text/event-stream)

Pattern: use async_client from conftest.py (ASGITransport, no TestClient),
         seed TaskRecord directly via session_scope, then call API routes.
"""

from __future__ import annotations

import logging

import pytest
import pytest_asyncio
from httpx import AsyncClient
from redis.exceptions import TimeoutError as RedisTimeoutError

from aila.api.auth import issue_jwt_token
from aila.platform.tasks.models import TaskRecord, TaskStatus
from aila.storage.database import session_scope
from aila.storage.db_models import TeamRecord, WorkflowRunRecord, WorkflowStateCursor

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _seed_task(
    status: TaskStatus = TaskStatus.QUEUED,
    group_id: str = "reader",
    user_id: str = "user-test-001",
    track: str = "vuln",
    team_id: str | None = None,
) -> TaskRecord:
    """Seed a TaskRecord directly into the test DB. Returns the created record."""
    # Phase 179: legacy cursor column dropped from TaskRecord.
    # #144: result_path dropped by migration 126.
    record = TaskRecord(
        track=track,
        fn_path="aila.modules.vulnerability.tasks.scan",
        fn_module="vulnerability",
        status=status,
        user_id=user_id,
        group_id=group_id,
        team_id=team_id,
    )
    with session_scope() as session:
        session.add(record)
        session.commit()
        session.refresh(record)
    return record


def _seed_workflow_cursor(task_id: str) -> None:
    with session_scope() as session:
        session.add(
            WorkflowRunRecord(
                id=task_id,
                query_text="task checkpoint test",
                action_id="test.task",
                module_id="test",
            )
        )
        session.add(
            WorkflowStateCursor(
                run_id=task_id,
                current_state="__paused__",
                state_input={"checkpoint": True},
                definition_id="test.task.v1",
            )
        )
        session.commit()


@pytest_asyncio.fixture
async def team_scoped_operator_token(operator_key_record) -> str:
    team = TeamRecord(name="task-detail-operator-team")
    operator_key_record.team_id = team.id
    with session_scope() as session:
        session.add(team)
        session.merge(operator_key_record)
        session.commit()
    token, _ = issue_jwt_token(operator_key_record)
    return token


# ---------------------------------------------------------------------------
# 1. test_get_tasks_empty_returns_list
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_get_tasks_empty_returns_list(
    async_client: AsyncClient, admin_token: str, test_db
) -> None:
    """GET /tasks returns a canonical envelope with real zero pagination metadata."""
    response = await async_client.get(
        "/tasks",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"data", "error", "meta"}
    assert body["data"] == []
    assert body["error"] is None
    assert body["meta"] == {"total": 0, "offset": 0, "limit": 200}


# ---------------------------------------------------------------------------
# 2. test_get_tasks_scoped_by_role (MOD-13 / D-22)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_get_tasks_scoped_by_role(
    async_client: AsyncClient,
    admin_token: str,
    team_scoped_reader_token: str,
    reader_key_record,
    team_scoped_operator_token: str,
    test_db,
) -> None:
    """Reader sees tasks with group_id=reader; operator does NOT see them (MOD-13 / D-22).

    Admin sees ALL tasks regardless of group_id.
    """
    # Seed a task belonging to the reader group
    task = _seed_task(
        status=TaskStatus.QUEUED,
        group_id="reader",
        team_id=reader_key_record.team_id,
    )

    # Admin sees it
    admin_resp = await async_client.get(
        "/tasks",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert admin_resp.status_code == 200
    admin_data = admin_resp.json()
    assert admin_data["meta"]["total"] >= 1, "Admin must see all tasks"
    task_ids = [t["task_id"] for t in admin_data["data"]]
    assert task.id in task_ids, "Admin must see the reader task"

    # Reader sees it (group_id matches reader.role="reader")
    reader_resp = await async_client.get(
        "/tasks",
        headers={"Authorization": f"Bearer {team_scoped_reader_token}"},
    )
    assert reader_resp.status_code == 200
    reader_data = reader_resp.json()
    assert reader_data["meta"]["total"] >= 1, "Reader must see tasks in their group"
    reader_task_ids = [t["task_id"] for t in reader_data["data"]]
    assert task.id in reader_task_ids, "Reader must see the reader-scoped task"

    # Operator does NOT see reader's task (operator.role="operator" != "reader")
    operator_resp = await async_client.get(
        "/tasks",
        headers={"Authorization": f"Bearer {team_scoped_operator_token}"},
    )
    assert operator_resp.status_code == 200
    operator_data = operator_resp.json()
    operator_task_ids = [t["task_id"] for t in operator_data["data"]]
    assert task.id not in operator_task_ids, (
        "Operator must NOT see tasks scoped to reader group (MOD-13)"
    )


@pytest.mark.asyncio
async def test_task_list_total_is_unpaginated_and_enveloped(
    async_client: AsyncClient, admin_token: str, test_db
) -> None:
    for _ in range(3):
        _seed_task(status=TaskStatus.DONE, group_id="admin")

    response = await async_client.get(
        "/tasks?limit=2&offset=1",
        headers={"Authorization": f"Bearer {admin_token}"},
    )

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"data", "error", "meta"}
    assert len(body["data"]) == 2
    assert body["meta"] == {"total": 3, "offset": 1, "limit": 2}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "params",
    [
        {"limit": -1},
        {"limit": 0},
        {"limit": 1001},
        {"offset": -1},
    ],
)
async def test_task_list_rejects_invalid_pagination(
    async_client: AsyncClient, admin_token: str, test_db, params: dict[str, int]
) -> None:
    response = await async_client.get(
        "/tasks",
        params=params,
        headers={"Authorization": f"Bearer {admin_token}"},
    )

    assert response.status_code == 422
    assert response.json()["code"] == "VALIDATION_ERROR"


@pytest.mark.asyncio
async def test_dead_letter_queue_count_matches_unpaginated_task_total(
    async_client: AsyncClient, admin_token: str, test_db
) -> None:
    for _ in range(2):
        _seed_task(status=TaskStatus.DEAD_LETTER, group_id="admin")
    _seed_task(status=TaskStatus.QUEUED, group_id="admin")

    headers = {"Authorization": f"Bearer {admin_token}"}
    depth_response = await async_client.get("/tasks/queue-depth", headers=headers)
    list_response = await async_client.get(
        "/tasks?status=dead_letter&limit=1", headers=headers
    )

    assert depth_response.status_code == 200
    assert depth_response.json()["data"]["dead_letter"] == 2
    assert list_response.status_code == 200
    assert len(list_response.json()["data"]) == 1
    assert list_response.json()["meta"]["total"] == 2


# ---------------------------------------------------------------------------
# 3. test_get_task_by_id_not_found_returns_404
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_get_task_by_id_not_found_returns_404(
    async_client: AsyncClient, admin_token: str, test_db
) -> None:
    """GET /tasks/{nonexistent_id} returns 404."""
    response = await async_client.get(
        "/tasks/nonexistent-task-id-000",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 404


# ---------------------------------------------------------------------------
# 4. test_get_task_by_id_wrong_group_returns_404
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_get_task_by_id_wrong_group_returns_404(
    async_client: AsyncClient, team_scoped_operator_token: str, test_db
) -> None:
    """Operator cannot see a task whose group_id=reader; returns 404."""
    # Seed a task for reader group
    task = _seed_task(status=TaskStatus.QUEUED, group_id="reader")

    # Operator tries to access it -- should be 404 (not visible to different group)
    response = await async_client.get(
        f"/tasks/{task.id}",
        headers={"Authorization": f"Bearer {team_scoped_operator_token}"},
    )
    assert response.status_code == 404


# ---------------------------------------------------------------------------
# 5. test_task_response_has_checkpoint (MOD-12; #144 dropped result_path)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_task_response_has_checkpoint(
    async_client: AsyncClient, admin_token: str, test_db
) -> None:
    """A workflow_state_cursor row makes the task detail checkpoint flag true."""
    task = _seed_task(status=TaskStatus.PAUSED, group_id="admin")
    _seed_workflow_cursor(task.id)

    response = await async_client.get(
        f"/tasks/{task.id}",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 200
    data = response.json()["data"]

    assert data["has_checkpoint"] is True
    # #144: result_path is gone from the response shape entirely.
    assert "result_path" not in data


@pytest.mark.asyncio
async def test_task_list_checkpoint_flags_use_cursor_presence(
    async_client: AsyncClient, admin_token: str, test_db
) -> None:
    """The batched list lookup distinguishes existing and absent cursors."""
    with_cursor = _seed_task(status=TaskStatus.PAUSED, group_id="admin")
    without_cursor = _seed_task(status=TaskStatus.QUEUED, group_id="admin")
    _seed_workflow_cursor(with_cursor.id)

    response = await async_client.get(
        "/tasks",
        headers={"Authorization": f"Bearer {admin_token}"},
    )

    assert response.status_code == 200
    rows = {row["task_id"]: row for row in response.json()["data"]}
    assert rows[with_cursor.id]["has_checkpoint"] is True
    assert rows[without_cursor.id]["has_checkpoint"] is False


# ---------------------------------------------------------------------------
# 6. test_cancel_queued_task_returns_200
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_cancel_queued_task_returns_200(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """POST /tasks/{id}/cancel on a QUEUED task returns 200 and status=cancelled."""
    task = _seed_task(status=TaskStatus.QUEUED, group_id="admin")
    dropped: list[str] = []

    async def _successful_drop(task_id: str, _redis_url: str) -> bool:
        dropped.append(task_id)
        return True

    monkeypatch.setattr(
        "aila.platform.tasks.storage._env_redis_url",
        lambda: "redis://cancel-test.invalid/0",
    )
    monkeypatch.setattr(
        "aila.platform.tasks.storage._drop_arq_in_progress_key",
        _successful_drop,
    )

    cancel_resp = await async_client.post(
        f"/tasks/{task.id}/cancel",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert cancel_resp.status_code == 200
    assert cancel_resp.json()["data"]["status"] == "cancelled"
    assert cancel_resp.json()["error"] is None
    assert dropped == [task.id]

    # Verify via GET that status is now cancelled
    get_resp = await async_client.get(
        f"/tasks/{task.id}",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert get_resp.status_code == 200
    assert get_resp.json()["data"]["status"] == "cancelled"


@pytest.mark.asyncio
async def test_cancel_committed_when_redis_cleanup_times_out(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Post-commit cleanup failure logs reconciliation and preserves HTTP 200."""
    task = _seed_task(status=TaskStatus.RUNNING, group_id="admin")

    class _TimeoutRedis:
        async def delete(self, _key: str) -> None:
            raise RedisTimeoutError("simulated Redis timeout")

        async def aclose(self) -> None:
            return None

    redis_client = _TimeoutRedis()
    monkeypatch.setattr(
        "aila.platform.tasks.storage._env_redis_url",
        lambda: "redis://cancel-test.invalid/0",
    )
    monkeypatch.setattr(
        "aila.platform.tasks.queue.aioredis.Redis.from_url",
        lambda *_args, **_kwargs: redis_client,
    )
    caplog.set_level(logging.WARNING, logger="aila.platform.tasks.queue")

    cancel_resp = await async_client.post(
        f"/tasks/{task.id}/cancel",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert cancel_resp.status_code == 200
    assert cancel_resp.json()["data"]["status"] == "cancelled"

    get_resp = await async_client.get(
        f"/tasks/{task.id}",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert get_resp.status_code == 200
    assert get_resp.json()["data"]["status"] == "cancelled"
    assert any(
        record.levelno >= logging.WARNING
        and task.id in record.getMessage()
        and "reaper will reconcile" in record.getMessage()
        for record in caplog.records
    )


# ---------------------------------------------------------------------------
# 7. test_cancel_done_task_returns_409
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_cancel_done_task_returns_409(
    async_client: AsyncClient, admin_token: str, test_db
) -> None:
    """POST /tasks/{id}/cancel on a DONE task returns 409 (already terminal)."""
    task = _seed_task(status=TaskStatus.DONE, group_id="admin")

    response = await async_client.post(
        f"/tasks/{task.id}/cancel",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 409, (
        "Cancelling a DONE task must return 409 Conflict"
    )


# ---------------------------------------------------------------------------
# 8. test_resume_paused_task_returns_200 (MOD-09)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_resume_paused_task_returns_200(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A successful broker enqueue permits PAUSED -> QUEUED and HTTP 200."""
    task = _seed_task(status=TaskStatus.PAUSED, group_id="admin")
    enqueued: list[dict[str, object]] = []

    async def _successful_enqueue(**broker_options: object) -> bool:
        enqueued.append(broker_options)
        return True

    monkeypatch.setattr(
        "aila.platform.tasks.storage._env_redis_url",
        lambda: "redis://resume-test.invalid/0",
    )
    monkeypatch.setattr(
        "aila.platform.tasks.storage._enqueue_arq_job",
        _successful_enqueue,
    )

    resume_resp = await async_client.post(
        f"/tasks/{task.id}/resume",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resume_resp.status_code == 200, (
        f"MOD-09: resume of PAUSED task must return 200, got {resume_resp.status_code}"
    )
    assert resume_resp.json()["data"]["status"] == "queued"
    assert len(enqueued) == 1
    assert enqueued[0]["task_id"] == task.id
    assert enqueued[0]["fn_name"] == task.fn_path

    # Verify status is now queued
    get_resp = await async_client.get(
        f"/tasks/{task.id}",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert get_resp.status_code == 200
    assert get_resp.json()["data"]["status"] == "queued", (
        "MOD-09: resumed task must have status=queued"
    )


@pytest.mark.asyncio
async def test_resume_paused_task_enqueue_failure_preserves_paused(
    async_client: AsyncClient,
    admin_token: str,
    test_db,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A rejected broker enqueue returns 409 and rolls back the status flip."""
    task = _seed_task(status=TaskStatus.PAUSED, group_id="admin")

    async def _failed_enqueue(**_broker_options: object) -> bool:
        return False

    monkeypatch.setattr(
        "aila.platform.tasks.storage._env_redis_url",
        lambda: "redis://resume-test.invalid/0",
    )
    monkeypatch.setattr(
        "aila.platform.tasks.storage._enqueue_arq_job",
        _failed_enqueue,
    )

    resume_resp = await async_client.post(
        f"/tasks/{task.id}/resume",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resume_resp.status_code == 409

    get_resp = await async_client.get(
        f"/tasks/{task.id}",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert get_resp.status_code == 200
    assert get_resp.json()["data"]["status"] == "paused"


# ---------------------------------------------------------------------------
# 9. test_resume_running_task_returns_409
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_resume_running_task_returns_409(
    async_client: AsyncClient, admin_token: str, test_db
) -> None:
    """POST /tasks/{id}/resume on a RUNNING task returns 409 (only PAUSED can resume)."""
    task = _seed_task(status=TaskStatus.RUNNING, group_id="admin")

    response = await async_client.post(
        f"/tasks/{task.id}/resume",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 409, (
        "Resuming a RUNNING task must return 409 (only PAUSED → QUEUED allowed)"
    )


# ---------------------------------------------------------------------------
# 10. test_tasks_require_auth
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_tasks_require_auth(async_client: AsyncClient, test_db) -> None:
    """GET /tasks without Bearer token returns 401."""
    response = await async_client.get("/tasks")
    assert response.status_code == 401, (
        "Unauthenticated GET /tasks must return 401"
    )


# ---------------------------------------------------------------------------
# 11. test_sse_events_endpoint_returns_streaming_response (TASK-08/09)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_sse_events_endpoint_returns_streaming_response(
    async_client: AsyncClient, admin_token: str, test_db
) -> None:
    """GET /tasks/{id}/events returns content-type text/event-stream (TASK-08/09).

    When Redis is not configured, the endpoint returns a single informational
    SSE message. The response content-type must be text/event-stream regardless.
    """
    task = _seed_task(status=TaskStatus.RUNNING, group_id="admin")

    response = await async_client.get(
        f"/tasks/{task.id}/events",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 200, (
        f"TASK-08: SSE endpoint must return 200, got {response.status_code}"
    )
    # The content-type must be text/event-stream (SSE)
    content_type = response.headers.get("content-type", "")
    assert "text/event-stream" in content_type, (
        f"TASK-09: content-type must be text/event-stream, got {content_type!r}"
    )


# ---------------------------------------------------------------------------
# Bonus: test_get_task_by_id_returns_full_response
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_get_task_by_id_returns_full_response(
    async_client: AsyncClient, admin_token: str, test_db
) -> None:
    """GET /tasks/{id} returns a full TaskResponse with all required fields."""
    task = _seed_task(status=TaskStatus.QUEUED, group_id="admin")

    response = await async_client.get(
        f"/tasks/{task.id}",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 200
    data = response.json()["data"]

    # Verify all required fields are present
    required_fields = {
        "task_id", "track", "status", "user_id", "group_id",
        "fn_path", "fn_module", "created_at", "has_checkpoint",
        "has_result", "has_artifact",
    }
    for field in required_fields:
        assert field in data, f"TaskResponse must include '{field}' field"

    assert data["task_id"] == task.id
    assert data["status"] == "queued"
    assert data["track"] == "vuln"
    assert data["has_checkpoint"] is False
    assert data["has_result"] is False
    assert data["has_artifact"] is False
