"""Durable prompt/response alternatives, lineage, and selection tests."""
from __future__ import annotations

import pytest
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from aila.platform.sessions import (
    ActiveTurnConflictError,
    IdempotencyConflictError,
    complete_turn,
    list_alternatives,
    select_branch,
    start_turn,
    submit_alternative,
    submit_turn,
    turn_ancestry_ids,
)
from aila.storage.db_models import (
    SessionAttachmentRecord,
    SessionMessageRecord,
    SessionRecord,
    SessionTurnRecord,
)


async def _session(db: AsyncSession) -> None:
    db.add(SessionRecord(id="session-1", user_id="alice", team_id="team-a", title="Chat"))
    await db.commit()


async def _submit(db: AsyncSession, key: str = "request-1", content: str = "hello", attachments=None):
    return await submit_turn(
        db,
        session_id="session-1",
        user_id="alice",
        team_id="team-a",
        role="operator",
        auth_type="user",
        content=content,
        attachment_ids=attachments,
        idempotency_key=key,
    )


async def _complete(db: AsyncSession, turn_id: str, content: str) -> None:
    await start_turn(
        db,
        turn_id=turn_id,
        user_id="alice",
        team_id="team-a",
        attempt=1,
    )
    await complete_turn(
        db,
        turn_id=turn_id,
        user_id="alice",
        team_id="team-a",
        expected_attempt=1,
        content=content,
    )


def _attachment(attachment_id: str, *, user_id: str = "alice", team_id: str | None = "team-a") -> SessionAttachmentRecord:
    return SessionAttachmentRecord(
        id=attachment_id,
        user_id=user_id,
        team_id=team_id,
        filename=f"{attachment_id}.txt",
        media_type="text/plain",
        size_bytes=4,
        sha256="a" * 64,
        storage_key=f"test/{attachment_id}",
        status="ready",
        metadata_json={},
    )


@pytest.mark.asyncio
async def test_regeneration_preserves_attempts_and_selection_survives_reload(
    session_db: AsyncSession,
) -> None:
    await _session(session_db)
    original = (await _submit(session_db)).turn
    await _complete(session_db, original.id, "original answer")

    regenerated = await submit_alternative(
        session_db,
        session_id="session-1",
        source_turn_id=original.id,
        user_id="alice",
        team_id="team-a",
        role="operator",
        auth_type="user",
        branch_kind="regenerate",
        idempotency_key="regenerate-1",
    )
    assert regenerated.created
    assert regenerated.turn.id != original.id
    assert regenerated.turn.parent_turn_id == original.parent_turn_id
    assert regenerated.turn.branch_kind == "regenerate"
    assert (await session_db.get(SessionRecord, "session-1")).active_turn_id == regenerated.turn.id

    replay = await submit_alternative(
        session_db,
        session_id="session-1",
        source_turn_id=original.id,
        user_id="alice",
        team_id="team-a",
        role="operator",
        auth_type="user",
        branch_kind="regenerate",
        idempotency_key="regenerate-1",
    )
    assert not replay.created
    assert replay.turn.id == regenerated.turn.id
    with pytest.raises(ActiveTurnConflictError):
        await submit_alternative(
            session_db,
            session_id="session-1",
            source_turn_id=original.id,
            user_id="alice",
            team_id="team-a",
            role="operator",
            auth_type="user",
            branch_kind="regenerate",
            idempotency_key="regenerate-2",
        )
    with pytest.raises(ActiveTurnConflictError):
        await select_branch(
            session_db,
            session_id="session-1",
            turn_id=original.id,
            user_id="alice",
            team_id="team-a",
        )

    await _complete(session_db, regenerated.turn.id, "new answer")
    alternatives = await list_alternatives(
        session_db,
        session_id="session-1",
        source_turn_id=original.id,
        user_id="alice",
        team_id="team-a",
    )
    assert [item.turn.id for item in alternatives.items] == [original.id, regenerated.turn.id]
    assert alternatives.selected_turn_id == regenerated.turn.id
    assert [item.assistant_message.content for item in alternatives.items if item.assistant_message] == [
        "original answer",
        "new answer",
    ]

    selected = await select_branch(
        session_db,
        session_id="session-1",
        turn_id=original.id,
        user_id="alice",
        team_id="team-a",
    )
    assert selected.changed
    assert not (await select_branch(
        session_db,
        session_id="session-1",
        turn_id=original.id,
        user_id="alice",
        team_id="team-a",
    )).changed
    session_db.expire_all()
    assert (await session_db.get(SessionRecord, "session-1")).active_turn_id == original.id
    assert await turn_ancestry_ids(
        session_db,
        session_id="session-1",
        turn_id=original.id,
        user_id="alice",
        team_id="team-a",
    ) == [original.id]


