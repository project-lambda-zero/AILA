import { describe, expect, it } from "vitest";

import type { SessionEventEnvelope } from "../../api/sessionEvents";
import type { SessionMessage, SessionTurn } from "../../api/sessions";
import { isActiveSessionTurn, projectSessionConversation } from "./sessionTurnProjection";

const NOW = "2026-12-23T12:00:00.000Z";

function event(sequence: number, event_type: string, payload: SessionEventEnvelope["payload"]): SessionEventEnvelope {
  return {
    event_id: `event-${sequence}`,
    stream_id: "session:session-1",
    sequence,
    event_type,
    payload: { turn_id: "turn-1", attempt: 1, ...payload },
    created_at: new Date(Date.parse(NOW) + sequence * 1000).toISOString(),
  };
}

function turn(status: SessionTurn["status"] = "running"): SessionTurn {
  return {
    turn_id: "turn-1",
    session_id: "session-1",
    idempotency_key: "turn-request-key",
    user_message_id: "user-1",
    assistant_message_id: null,
    status,
    attempt: 1,
    task_id: null,
    error: status === "failed" ? "Provider failed" : null,
    created_at: NOW,
    updated_at: NOW,
    started_at: NOW,
    completed_at: null,
  };
}

const user: SessionMessage = {
  message_id: "user-1",
  turn_id: "turn-1",
  role: "user",
  content: "Inspect this document",
  created_at: NOW,
  parts: [{ type: "text", text: "Inspect this document" }],
};

