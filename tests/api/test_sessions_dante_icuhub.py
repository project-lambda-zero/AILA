"""Console identity, operation-context, and SSE tests for Dante sessions."""
from __future__ import annotations

import json
import time
from collections.abc import AsyncGenerator
from types import SimpleNamespace
from typing import Any

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

import aila.platform.agents.dante.agent as dante_agent
from aila.api.app import create_app
from aila.platform.agents.dante.agent import DanteAgent, DanteReply
from aila.platform.agents.dante.layout import (
    DANTE_LAYOUT_CONTEXT,
    LayoutAction,
    LayoutContext,
)
from aila.platform.contracts._common import utc_now
from aila.platform.llm.client import LLMResponse
from aila.storage.database import session_scope
from aila.storage.db_models import SessionMessageRecord, SessionRecord


@pytest_asyncio.fixture
async def dante_app(test_db: None) -> AsyncGenerator[FastAPI, None]:
    """A fresh app with a mutable platform stub for session-message tests."""
    del test_db

    app = create_app()
    app.state.platform = None
    app.state.start_time = time.monotonic()
    yield app


def _client(app: FastAPI) -> AsyncClient:
    return AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://testserver",
    )


def _seed_session(user_id: str, session_id: str) -> SessionRecord:
    record = SessionRecord(id=session_id, user_id=user_id, title="Dante", created_at=utc_now())
    with session_scope() as session:
        session.add(record)
        session.commit()
        session.refresh(record)
    return record


def _user_message_id(session_id: str) -> str:
    from sqlmodel import select
    with session_scope() as session:
        row = session.exec(
            select(SessionMessageRecord).where(
                SessionMessageRecord.session_id == session_id,
                SessionMessageRecord.role == "user",
            )
        ).one()
        return row.id


class _DantePlatform:
    def __init__(self, layout_actions: list[LayoutAction] | None = None) -> None:
        self.calls: list[dict[str, Any]] = []
        self.layout_contexts: list[LayoutContext | None] = []
        self.layout_actions = list(layout_actions or [])

    async def console_reply(self, **kwargs: Any) -> DanteReply:
        self.calls.append(kwargs)
        self.layout_contexts.append(DANTE_LAYOUT_CONTEXT.get())
        return DanteReply(
            text="response under current user",
            layout_actions=self.layout_actions,
        )


class _LayoutClient:
    def __init__(self, payload: dict[str, Any]) -> None:
        self.payload = payload
        self.chat_json_calls: list[dict[str, Any]] = []

    async def chat_json(
        self,
        task_type: str,
        messages: list[dict[str, Any]],
        schema: dict[str, Any],
        **kwargs: Any,
    ) -> LLMResponse:
        self.chat_json_calls.append({
            "task_type": task_type,
            "messages": messages,
            "schema": schema,
            "kwargs": kwargs,
        })
        return LLMResponse(content=json.dumps(self.payload), model="test")


class _ModelDantePlatform:
    """Exercise the real structured Dante parser through the session boundary."""

    def __init__(self, client: _LayoutClient) -> None:
        self.agent = DanteAgent(client=client)  # type: ignore[arg-type]

    async def console_reply(self, **kwargs: Any) -> DanteReply:
        return await self.agent.respond(
            query=kwargs["query"],
            history=kwargs["history"],
            session_id=kwargs["session_id"],
            execution_id=kwargs["execution_id"],
            operation_service=SimpleNamespace(),  # type: ignore[arg-type]
            operation_context=kwargs["operation_context"],
        )


