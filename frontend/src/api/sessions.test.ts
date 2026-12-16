// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { streamSessionMessage } from "./sessions";

const { authorizedFetch } = vi.hoisted(() => ({ authorizedFetch: vi.fn() }));

vi.mock("./client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authorizedFetch,
}));

function streamResponse(frames: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  }), { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

beforeEach(() => authorizedFetch.mockReset());
afterEach(() => vi.restoreAllMocks());

describe("session streaming reply transport", () => {
  it("posts content only and emits each SSE token before the durable done message", async () => {
    authorizedFetch.mockResolvedValue(streamResponse([
      'data: {"type":"token","token":"Variant "}\n\n',
      'data: {"type":"token","token":"hunt running."}\n\ndata: {"type":"done","run_id":null,"message":{"message_id":"assistant-1","role":"assistant","content":"Variant hunt running.","created_at":"2026-12-16T12:00:00Z","actions":[]}}\n\n',
    ]));
    const onToken = vi.fn();

    const result = await streamSessionMessage("session-1", "Research variants", {
      idempotencyKey: "message-request-1",
      onToken,
    });

    expect(onToken.mock.calls.map(([token]) => token)).toEqual(["Variant ", "hunt running."]);
    expect(result).toMatchObject({
      message_id: "assistant-1",
      role: "assistant",
      content: "Variant hunt running.",
      actions: [],
    });
    expect(authorizedFetch).toHaveBeenCalledWith("/sessions/session-1/messages", expect.objectContaining({
      method: "POST",
      headers: {
        Accept: "text/event-stream",
        "Content-Type": "application/json",
        "Idempotency-Key": "message-request-1",
      },
      body: JSON.stringify({ content: "Research variants" }),
      cache: "no-store",
    }));
  });

  it("surfaces HTTP failures instead of converting them into an empty reply", async () => {
    authorizedFetch.mockResolvedValue(new Response("stream unavailable", { status: 503 }));

    await expect(streamSessionMessage("session-1", "Research variants", {
      idempotencyKey: "message-request-1",
    })).rejects.toMatchObject({
      name: "ApiError",
      status: 503,
    });
  });

  it("rejects an incomplete stream that never confirms its final message", async () => {
    authorizedFetch.mockResolvedValue(streamResponse([
      'data: {"type":"token","token":"partial"}\n\n',
    ]));

    await expect(streamSessionMessage("session-1", "Research variants", {
      idempotencyKey: "message-request-1",
    })).rejects.toThrow("ended before completion");
  });

  it("rejects deltas that disagree with the durable final message", async () => {
    authorizedFetch.mockResolvedValue(streamResponse([
      'data: {"type":"token","token":"partial"}\n\n',
      'data: {"type":"done","run_id":null,"message":{"message_id":"assistant-1","role":"assistant","content":"different","actions":[]}}\n\n',
    ]));

    await expect(streamSessionMessage("session-1", "Research variants", {
      idempotencyKey: "message-request-1",
    })).rejects.toThrow("did not match its durable final message");
  });
});