describe("sessionTurnProjection", () => {
  it("orders live text and provider tool calls and applies their real results", () => {
    const result = projectSessionConversation({
      messages: [user],
      active: turn(),
      events: [
        event(1, "assistant.delta", { delta: "Before " }),
        event(2, "assistant.delta", { delta: "tool" }),
        event(3, "tool.started", { tool_call_id: "provider-call-9", name: "rea.lookup", arguments: { symbol: "parse" } }),
        event(4, "assistant.delta", { delta: " after" }),
        event(5, "tool.completed", { tool_call_id: "provider-call-9", name: "rea.lookup", result: { address: "0x40" } }),
      ],
    });

    expect(result.messages).toHaveLength(2);
    const assistant = result.messages[1];
    expect(assistant.content.map((part) => part.type)).toEqual(["text", "tool-call", "text"]);
    expect(assistant.content[0]).toMatchObject({ text: "Before tool" });
    expect(assistant.content[1]).toMatchObject({
      toolCallId: "provider-call-9",
      toolName: "rea.lookup",
      args: { symbol: "parse" },
      result: { address: "0x40" },
    });
    expect(assistant.content[2]).toMatchObject({ text: " after" });
    expect(assistant.status).toEqual({ type: "running" });
  });

  it("reconstructs a pending question after reload and records an answer as a receipt", () => {
    const asked = event(1, "question.asked", {
      question_id: "question-1",
      provider_tool_call_id: "provider-question-7",
      prompt: "Which variant?",
      options: [
        { id: "A", label: "Alpha", description: "First variant" },
        { id: "B", label: "Beta", description: "Second variant" },
      ],
      allow_freeform: false,
      multi_select: false,
      dismissible: true,
    });
    const waiting = projectSessionConversation({ messages: [user], active: turn("waiting_for_user"), events: [asked] });
    const pending = waiting.messages[1].content[0];
    expect(pending).toMatchObject({
      type: "tool-call",
      toolCallId: "provider-question-7",
      approval: { id: "question-1", prompt: "Which variant?" },
    });
    expect(pending.type === "tool-call" ? pending.approval?.approved : true).toBeUndefined();
    expect(waiting.messages[1].status).toEqual({ type: "requires-action", reason: "interrupt" });

    const answered = projectSessionConversation({
      messages: [user],
      active: turn("running"),
      events: [asked, event(2, "question.settled", {
        question_id: "question-1",
        provider_tool_call_id: "provider-question-7",
        status: "answered",
        response: { selected_option_ids: ["B"], freeform_text: null, decline: false, cancel: false },
      })],
    });
    expect(answered.messages[1].content[0]).toMatchObject({
      toolCallId: "provider-question-7",
      approval: { id: "question-1", approved: true, optionId: "B" },
    });
  });

  it("projects multi-select options and structured freeform answers into the stock question control", () => {
    const asked = event(1, "question.asked", {
      question_id: "question-1",
      provider_tool_call_id: "provider-question-7",
      prompt: "Which variants?",
      options: [
        { id: "a", label: "Alpha", description: "First variant" },
        { id: "b", label: "Beta", description: "Second variant" },
      ],
      allow_freeform: true,
      multi_select: true,
      dismissible: true,
    });
    const pending = projectSessionConversation({ messages: [user], active: turn("waiting_for_user"), events: [asked] });
    expect(pending.messages[1].content[0]).toMatchObject({
      approval: {
        display: "questions",
        questions: [{
          id: "question-1",
          multiple: true,
          allowFreeform: true,
          options: [
            { id: "a", label: "Alpha", description: "First variant" },
            { id: "b", label: "Beta", description: "Second variant" },
          ],
        }],
      },
    });

    const answered = projectSessionConversation({
      messages: [user],
      active: turn("running"),
      events: [asked, event(2, "question.settled", {
        question_id: "question-1",
        provider_tool_call_id: "provider-question-7",
        status: "answered",
        response: {
          selected_option_ids: ["a", "b"],
          freeform_text: "Include the shared parser",
          decline: false,
          cancel: false,
        },
      })],
    });
    expect(answered.messages[1].content[0]).toMatchObject({
      approval: {
        approved: true,
        answers: {
          "question-1": {
            optionIds: ["a", "b"],
            text: "Include the shared parser",
          },
        },
      },
    });
  });

  it("uses a durable final assistant message instead of duplicating replayed live output", () => {
    const final: SessionMessage = {
      message_id: "assistant-1",
      turn_id: "turn-1",
      role: "assistant",
      content: "Durable final",
      parts: [{ type: "text", text: "Durable final" }],
      created_at: NOW,
    };
    const result = projectSessionConversation({
      messages: [user, final],
      latest: turn("completed"),
      events: [event(1, "assistant.delta", { delta: "Durable final" }), event(2, "turn.completed", {})],
    });
    expect(result.messages.map((message) => message.id)).toEqual(["user-1", "assistant-1"]);
    expect(result.messages[1].content).toEqual([{ type: "text", text: "Durable final" }]);
    expect(result.turn?.status).toBe("completed");
  });

  it("reconstructs sent document file parts with stable server ids", () => {
    const withAttachment: SessionMessage = {
      ...user,
      attachments: [{
        attachment_id: "attachment-1",
        filename: "notes.pdf",
        media_type: "application/pdf",
        size_bytes: 100,
        sha256: "a".repeat(64),
        status: "ready",
        chunk_count: 1,
        error: null,
      }],
      parts: [
        { type: "text", text: "Inspect this document" },
        { type: "attachment", attachment_id: "attachment-1", filename: "notes.pdf", media_type: "application/pdf" },
      ],
    };
    const result = projectSessionConversation({ messages: [withAttachment], events: [] });
    expect(result.messages[0].content[1]).toEqual({
      type: "file",
      id: "attachment-1",
      data: "attachment-1",
      sourceType: "id",
      filename: "notes.pdf",
      mimeType: "application/pdf",
    });
  });

  it("retains earlier-attempt history and deduplicates replay by event identity", () => {
    const result = projectSessionConversation({
      messages: [user],
      latest: turn("completed"),
      events: [
        event(1, "turn.started", { attempt: 0 }),
        event(2, "assistant.delta", { attempt: 0, delta: "Before continuation" }),
        event(2, "assistant.delta", { attempt: 0, delta: "Before continuation" }),
        event(3, "tool.started", { attempt: 0, tool_call_id: "earlier-call", name: "old.tool", arguments: "{\"symbol\":\"parse\"}" }),
      ],
    });
    expect(result.turn?.status).toBe("completed");
    expect(result.messages[1].content).toEqual([
      { type: "text", text: "Before continuation" },
      expect.objectContaining({
        type: "tool-call",
        toolCallId: "earlier-call",
        args: { symbol: "parse" },
      }),
    ]);
  });

  it("retains tools and settled questions when durable final text arrives", () => {
    const final: SessionMessage = {
      message_id: "assistant-1",
      turn_id: "turn-1",
      role: "assistant",
      content: "Final answer",
      parts: [{ type: "text", text: "Final answer" }],
      created_at: NOW,
    };
    const result = projectSessionConversation({
      messages: [user, final],
      latest: turn("completed"),
      events: [
        event(1, "assistant.delta", { delta: "Final answer" }),
        event(2, "tool.started", { tool_call_id: "provider-call", name: "rea.lookup", arguments: { symbol: "parse" } }),
        event(3, "question.asked", {
          question_id: "question-1",
          provider_tool_call_id: "provider-question",
          prompt: "Continue?",
          options: [{ id: "yes", label: "Yes", description: "" }],
          allow_freeform: false,
          multi_select: false,
          dismissible: true,
        }),
        event(4, "question.settled", {
          question_id: "question-1",
          status: "answered",
          response: { selected_option_ids: ["yes"], freeform_text: null, decline: false, cancel: false },
        }),
      ],
    });
    expect(result.messages.map((message) => message.id)).toEqual(["user-1", "assistant-1"]);
    expect(result.messages[1].content.map((part) => part.type)).toEqual(["tool-call", "tool-call", "text"]);
    expect(result.messages[1].content[0]).toMatchObject({ toolCallId: "provider-call" });
    expect(result.messages[1].content[1]).toMatchObject({
      toolCallId: "provider-question",
      approval: { id: "question-1", approved: true, optionId: "yes" },
    });
  });

  it("does not manufacture an operation review card from an incomplete event", () => {
    const result = projectSessionConversation({
      messages: [user],
      events: [event(1, "operation.updated", {
        action_id: "action-1",
        operation_id: "operation-1",
        status: "proposed",
      })],
    });
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].actions ?? []).toEqual([]);
  });

  it("uses replayed active state when the turn snapshot is unavailable", () => {
    const result = projectSessionConversation({
      messages: [user],
      events: [
        event(1, "turn.queued", {}),
        event(2, "turn.started", {}),
        event(3, "assistant.delta", { delta: "Live" }),
      ],
    });
    expect(result.turn).toMatchObject({ turn_id: "turn-1", status: "running" });
    expect(isActiveSessionTurn(result.turn?.status)).toBe(true);
  });

  it("keeps the latest terminal turn and key when an older higher-attempt turn replays", () => {
    const olderCreatedAt = "2026-12-23T11:59:00.000Z";
    const newerCreatedAt = "2026-12-23T12:00:10.000Z";
    const result = projectSessionConversation({
      messages: [user],
      latest: {
        ...turn("cancelled"),
        turn_id: "turn-new",
        attempt: 1,
        idempotency_key: "new-original-key",
        created_at: newerCreatedAt,
        updated_at: newerCreatedAt,
      },
      snapshotCursor: 50,
      events: [
        {
          ...event(51, "turn.cancelled", { turn_id: "turn-new", attempt: 1 }),
          created_at: newerCreatedAt,
        },
        {
          ...event(60, "turn.requeued", { turn_id: "turn-old", attempt: 2 }),
          created_at: olderCreatedAt,
        },
        {
          ...event(61, "turn.started", { turn_id: "turn-old", attempt: 3 }),
          created_at: olderCreatedAt,
        },
      ],
    });
    expect(result.turn).toMatchObject({
      turn_id: "turn-new",
      attempt: 1,
      status: "cancelled",
      idempotency_key: "new-original-key",
    });
  });

  it("orders status by attempt and sequence against the snapshot cursor", () => {
    const result = projectSessionConversation({
      messages: [user],
      latest: { ...turn("completed"), attempt: 1 },
      snapshotCursor: 10,
      events: [
        event(8, "turn.requeued", { attempt: 1 }),
        event(9, "turn.queued", { attempt: 0 }),
        event(11, "turn.requeued", { attempt: 2 }),
        event(12, "turn.failed", { attempt: 1, error: "Historical failure" }),
        event(13, "turn.started", { attempt: 2 }),
      ],
    });
    expect(result.turn).toMatchObject({ attempt: 2, status: "running", error: null });
  });

  it("keeps completed snapshot state ahead of old same-attempt replay", () => {
    const result = projectSessionConversation({
      messages: [user],
      latest: { ...turn("completed"), attempt: 3 },
      snapshotCursor: 20,
      events: [event(19, "turn.requeued", { attempt: 3 })],
    });
    expect(result.turn?.status).toBe("completed");
  });

  it("separates text tools and question receipts across retry attempts", () => {
    const result = projectSessionConversation({
      messages: [user],
      events: [
        event(1, "assistant.delta", { attempt: 1, delta: "Partial" }),
        event(2, "tool.started", { attempt: 1, tool_call_id: "shared-provider-id", name: "rea.lookup", arguments: { symbol: "old" } }),
        event(3, "question.asked", {
          attempt: 1,
          question_id: "question-old",
          provider_tool_call_id: "question-provider-old",
          prompt: "Old question",
          options: [{ id: "yes", label: "Yes", description: "" }],
          allow_freeform: false,
          multi_select: false,
          dismissible: true,
        }),
        event(4, "question.settled", {
          attempt: 1,
          question_id: "question-old",
          status: "answered",
          response: { selected_option_ids: ["yes"], freeform_text: null, decline: false, cancel: false },
        }),
        event(5, "turn.failed", { attempt: 1, error: "Old failure" }),
        event(6, "turn.requeued", { attempt: 2 }),
        event(7, "turn.started", { attempt: 2 }),
        event(8, "assistant.delta", { attempt: 2, delta: "Fresh" }),
        event(9, "tool.started", { attempt: 2, tool_call_id: "shared-provider-id", name: "rea.lookup", arguments: { symbol: "new" } }),
      ],
    });
    const assistants = result.messages.filter((message) => message.role === "assistant");
    expect(assistants).toHaveLength(2);
    expect(assistants[0].content).toEqual([
      { type: "text", text: "Partial" },
      expect.objectContaining({ toolCallId: "shared-provider-id", args: { symbol: "old" } }),
      expect.objectContaining({ approval: expect.objectContaining({ id: "question-old", approved: true, optionId: "yes" }) }),
    ]);
    expect(assistants[1].content).toEqual([
      { type: "text", text: "Fresh" },
      expect.objectContaining({ toolCallId: "shared-provider-id", args: { symbol: "new" } }),
    ]);
    expect(result.turn).toMatchObject({ attempt: 2, status: "running" });
  });

  it("keeps partial output truthful when cancellation is acknowledged", () => {
    const result = projectSessionConversation({
      messages: [user],
      latest: turn("cancelled"),
      events: [
        event(1, "assistant.delta", { delta: "Partial" }),
        event(2, "turn.cancellation_requested", {}),
        event(3, "turn.cancelled", {}),
      ],
    });
    expect(result.messages[1].content).toEqual([{ type: "text", text: "Partial" }]);
    expect(result.messages[1].status).toEqual({ type: "incomplete", reason: "cancelled" });
    expect(isActiveSessionTurn(result.turn?.status)).toBe(false);
  });
});
