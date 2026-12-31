"""Durable generic session-operation invocation and confirmation tests."""
from __future__ import annotations

import asyncio
import json
import time
from collections.abc import AsyncGenerator
from typing import Any

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

import aila.api.routers.sessions as session_router
from aila.api.app import create_app
from aila.platform.contracts._common import utc_now
from aila.platform.operations.models import (
    HttpOperationBinding,
    OperationDescriptor,
    OperationError,
    OperationProposal,
    OperationResult,
)
from aila.platform.operations.policy import seal_secure_inputs
from aila.storage.database import session_scope
from aila.storage.db_models import SessionMessageRecord, SessionOperationRecord, SessionRecord
from tests.api.session_chat_contract import session_events


class _OperationService:
    def __init__(self) -> None:
        self.descriptor = OperationDescriptor(
            operation_id="http.example_mutation",
            origin="http",
            summary="Example mutation",
            description="Execute the exact example mutation",
            input_schema={"type": "object"},
            risk="write",
            delivery="json",
            required_role="reader",
            fingerprint="schema-v1",
            binding=HttpOperationBinding(method="POST", path="/example"),
            provider_state={"grant_id": "grant-approved"},
        )
        self.calls: list[dict[str, Any]] = []
        self.proposal_enabled = True
        self.seal_proposals = False
        self.confirmed_result = OperationResult(
            status="completed",
            operation_id=self.descriptor.operation_id,
            data={"durable": True},
        )
        self.confirmed_error: Exception | None = None
        self.started = asyncio.Event()
        self.release = asyncio.Event()
        self.wait_for_release = False

    async def invoke(
        self,
        operation_id: str,
        arguments: dict[str, Any],
        **kwargs: Any,
    ) -> OperationResult:
        self.calls.append({
            "operation_id": operation_id,
            "arguments": arguments,
            "kwargs": kwargs,
        })
        confirmed = kwargs["confirmed"]
        if not confirmed:
            if not self.proposal_enabled:
                return OperationResult(
                    status="ready",
                    operation_id=operation_id,
                    data={"count": 2},
                )
            proposal_arguments = (
                seal_secure_inputs(dict(arguments), self.descriptor.input_schema)
                if self.seal_proposals
                else dict(arguments)
            )
            proposal = OperationProposal(
                descriptor=self.descriptor,
                arguments=proposal_arguments,
                fingerprint=self.descriptor.fingerprint,
            )
            return OperationResult(
                status="awaiting_confirmation",
                operation_id=operation_id,
                proposal=proposal,
            )
        self.started.set()
        if self.wait_for_release:
            await self.release.wait()
        if self.confirmed_error is not None:
            raise self.confirmed_error
        return self.confirmed_result.model_copy(update={"operation_id": operation_id})


@pytest_asyncio.fixture
async def operation_app(test_db: None) -> AsyncGenerator[tuple[FastAPI, _OperationService], None]:
    del test_db
    app = create_app()
    app.state.platform = object()
    app.state.start_time = time.monotonic()
    service = _OperationService()
    original_factory = session_router.build_operation_service
    session_router.build_operation_service = lambda _platform, _app: service
    try:
        yield app, service
    finally:
        session_router.build_operation_service = original_factory


def _client(app: FastAPI) -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")


def _seed_session(user_id: str, session_id: str, team_id: str | None = None) -> None:
    with session_scope() as session:
        session.add(SessionRecord(
            id=session_id,
            user_id=user_id,
            team_id=team_id,
            title="Operations",
            created_at=utc_now(),
        ))
        session.commit()


def _headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _create_proposal(
    client: AsyncClient,
    token: str,
    session_id: str = "operation-session",
    *,
    idempotency_key: str | None = None,
    arguments: dict[str, Any] | None = None,
) -> dict[str, Any]:
    headers = _headers(token)
    headers["x-csrf-token"] = "csrf-current"
    if idempotency_key is not None:
        headers["Idempotency-Key"] = idempotency_key
    response = await client.post(
        f"/sessions/{session_id}/operations/http.example_mutation/invoke",
        json={"arguments": arguments or {"body": {"name": "canonical"}}},
        headers=headers,
    )
    assert response.status_code == 200, response.text
    payload = response.json()["data"]
    assert payload["action"]["status"] == "pending"
    return payload