@pytest.mark.asyncio
async def test_sync_console_message_forwards_authenticated_user(
    dante_app: FastAPI,
    reader_key_record: Any,
    reader_token: str,
) -> None:
    platform = _DantePlatform()
    dante_app.state.platform = platform
    _seed_session(reader_key_record.id, "dante-sync")

    async with _client(dante_app) as client:
        response = await client.post(
            "/sessions/dante-sync/messages",
            json={"content": "What tools do I have?"},
            headers={"Authorization": f"Bearer {reader_token}"},
        )

    assert response.status_code == 200
    data = response.json()
    assert data["content"] == "response under current user"
    assert data["actions"] == []
    assert data["layout_actions"] is None
    assert platform.layout_contexts == [None]
    call = platform.calls[0]
    assert call["query"] == "What tools do I have?"
    assert call["history"] == []
    assert call["session_id"] == "dante-sync"
    assert call["execution_id"] == _user_message_id("dante-sync")
    context = call["operation_context"]
    assert context.user_id == reader_key_record.id
    assert context.team_id == getattr(reader_key_record, "team_id", None)
    assert context.role == "reader"
    assert context.auth_type == "api_key"
    assert context.asgi_app is dante_app
    assert context.auth_headers["authorization"] == f"Bearer {reader_token}"
    assert context.session_id == "dante-sync"
    assert context.message_id == call["execution_id"]
    assert context.idempotency_key == f"dante:dante-sync:{call['execution_id']}"


@pytest.mark.asyncio
async def test_sse_console_message_forwards_authenticated_user_and_still_streams(
    dante_app: FastAPI,
    reader_key_record: Any,
    reader_token: str,
) -> None:
    platform = _DantePlatform()
    dante_app.state.platform = platform
    _seed_session(reader_key_record.id, "dante-sse")

    async with _client(dante_app) as client:
        response = await client.post(
            "/sessions/dante-sse/messages",
            json={"content": "Inspect my connection"},
            headers={
                "Authorization": f"Bearer {reader_token}",
                "Accept": "text/event-stream",
            },
        )

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    token_line, done_line = response.text.strip().split("\n\n")[:2]
    token_event = json.loads(token_line.removeprefix("data: "))
    done_event = json.loads(done_line.removeprefix("data: "))
    assert token_event["type"] == "token"
    assert token_event["token"] == "response under current user"
    assert done_event["type"] == "done"
    assert done_event["run_id"] is None
    assert done_event["message"]["layout_actions"] is None
    assert platform.layout_contexts == [None]
    context = platform.calls[0]["operation_context"]
    assert context.user_id == reader_key_record.id
    assert context.team_id == getattr(reader_key_record, "team_id", None)
    assert context.role == "reader"
    assert context.auth_type == "api_key"
    assert context.asgi_app is dante_app
    assert platform.calls[0]["session_id"] == "dante-sse"
    assert platform.calls[0]["execution_id"] == _user_message_id("dante-sse")