@pytest.mark.asyncio
async def test_edit_attachment_inheritance_and_explicit_removal_are_durable(
    session_db: AsyncSession,
) -> None:
    await _session(session_db)
    session_db.add(_attachment("attachment-1"))
    await session_db.commit()
    original = (await _submit(session_db, attachments=["attachment-1"])).turn
    await _complete(session_db, original.id, "original")
    original_attachment = await session_db.get(SessionAttachmentRecord, "attachment-1")
    assert original_attachment is not None
    original_message_id = original_attachment.message_id

    edited = await submit_alternative(
        session_db,
        session_id="session-1",
        source_turn_id=original.id,
        user_id="alice",
        team_id="team-a",
        role="operator",
        auth_type="user",
        branch_kind="edit",
        content="corrected",
        attachment_ids=None,
        idempotency_key="edit-1",
    )
    edited_message = await session_db.get(SessionMessageRecord, edited.turn.user_message_id)
    assert edited_message is not None
    assert edited_message.content == "corrected"
    assert [part["attachment_id"] for part in edited_message.parts_json if part["type"] == "attachment"] == [
        "attachment-1"
    ]
    assert original_attachment.message_id == original_message_id
    await _complete(session_db, edited.turn.id, "edited answer")

    # Inheritance remains authorized through multiple alternative generations;
    # the attachment stays bound only to the original message.
    regenerated = await submit_alternative(
        session_db,
        session_id="session-1",
        source_turn_id=edited.turn.id,
        user_id="alice",
        team_id="team-a",
        role="operator",
        auth_type="user",
        branch_kind="regenerate",
        idempotency_key="regenerate-edit-1",
    )
    regenerated_message = await session_db.get(SessionMessageRecord, regenerated.turn.user_message_id)
    assert regenerated_message is not None
    assert [part["attachment_id"] for part in regenerated_message.parts_json if part["type"] == "attachment"] == [
        "attachment-1"
    ]
    await _complete(session_db, regenerated.turn.id, "regenerated answer")

    removed = await submit_alternative(
        session_db,
        session_id="session-1",
        source_turn_id=original.id,
        user_id="alice",
        team_id="team-a",
        role="operator",
        auth_type="user",
        branch_kind="edit",
        content="without evidence",
        attachment_ids=[],
        idempotency_key="edit-2",
    )
    removed_message = await session_db.get(SessionMessageRecord, removed.turn.user_message_id)
    assert removed_message is not None
    assert [part for part in removed_message.parts_json if part["type"] == "attachment"] == []
    assert (await session_db.get(SessionAttachmentRecord, "attachment-1")).message_id == original_message_id


@pytest.mark.asyncio
async def test_edit_idempotency_binds_request_and_checks_attachment_scope(
    session_db: AsyncSession,
) -> None:
    await _session(session_db)
    original = (await _submit(session_db)).turn
    await _complete(session_db, original.id, "answer")
    session_db.add_all([_attachment("new-attachment"), _attachment("foreign", user_id="bob")])
    await session_db.commit()

    edited = await submit_alternative(
        session_db,
        session_id="session-1",
        source_turn_id=original.id,
        user_id="alice",
        team_id="team-a",
        role="operator",
        auth_type="user",
        branch_kind="edit",
        content="corrected",
        attachment_ids=["new-attachment"],
        idempotency_key="edit-key",
    )
    assert edited.created
    replay = await submit_alternative(
        session_db,
        session_id="session-1",
        source_turn_id=original.id,
        user_id="alice",
        team_id="team-a",
        role="operator",
        auth_type="user",
        branch_kind="edit",
        content="corrected",
        attachment_ids=["new-attachment"],
        idempotency_key="edit-key",
    )
    assert replay.turn.id == edited.turn.id
    assert not replay.created
    with pytest.raises(IdempotencyConflictError):
        await submit_alternative(
            session_db,
            session_id="session-1",
            source_turn_id=original.id,
            user_id="alice",
            team_id="team-a",
            role="operator",
            auth_type="user",
            branch_kind="edit",
            content="different",
            attachment_ids=["new-attachment"],
            idempotency_key="edit-key",
        )
    await _complete(session_db, edited.turn.id, "edited answer")
    with pytest.raises(LookupError):
        await submit_alternative(
            session_db,
            session_id="session-1",
            source_turn_id=original.id,
            user_id="alice",
            team_id="team-a",
            role="operator",
            auth_type="user",
            branch_kind="edit",
            content="steal evidence",
            attachment_ids=["foreign"],
            idempotency_key="edit-foreign",
        )
    turns = list((await session_db.exec(
        select(SessionTurnRecord).where(SessionTurnRecord.session_id == "session-1")
    )).all())
    assert len(turns) == 2


@pytest.mark.asyncio
async def test_new_submission_extends_selected_branch_not_latest_created_turn(
    session_db: AsyncSession,
) -> None:
    await _session(session_db)
    original = (await _submit(session_db, key="original")).turn
    await _complete(session_db, original.id, "original answer")
    alternative = await submit_alternative(
        session_db,
        session_id="session-1",
        source_turn_id=original.id,
        user_id="alice",
        team_id="team-a",
        role="operator",
        auth_type="user",
        branch_kind="edit",
        content="alternative",
        idempotency_key="alternative",
    )
    await _complete(session_db, alternative.turn.id, "alternative answer")
    await select_branch(
        session_db,
        session_id="session-1",
        turn_id=original.id,
        user_id="alice",
        team_id="team-a",
    )

    followup = (await _submit(session_db, key="followup", content="next")).turn
    assert followup.parent_turn_id == original.id
    assert followup.parent_turn_id != alternative.turn.id
    assert await turn_ancestry_ids(
        session_db,
        session_id="session-1",
        turn_id=followup.id,
        user_id="alice",
        team_id="team-a",
    ) == [original.id, followup.id]