@pytest.mark.asyncio
async def test_safe_read_returns_and_persists_truthful_result_without_action(
    operation_app: tuple[FastAPI, _OperationService],
    reader_key_record: Any,
    team_scoped_reader_token: str,
) -> None:
    app, service = operation_app
    service.proposal_enabled = False
    _seed_session(reader_key_record.id, "operation-session", reader_key_record.team_id)
    async with _client(app) as client:
        response = await client.post(
            "/sessions/operation-session/operations/http.example_mutation/invoke",
            json={"arguments": {}},
            headers=_headers(team_scoped_reader_token),
        )
    assert response.status_code == 200
    payload = response.json()["data"]
    assert payload["action"] is None
    assert payload["result"] == {
        "status": "ready",
        "operation_id": "http.example_mutation",
        "data": {"count": 2},
        "error": None,
        "proposal": None,
        "completeness": None,
    }
    assert payload["message"]["content"].endswith('{"count": 2}')
    with session_scope() as session:
        assert session.query(SessionOperationRecord).count() == 0


@pytest.mark.asyncio
async def test_confirm_executes_exact_proposal_once_and_binds_original_grant(
    operation_app: tuple[FastAPI, _OperationService],
    reader_key_record: Any,
    team_scoped_reader_token: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app, service = operation_app
    resolutions: list[dict[str, Any]] = []

    async def _resolve(user_id: str, **kwargs: Any) -> None:
        resolutions.append({"user_id": user_id, **kwargs})
        return None

    monkeypatch.setattr(session_router, "resolve_icuhub_principal", _resolve)
    _seed_session(reader_key_record.id, "operation-session", reader_key_record.team_id)
    async with _client(app) as client:
        proposal_payload = await _create_proposal(client, team_scoped_reader_token)
        action = proposal_payload["action"]
        assert action["kind"] == "operation"
        assert "icuhub_grant_id" not in action
        assert action["idempotency_key"].startswith("session-operation:")
        assert "provider_state" not in proposal_payload["result"]["proposal"]["descriptor"]
        with session_scope() as session:
            stored = session.get(SessionOperationRecord, action["id"])
            assert stored is not None
            assert stored.icuhub_grant_id == "grant-approved"
            assert "authorization" not in json.dumps(stored.arguments).lower()
            assert team_scoped_reader_token not in json.dumps(stored.__dict__, default=str)

        confirmed = await client.post(
            f"/sessions/operation-session/actions/{action['id']}/confirm",
            json={},
            headers=_headers(team_scoped_reader_token),
        )
        assert confirmed.status_code == 200, confirmed.text
        completed = confirmed.json()["data"]
        assert completed["action"]["status"] == "completed"
        assert completed["result"]["data"] == {"durable": True}
        assert completed["result"]["proposal"] is None
        assert "Operation status: completed" in completed["message"]["content"]

        replay = await client.post(
            f"/sessions/operation-session/actions/{action['id']}/confirm",
            json={},
            headers=_headers(team_scoped_reader_token),
        )
        assert replay.status_code == 200
        assert replay.json()["data"]["action"]["status"] == "completed"
        assert replay.json()["data"]["message"] is None

    confirmed_calls = [call for call in service.calls if call["kwargs"]["confirmed"]]
    assert len(confirmed_calls) == 1
    call = confirmed_calls[0]
    assert call["arguments"] == {"body": {"name": "canonical"}}
    assert call["kwargs"]["expected_fingerprint"] == "schema-v1"
    assert call["kwargs"]["context"].icuhub_grant_id == "grant-approved"
    assert call["kwargs"]["context"].idempotency_key == action["idempotency_key"]
    assert resolutions[0]["grant_id"] is None
    assert resolutions[-1]["grant_id"] == "grant-approved"
    assert service.calls[0]["kwargs"]["context"].auth_headers["x-csrf-token"] == "csrf-current"


@pytest.mark.asyncio
async def test_concurrent_confirm_claims_once_after_claim_transaction_closes(
    operation_app: tuple[FastAPI, _OperationService],
    reader_key_record: Any,
    team_scoped_reader_token: str,
) -> None:
    app, service = operation_app
    service.wait_for_release = True
    _seed_session(reader_key_record.id, "operation-session", reader_key_record.team_id)
    async with _client(app) as client:
        action = (await _create_proposal(client, team_scoped_reader_token))["action"]
        first = asyncio.create_task(client.post(
            f"/sessions/operation-session/actions/{action['id']}/confirm",
            json={},
            headers=_headers(team_scoped_reader_token),
        ))
        await asyncio.wait_for(service.started.wait(), timeout=2)
        second = await client.post(
            f"/sessions/operation-session/actions/{action['id']}/confirm",
            json={},
            headers=_headers(team_scoped_reader_token),
        )
        assert second.status_code == 200
        assert second.json()["data"]["action"]["status"] == "running"
        assert second.json()["data"]["result"]["status"] == "running"
        service.release.set()
        first_response = await first
        assert first_response.status_code == 200
        assert first_response.json()["data"]["action"]["status"] == "completed"
    assert len([call for call in service.calls if call["kwargs"]["confirmed"]]) == 1


@pytest.mark.asyncio
async def test_operation_events_carry_complete_actions_through_confirmation_replay(
    operation_app: tuple[FastAPI, _OperationService],
    reader_key_record: Any,
    team_scoped_reader_token: str,
) -> None:
    app, _service = operation_app
    _seed_session(reader_key_record.id, "operation-session", reader_key_record.team_id)
    required = {
        "id", "action_id", "kind", "operation_id", "label", "summary", "arguments",
        "risk", "delivery", "fingerprint", "idempotency_key", "status", "result",
        "error", "created_at", "updated_at", "confirmed_at", "completed_at",
        "turn_id", "message_id", "sequence", "type",
    }
    async with _client(app) as client:
        action = (await _create_proposal(client, team_scoped_reader_token))["action"]
        initial = await session_events(client, "operation-session", team_scoped_reader_token)
        proposed = next(event for event in initial if event["type"] == "operation.updated")
        assert required <= set(proposed)
        assert proposed["id"] == proposed["action_id"] == action["id"]
        assert proposed["status"] == "pending"
        assert proposed["idempotency_key"] == action["idempotency_key"]
        assert proposed["arguments"] == {"body": {"name": "canonical"}}
        assert proposed["created_at"] and proposed["updated_at"]
        assert await session_events(client, "operation-session", team_scoped_reader_token) == initial

        confirmed = await client.post(
            f"/sessions/operation-session/actions/{action['id']}/confirm",
            json={},
            headers=_headers(team_scoped_reader_token),
        )
        assert confirmed.status_code == 200
        updates = await session_events(
            client,
            "operation-session",
            team_scoped_reader_token,
            after=proposed["sequence"],
        )
        completed = [event for event in updates if event["type"] == "operation.updated"][-1]
        assert required <= set(completed)
        assert completed["id"] == action["id"]
        assert completed["status"] == "completed"
        assert completed["result"]["data"] == {"durable": True}
        assert completed["confirmed_at"] and completed["completed_at"]
        replay = await client.post(
            f"/sessions/operation-session/actions/{action['id']}/confirm",
            json={},
            headers=_headers(team_scoped_reader_token),
        )
        assert replay.status_code == 200
        assert await session_events(
            client,
            "operation-session",
            team_scoped_reader_token,
            after=proposed["sequence"],
        ) == updates


@pytest.mark.asyncio
async def test_unknown_and_ui_handoff_are_durable_and_never_replayed(
    operation_app: tuple[FastAPI, _OperationService],
    reader_key_record: Any,
    team_scoped_reader_token: str,
) -> None:
    app, service = operation_app
    service.confirmed_error = TimeoutError("transport timed out")
    _seed_session(reader_key_record.id, "operation-session", reader_key_record.team_id)
    async with _client(app) as client:
        action = (await _create_proposal(client, team_scoped_reader_token))["action"]
        unknown = await client.post(
            f"/sessions/operation-session/actions/{action['id']}/confirm",
            json={},
            headers=_headers(team_scoped_reader_token),
        )
        assert unknown.status_code == 200
        assert unknown.json()["data"]["action"]["status"] == "unknown"
        assert unknown.json()["data"]["result"]["error"]["kind"] == "outcome_unknown"
        replay = await client.post(
            f"/sessions/operation-session/actions/{action['id']}/confirm",
            json={},
            headers=_headers(team_scoped_reader_token),
        )
        assert replay.json()["data"]["action"]["status"] == "unknown"
        assert replay.json()["data"]["message"] is None
        assert len([call for call in service.calls if call["kwargs"]["confirmed"]]) == 1

    # A separate proposal exercises the trusted UI handoff without claiming
    # backend completion or returning a second proposal.
    service.confirmed_error = None
    service.confirmed_result = OperationResult(
        status="requires_ui",
        operation_id=service.descriptor.operation_id,
        data={"method": "POST", "path": "/example"},
        proposal=OperationProposal(
            descriptor=service.descriptor,
            arguments={},
            fingerprint="schema-v1",
        ),
    )
    _seed_session(reader_key_record.id, "ui-session", reader_key_record.team_id)
    async with _client(app) as client:
        action = (await _create_proposal(client, team_scoped_reader_token, "ui-session"))["action"]
        handoff = await client.post(
            f"/sessions/ui-session/actions/{action['id']}/confirm",
            json={},
            headers=_headers(team_scoped_reader_token),
        )
        assert handoff.status_code == 200
        payload = handoff.json()["data"]
        assert payload["action"]["status"] == "requires_ui"
        assert payload["action"]["completed_at"] is None
        assert payload["result"]["status"] == "requires_ui"
        assert payload["result"]["proposal"] is None
        assert payload["result"]["data"] == {"method": "POST", "path": "/example"}
        assert "no transfer completion" in payload["message"]["content"]


@pytest.mark.asyncio
async def test_reject_cancels_pending_proposal_without_execution(
    operation_app: tuple[FastAPI, _OperationService],
    reader_key_record: Any,
    team_scoped_reader_token: str,
) -> None:
    app, service = operation_app
    _seed_session(reader_key_record.id, "operation-session", reader_key_record.team_id)
    async with _client(app) as client:
        action = (await _create_proposal(client, team_scoped_reader_token))["action"]
        rejected = await client.post(
            f"/sessions/operation-session/actions/{action['id']}/reject",
            json={},
            headers=_headers(team_scoped_reader_token),
        )
        assert rejected.status_code == 200
        assert rejected.json()["data"]["action"]["status"] == "cancelled"
        assert rejected.json()["data"]["result"]["status"] == "cancelled"
        confirm = await client.post(
            f"/sessions/operation-session/actions/{action['id']}/confirm",
            json={},
            headers=_headers(team_scoped_reader_token),
        )
        assert confirm.status_code == 200
        assert confirm.json()["data"]["action"]["status"] == "cancelled"
        assert confirm.json()["data"]["message"] is None
    assert [call for call in service.calls if call["kwargs"]["confirmed"]] == []


@pytest.mark.asyncio
async def test_schema_conflict_is_durable_and_does_not_replay(
    operation_app: tuple[FastAPI, _OperationService],
    reader_key_record: Any,
    team_scoped_reader_token: str,
) -> None:
    app, service = operation_app
    service.confirmed_result = OperationResult(
        status="conflict",
        operation_id=service.descriptor.operation_id,
        error=OperationError(
            kind="fingerprint_mismatch",
            message="Schema changed; request a fresh proposal.",
            retryable=False,
        ),
    )
    _seed_session(reader_key_record.id, "operation-session", reader_key_record.team_id)
    async with _client(app) as client:
        action = (await _create_proposal(client, team_scoped_reader_token))["action"]
        conflict = await client.post(
            f"/sessions/operation-session/actions/{action['id']}/confirm",
            json={},
            headers=_headers(team_scoped_reader_token),
        )
        assert conflict.status_code == 409
        assert conflict.json()["data"]["action"]["status"] == "conflict"
        assert conflict.json()["data"]["result"]["error"]["kind"] == "fingerprint_mismatch"
        replay = await client.post(
            f"/sessions/operation-session/actions/{action['id']}/confirm",
            json={},
            headers=_headers(team_scoped_reader_token),
        )
        assert replay.status_code == 409
        assert replay.json()["data"]["message"] is None
    assert len([call for call in service.calls if call["kwargs"]["confirmed"]]) == 1


@pytest.mark.asyncio
async def test_operator_proposal_retry_reuses_action_and_rejects_payload_drift(
    operation_app: tuple[FastAPI, _OperationService],
    reader_key_record: Any,
    team_scoped_reader_token: str,
) -> None:
    app, _service = operation_app
    _seed_session(reader_key_record.id, "operation-session", reader_key_record.team_id)
    async with _client(app) as client:
        first = await _create_proposal(
            client,
            team_scoped_reader_token,
            idempotency_key="operator-retry-1",
        )
        retry = await _create_proposal(
            client,
            team_scoped_reader_token,
            idempotency_key="operator-retry-1",
        )
        assert retry["action"]["id"] == first["action"]["id"]
        assert retry["message"]["message_id"] == first["message"]["message_id"]

        changed = await client.post(
            "/sessions/operation-session/operations/http.example_mutation/invoke",
            json={"arguments": {"body": {"name": "changed"}}},
            headers={**_headers(team_scoped_reader_token), "Idempotency-Key": "operator-retry-1"},
        )
        assert changed.status_code == 409
        assert changed.json()["data"]["result"]["error"]["kind"] == "idempotency_conflict"
        assert changed.json()["data"]["action"]["id"] == first["action"]["id"]

        fresh = await _create_proposal(
            client,
            team_scoped_reader_token,
            idempotency_key="operator-retry-2",
            arguments={"body": {"name": "changed"}},
        )
        assert fresh["action"]["id"] != first["action"]["id"]

    with session_scope() as session:
        assert session.query(SessionOperationRecord).count() == 2
        assert session.query(SessionMessageRecord).count() == 2


@pytest.mark.asyncio
async def test_secure_same_key_retry_uses_pre_seal_identity_without_outer_cache(
    operation_app: tuple[FastAPI, _OperationService],
    reader_key_record: Any,
    team_scoped_reader_token: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app, service = operation_app
    monkeypatch.setattr("aila.api.middleware.idempotency.pool_available", lambda: False)
    service.descriptor = service.descriptor.model_copy(update={
        "fingerprint": "secure-schema-v1",
        "input_schema": {
            "type": "object",
            "properties": {
                "body": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string"},
                        "credential": {"type": "string", "writeOnly": True},
                    },
                    "required": ["name", "credential"],
                }
            },
            "required": ["body"],
        },
    })
    service.seal_proposals = True
    plaintext = "same-secure-value-for-retry"
    changed_plaintext = "changed-secure-value-for-retry"

    def arguments(secret: str) -> dict[str, Any]:
        return {"body": {"name": "canonical", "credential": secret}}

    _seed_session(reader_key_record.id, "operation-session", reader_key_record.team_id)
    async with _client(app) as client:
        first = await _create_proposal(
            client,
            team_scoped_reader_token,
            idempotency_key="secure-operator-retry",
            arguments=arguments(plaintext),
        )
        retry = await _create_proposal(
            client,
            team_scoped_reader_token,
            idempotency_key="secure-operator-retry",
            arguments=arguments(plaintext),
        )
        assert retry["action"]["id"] == first["action"]["id"]
        assert retry["action"]["idempotency_key"] == first["action"]["idempotency_key"]
        assert retry["message"]["message_id"] == first["message"]["message_id"]
        assert plaintext not in json.dumps(first)
        assert plaintext not in json.dumps(retry)

        changed = await client.post(
            "/sessions/operation-session/operations/http.example_mutation/invoke",
            json={"arguments": arguments(changed_plaintext)},
            headers={
                **_headers(team_scoped_reader_token),
                "x-csrf-token": "csrf-current",
                "Idempotency-Key": "secure-operator-retry",
            },
        )
        assert changed.status_code == 409
        assert changed.json()["data"]["result"]["error"]["kind"] == "idempotency_conflict"
        assert changed.json()["data"]["action"]["id"] == first["action"]["id"]
        assert changed_plaintext not in changed.text

    with session_scope() as session:
        actions = list(session.query(SessionOperationRecord).all())
        messages = list(session.query(SessionMessageRecord).all())
    assert len(actions) == 1
    assert len(messages) == 1
    persisted = json.dumps(
        [action.__dict__ for action in actions]
        + [message.__dict__ for message in messages],
        default=str,
    )
    assert plaintext not in persisted
    assert changed_plaintext not in persisted
    commitment = actions[0].arguments["body"]["credential"]["__aila_secure_input__"]
    assert set(commitment) == {"salt", "sha256"}