@pytest.mark.asyncio
async def test_structured_model_layout_directives_reach_post_response_without_persistence(
    dante_app: FastAPI,
    reader_key_record: Any,
    reader_token: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def empty_context(*_args: Any, **_kwargs: Any) -> str:
        return ""

    async def effective_task_type(task_type: str, *_args: Any, **_kwargs: Any) -> str:
        return task_type

    async def resolve_prompt(*_args: Any, **_kwargs: Any) -> Any:
        return SimpleNamespace(body="Dante prompt", version="test")

    monkeypatch.setattr(dante_agent, "_build_investigations_context", empty_context)
    monkeypatch.setattr(dante_agent, "resolve_effective_task_type", effective_task_type)
    monkeypatch.setattr(dante_agent._REGISTRY, "resolve", resolve_prompt)

    client = _LayoutClient({
        "reply": "Opening the target list.",
        "layout_actions": [{
            "id": "layout-open-targets",
            "action": "open",
            "pane": {
                "kind": "page",
                "title": "Targets",
                "module_id": "vr",
                "registry_key": "vr:targets",
                "section": "targets",
            },
            "focus": True,
        }, {
            "id": "invalid-close",
            "action": "close",
        }, {
            "id": "invalid-arrange",
            "action": "arrange",
            "pane_ids": ["pane-main", "pane-main"],
        }],
    })
    dante_app.state.platform = _ModelDantePlatform(client)
    _seed_session(reader_key_record.id, "dante-layout")
    layout_context = {
        "workstream_id": "workstream-vr",
        "module_id": "vr",
        "active_pane_id": "pane-main",
        "panes": [{
            "id": "pane-main",
            "kind": "orchestrator",
            "title": "VR objective",
            "module_id": "vr",
            "registry_key": None,
            "section": None,
            "investigation_id": "investigation-1",
            "branch_id": "branch-1",
            "pinned": False,
        }],
    }

    async with _client(dante_app) as http_client:
        response = await http_client.post(
            "/sessions/dante-layout/messages",
            json={"content": "Open targets", "layout_context": layout_context},
            headers={"Authorization": f"Bearer {reader_token}"},
        )

        assert response.status_code == 200, response.text
        data = response.json()
        assert data["content"] == "Opening the target list."
        assert data["actions"] == []
        assert len(data["layout_actions"]) == 1
        action = data["layout_actions"][0]
        assert action["id"] == "layout-open-targets"
        assert action["action"] == "open"
        assert action["pane"]["registry_key"] == "vr:targets"
        assert action["focus"] is True

        model_call = client.chat_json_calls[0]
        assert "layout_actions" in model_call["schema"]["properties"]
        serialized_context = json.dumps(
            LayoutContext.model_validate(layout_context).model_dump(
                mode="json",
                exclude_none=True,
            ),
            sort_keys=True,
            separators=(",", ":"),
        )
        assert serialized_context in model_call["messages"][0]["content"]
        assert model_call["messages"][-1] == {"role": "user", "content": "Open targets"}

        history = await http_client.get(
            "/sessions/dante-layout/messages",
            headers={"Authorization": f"Bearer {reader_token}"},
        )
        assert history.status_code == 200
        items = history.json()["items"]
        assert len(items) == 2
        assert all(item["layout_actions"] is None for item in items)


@pytest.mark.asyncio
async def test_sse_done_message_carries_transient_layout_actions(
    dante_app: FastAPI,
    reader_key_record: Any,
    reader_token: str,
) -> None:
    platform = _DantePlatform([
        LayoutAction(
            id="layout-arrange",
            action="arrange",
            pane_ids=["pane-targets", "pane-main"],
        ),
    ])
    dante_app.state.platform = platform
    _seed_session(reader_key_record.id, "dante-layout-sse")

    async with _client(dante_app) as http_client:
        response = await http_client.post(
            "/sessions/dante-layout-sse/messages",
            json={"content": "Arrange the panes"},
            headers={
                "Authorization": f"Bearer {reader_token}",
                "Accept": "text/event-stream",
            },
        )

    assert response.status_code == 200
    _token_line, done_line = response.text.strip().split("\n\n")[:2]
    done_event = json.loads(done_line.removeprefix("data: "))
    assert done_event["message"]["layout_actions"] == [{
        "id": "layout-arrange",
        "action": "arrange",
        "pane_id": None,
        "pane_ids": ["pane-targets", "pane-main"],
        "pane": None,
        "focus": None,
    }]


@pytest.mark.asyncio
async def test_identical_messages_in_independent_sessions_get_distinct_execution_ids(
    dante_app: FastAPI,
    reader_key_record: Any,
    reader_token: str,
) -> None:
    platform = _DantePlatform()
    dante_app.state.platform = platform
    _seed_session(reader_key_record.id, "dante-independent-a")
    _seed_session(reader_key_record.id, "dante-independent-b")

    async with _client(dante_app) as client:
        for session_id in ("dante-independent-a", "dante-independent-b"):
            response = await client.post(
                f"/sessions/{session_id}/messages",
                json={"content": "identical request"},
                headers={"Authorization": f"Bearer {reader_token}"},
            )
            assert response.status_code == 200

    first, second = platform.calls
    assert first["query"] == second["query"]
    assert first["history"] == second["history"] == []
    assert first["session_id"] != second["session_id"]
    assert first["execution_id"] != second["execution_id"]
    assert first["execution_id"] == _user_message_id("dante-independent-a")
    assert second["execution_id"] == _user_message_id("dante-independent-b")
