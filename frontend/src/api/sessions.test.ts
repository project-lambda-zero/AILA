// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  awaitReadySessionAttachment,
  cancelSessionTurn,
  removeSessionAttachment,
  respondToSessionQuestion,
  stageSessionAttachment,
  submitSessionMessage,
} from "./sessions";
import type { SessionAttachmentMetadata, SessionTurn } from "./sessions";

const { authorizedFetch } = vi.hoisted(() => ({ authorizedFetch: vi.fn() }));
const fetchMock = vi.fn();

vi.mock("./client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authorizedFetch,
}));

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

function turn(status: SessionTurn["status"] = "queued"): SessionTurn {
  return {
    turn_id: "turn-1",
    session_id: "session-1",
    idempotency_key: "turn-request-key",
    user_message_id: "user-1",
    assistant_message_id: null,
    status,
    attempt: 1,
    task_id: null,
    error: null,
    created_at: "2026-12-23T12:00:00Z",
    updated_at: "2026-12-23T12:00:00Z",
    started_at: null,
    completed_at: null,
  };
}

function submission(): { turn: SessionTurn; message: { message_id: string; turn_id: string; role: "user"; content: string }; cursor: number; created: boolean } {
  return {
    turn: turn(),
    message: { message_id: "user-1", turn_id: "turn-1", role: "user", content: "Research variants" },
    cursor: 1,
    created: true,
  };
}

function attachment(status: SessionAttachmentMetadata["status"] = "ready"): SessionAttachmentMetadata {
  return {
    attachment_id: "attachment-1",
    filename: "notes.txt",
    media_type: "text/plain",
    size_bytes: 5,
    sha256: "a".repeat(64),
    status,
    chunk_count: status === "ready" ? 1 : 0,
    character_count: status === "ready" ? 5 : 0,
    error: status === "failed" ? "No readable text" : null,
  };
}

beforeEach(() => {
  authorizedFetch.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("session turn submission transport", () => {
  it("posts text and ready document ids as a typed 202 submission with the caller's idempotency key", async () => {
    authorizedFetch.mockResolvedValue(jsonResponse({ data: submission() }, 202));

    const result = await submitSessionMessage("session-1", {
      content: "Research variants",
      attachmentIds: ["attachment-1"],
      idempotencyKey: "message-request-1",
    });

    expect(result.turn).toMatchObject({ turn_id: "turn-1", status: "queued", user_message_id: "user-1" });
    expect(authorizedFetch).toHaveBeenCalledWith("/sessions/session-1/messages", expect.objectContaining({
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "Idempotency-Key": "message-request-1",
      },
      body: JSON.stringify({ content: "Research variants", attachment_ids: ["attachment-1"] }),
      cache: "no-store",
    }));
  });

  it("surfaces HTTP failures and rejects the old non-202 streaming response", async () => {
    authorizedFetch.mockResolvedValueOnce(new Response("submission unavailable", { status: 503 }));
    await expect(submitSessionMessage("session-1", {
      content: "Research variants",
      idempotencyKey: "message-request-1",
    })).rejects.toMatchObject({ name: "ApiError", status: 503 });

    authorizedFetch.mockResolvedValueOnce(jsonResponse({ data: submission() }, 200));
    await expect(submitSessionMessage("session-1", {
      content: "Research variants",
      idempotencyKey: "message-request-1",
    })).rejects.toThrow("instead of accepting a durable session turn");
  });

  it("uses real cancel, answer, and decline endpoints", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: { turn: turn("cancelling"), pending_question: null, cursor: 3 } }))
      .mockResolvedValueOnce(jsonResponse({ data: { question: { question_id: "question-1" }, turn: turn() } }))
      .mockResolvedValueOnce(jsonResponse({ data: { question: { question_id: "question-2" }, turn: turn() } }));

    const cancellation = await cancelSessionTurn("session-1", "turn-1", 1);
    await respondToSessionQuestion("session-1", "turn-1", "question-1", {
      selected_option_ids: ["A", "B"],
      freeform_text: "Both need review",
    });
    await respondToSessionQuestion("session-1", "turn-1", "question-2", null);

    expect(cancellation).toMatchObject({ turn: { status: "cancelling" }, cursor: 3 });
    expect(fetchMock.mock.calls[0][1].body).toBe(JSON.stringify({ expected_attempt: 1 }));
    expect(fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      "/sessions/session-1/turns/turn-1/cancel",
      "/sessions/session-1/turns/turn-1/questions/question-1/answer",
      "/sessions/session-1/turns/turn-1/questions/question-2/decline",
    ]);
    expect(fetchMock.mock.calls[1][1].body).toBe(JSON.stringify({
      selected_option_ids: ["A", "B"],
      freeform_text: "Both need review",
    }));
    expect(fetchMock.mock.calls[2][1].body).toBe(JSON.stringify({ declined: true }));
  });
});

describe("session attachment transport", () => {
  it("stages multipart bytes without a handwritten content type and removes the remote id", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: attachment() }, 201))
      .mockResolvedValueOnce(jsonResponse({ data: { attachment_id: "attachment-1", removed: true } }));
    const file = new File(["notes"], "notes.txt", { type: "text/plain" });

    await expect(stageSessionAttachment(file)).resolves.toMatchObject({ attachment_id: "attachment-1", status: "ready" });
    await removeSessionAttachment("attachment-1");

    const [url, init] = fetchMock.mock.calls[0];
    expect(new URL(String(url)).pathname).toBe("/sessions/attachments");
    expect(init.method).toBe("POST");
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get("file")).toEqual(file);
    expect(new Headers(init.headers).has("Content-Type")).toBe(false);
    expect(new URL(String(fetchMock.mock.calls[1][0])).pathname).toBe("/sessions/attachments/attachment-1");
  });

  it("polls only a parsing upload until the server reports ready", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: attachment("ready") }));
    const onUpdate = vi.fn();
    const pending = awaitReadySessionAttachment(attachment("parsing"), onUpdate);
    await vi.advanceTimersByTimeAsync(250);

    await expect(pending).resolves.toMatchObject({ attachment_id: "attachment-1", status: "ready" });
    expect(onUpdate.mock.calls.map(([value]) => value.status)).toEqual(["parsing", "ready"]);
    expect(new URL(String(fetchMock.mock.calls[0][0])).pathname).toBe("/sessions/attachments/attachment-1");
  });

  it("surfaces the durable parse error instead of yielding a sendable document", async () => {
    await expect(awaitReadySessionAttachment(attachment("failed"), vi.fn())).rejects.toThrow("No readable text");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