@pytest.mark.asyncio
async def test_action_endpoints_enforce_session_ownership(
    operation_app: tuple[FastAPI, _OperationService],
    admin_key_record: Any,
    reader_key_record: Any,
    team_scoped_reader_token: str,
    team_scoped_admin_token: str,
) -> None:
    app, _service = operation_app
    _seed_session(admin_key_record.id, "operation-session", reader_key_record.team_id)
    async with _client(app) as client:
        action = (await _create_proposal(client, team_scoped_admin_token))["action"]
        for method, suffix in (
            ("GET", ""),
            ("POST", "/confirm"),
            ("POST", "/reject"),
        ):
            response = await client.request(
                method,
                f"/sessions/operation-session/actions/{action['id']}{suffix}",
                json={} if method == "POST" else None,
                headers=_headers(team_scoped_reader_token),
            )
            assert response.status_code == 404


@pytest.mark.asyncio
async def test_operation_message_events_cover_confirmation_and_rejection_commits(
    operation_app: tuple[FastAPI, _OperationService],
    reader_key_record: Any,
    team_scoped_reader_token: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app, _service = operation_app
    session_id = "operation-session"
    _seed_session(reader_key_record.id, session_id, reader_key_record.team_id)
    observed: list[tuple[str, str, dict]] = []

    async def _observe(
        user_id: str,
        event_type: str,
        data: dict,
        *,
        team_id: str | None,
    ) -> None:
        assert team_id == reader_key_record.team_id
        with session_scope() as session:
            assert session.get(SessionMessageRecord, data["message_id"]) is not None
        observed.append((user_id, event_type, data))

    monkeypatch.setattr(session_router, "emit_platform_event", _observe)
    async with _client(app) as client:
        first = await _create_proposal(client, team_scoped_reader_token)
        confirmed = await client.post(
            f"/sessions/{session_id}/actions/{first['action']['id']}/confirm",
            json={},
            headers=_headers(team_scoped_reader_token),
        )
        assert confirmed.status_code == 200
        second = await _create_proposal(client, team_scoped_reader_token)
        rejected = await client.post(
            f"/sessions/{session_id}/actions/{second['action']['id']}/reject",
            json={},
            headers=_headers(team_scoped_reader_token),
        )
        assert rejected.status_code == 200

    assert [data["change"] for _, _, data in observed] == [
        "created", "completed", "created", "completed",
    ]
    for user_id, event_type, data in observed:
        assert user_id == reader_key_record.id
        assert event_type == session_router.SESSION_MESSAGE_CHANGED
        assert data["session_id"] == session_id
        assert data["role"] == "assistant"
        assert set(data) == {"session_id", "message_id", "role", "change"}
