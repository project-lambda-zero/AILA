import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { clearTeamScope, setTeamScope, syncTeamScopeIdentity } from "./client";
import {
  createSessionEventJournal,
  parseSessionEventEnvelope,
  parseSessionEventMessage,
  sessionEventJournalReducer,
  useSessionEvents,
} from "./sessionEvents";
import type { SessionEventEnvelope, SessionEventJournalState } from "./sessionEvents";
import { SseParser } from "./sse";
import type { SseMessage } from "./sse";

function envelope(sequence: number): SessionEventEnvelope {
  return {
    event_id: `event-${sequence}`,
    stream_id: "session:session-1",
    sequence,
    event_type: "session.message.created",
    payload: { message: { sequence, complete: false } },
    created_at: "2026-12-23T00:00:00+00:00",
  };
}

function frame(event: SessionEventEnvelope): string {
  return `id: ${event.sequence}\ndata: ${JSON.stringify(event)}\n\n`;
}

function bytes(frameText: string): Uint8Array {
  return new TextEncoder().encode(frameText);
}

function openSseResponse(
  register: (controller: ReadableStreamDefaultController<Uint8Array>) => void,
): Response {
  return new Response(new ReadableStream<Uint8Array>({ start: register }), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function apply(
  sequences: readonly number[],
  onAccept?: (event: SessionEventEnvelope) => void,
): SessionEventJournalState {
  return sequences.reduce(
    (state, sequence) => sessionEventJournalReducer(state, { type: "event", event: envelope(sequence) }, onAccept),
    createSessionEventJournal(),
  );
}

afterEach(() => {
  clearTeamScope();
  syncTeamScopeIdentity(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("session event parsing", () => {
  it("parses a fragmented SSE frame and preserves the JSON payload boundary", () => {
    const wire = frame(envelope(1));
    const parser = new SseParser();
    const messages = [
      ...parser.feed(wire.slice(0, 9)),
      ...parser.feed(wire.slice(9, 41)),
      ...parser.feed(wire.slice(41)),
    ];

    expect(messages).toHaveLength(1);
    const event = parseSessionEventMessage(messages[0], "session:session-1");
    expect(event).toEqual(envelope(1));
    expect(event.payload.message).toEqual({ sequence: 1, complete: false });
  });

  it("rejects malformed envelopes, unsafe sequences, and non-JSON payloads", () => {
    expect(() => parseSessionEventEnvelope(null)).toThrow("Invalid session event");
    expect(() => parseSessionEventEnvelope({ ...envelope(1), sequence: 0 })).toThrow("sequence");
    expect(() => parseSessionEventEnvelope({ ...envelope(1), sequence: Number.MAX_SAFE_INTEGER + 1 })).toThrow("sequence");
    expect(() => parseSessionEventEnvelope({ ...envelope(1), event_id: "" })).toThrow("event_id");
    expect(() => parseSessionEventEnvelope({ ...envelope(1), stream_id: 4 })).toThrow("stream_id");
    expect(() => parseSessionEventEnvelope({ ...envelope(1), payload: [] })).toThrow("payload");
    expect(() => parseSessionEventEnvelope({ ...envelope(1), payload: { bad: Number.NaN } })).toThrow("payload");
    expect(() => parseSessionEventEnvelope({ ...envelope(1), payload: { bad: undefined } })).toThrow("payload");
  });

  it("rejects SSE ids and streams that do not match the envelope", () => {
    const message: SseMessage = { event: "message", data: JSON.stringify(envelope(2)), lastEventId: "1" };
    expect(() => parseSessionEventMessage(message, "session:session-1")).toThrow("SSE id");
    expect(() => parseSessionEventMessage(
      { ...message, lastEventId: "2" },
      "session:another-session",
    )).toThrow("stream_id");
  });
});

describe("sessionEventJournalReducer", () => {
  it("keeps accepted events ordered and advances the cursor", () => {
    const state = apply([1, 2, 3]);
    expect(state.events.map((event) => event.sequence)).toEqual([1, 2, 3]);
    expect(state.cursor).toBe(3);
  });

  it("suppresses duplicate and stale deliveries without changing state identity", () => {
    const state = apply([1, 2, 3, 4]);
    expect(sessionEventJournalReducer(state, { type: "event", event: envelope(4) })).toBe(state);
    expect(sessionEventJournalReducer(state, { type: "event", event: envelope(3) })).toBe(state);
    expect(state.events.map((event) => event.sequence)).toEqual([1, 2, 3, 4]);
    expect(state.cursor).toBe(4);
  });

  it("rejects raw sequence gaps and bounds retained replay events", () => {
    const state = apply([1]);
    expect(() => sessionEventJournalReducer(state, { type: "event", event: envelope(3) })).toThrow("sequence gap");
    expect(state.cursor).toBe(1);
    const projected: number[] = [];
    const bounded = apply(Array.from({ length: 600 }, (_, index) => index + 1), (event) => {
      projected.push(event.sequence);
    });
    expect(projected).toEqual(Array.from({ length: 600 }, (_, index) => index + 1));
    expect(new Set(projected).size).toBe(600);
    expect(bounded.events).toHaveLength(512);
    expect(bounded.events[0].sequence).toBe(89);
    expect(bounded.cursor).toBe(600);
  });

  it("honors an initial cursor and clears events and cursor on resync", () => {
    const resumed = createSessionEventJournal(7);
    expect(sessionEventJournalReducer(resumed, { type: "event", event: envelope(7) })).toBe(resumed);
    const withEvent = sessionEventJournalReducer(resumed, { type: "event", event: envelope(8) });
    expect(withEvent.cursor).toBe(8);

    const reset = sessionEventJournalReducer(withEvent, { type: "resync" });
    expect(reset).toEqual({ events: [], cursor: 0 });
    expect(() => createSessionEventJournal(-1)).toThrow("cursor");
  });
});

describe("useSessionEvents", () => {
  it("does not connect for a null or disabled session and uses the initial after cursor", async () => {
    const fetchMock = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    const { result, rerender, unmount } = renderHook(
      ({ sessionId, enabled }) => useSessionEvents({ sessionId, enabled, after: 4 }),
      { initialProps: { sessionId: null as string | null, enabled: false } },
    );

    expect(result.current).toMatchObject({ state: "closed", events: [], cursor: 4 });
    rerender({ sessionId: "session/1", enabled: false });
    expect(fetchMock).not.toHaveBeenCalled();

    rerender({ sessionId: "session/1", enabled: true });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.pathname).toContain("/sessions/session%2F1/events");
    expect(url.searchParams.get("after")).toBe("4");
    unmount();
  });

  it("resyncs invalid frames without advancing the replay cursor", async () => {
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const fetchMock = vi.fn<typeof fetch>(async () => openSseResponse((controller) => {
      streams.push(controller);
    }));
    vi.stubGlobal("fetch", fetchMock);
    const onEvent = vi.fn();
    const onInvalidEvent = vi.fn();
    const onResync = vi.fn();
    const { result, unmount } = renderHook(() => useSessionEvents({
      sessionId: "session-1",
      onEvent,
      onInvalidEvent,
      onResync,
    }));
    await waitFor(() => expect(streams).toHaveLength(1));

    act(() => {
      streams[0].enqueue(bytes(frame(envelope(1))));
      streams[0].enqueue(bytes("id: 2\ndata: {not-json}\n\n"));
      streams[0].enqueue(bytes(frame(envelope(3))));
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(onInvalidEvent).toHaveBeenCalledOnce();
    expect(onResync).toHaveBeenCalledWith("invalid_event");
    expect(result.current.cursor).toBe(0);
    const replayUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(replayUrl.searchParams.get("after")).toBe("0");
    expect(replayUrl.searchParams.get("after")).not.toBe("2");

    await waitFor(() => expect(streams).toHaveLength(2));
    act(() => {
      streams[1].enqueue(bytes(frame(envelope(1)) + frame(envelope(2)) + frame(envelope(3))));
    });
    await waitFor(() => expect(result.current.cursor).toBe(3));
    expect(result.current.events.map((event) => event.sequence)).toEqual([1, 2, 3]);
    expect(onEvent.mock.calls.map(([event]) => (event as SessionEventEnvelope).sequence)).toEqual([1, 1, 2, 3]);
    unmount();
  });

  it("replays from the last accepted state after a raw sequence gap", async () => {
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const fetchMock = vi.fn<typeof fetch>(async () => openSseResponse((controller) => {
      streams.push(controller);
    }));
    vi.stubGlobal("fetch", fetchMock);
    const onResync = vi.fn();
    const { result, unmount } = renderHook(() => useSessionEvents({
      sessionId: "session-1",
      onResync,
    }));
    await waitFor(() => expect(streams).toHaveLength(1));
    act(() => {
      streams[0].enqueue(bytes(frame(envelope(1)) + frame(envelope(3))));
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(onResync).toHaveBeenCalledWith("sequence_gap");
    expect(result.current.cursor).toBe(0);
    await waitFor(() => expect(streams).toHaveLength(2));
    act(() => {
      streams[1].enqueue(bytes(frame(envelope(1)) + frame(envelope(2)) + frame(envelope(3))));
    });
    await waitFor(() => expect(result.current.events.map((event) => event.sequence)).toEqual([1, 2, 3]));
    unmount();
  });

  it("resumes reconnects with Last-Event-ID semantics and suppresses replayed events", async () => {
    let first!: ReadableStreamDefaultController<Uint8Array>;
    let second!: ReadableStreamDefaultController<Uint8Array>;
    const fetchMock = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => openSseResponse((controller) => {
        first = controller;
      }))
      .mockImplementationOnce(async () => openSseResponse((controller) => {
        second = controller;
      }));
    vi.stubGlobal("fetch", fetchMock);
    const onEvent = vi.fn();
    const onResync = vi.fn();
    const { result, unmount } = renderHook(() => useSessionEvents({
      sessionId: "session-1",
      onEvent,
      onResync,
    }));
    await waitFor(() => expect(first).toBeDefined());

    act(() => {
      first.enqueue(bytes(frame(envelope(1))));
    });
    await waitFor(() => expect(result.current.cursor).toBe(1));
    act(() => {
      first.close();
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), { timeout: 2_500 });
    const reconnectUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(reconnectUrl.searchParams.get("after")).toBe("1");
    await waitFor(() => expect(second).toBeDefined());
    act(() => {
      second.enqueue(bytes(frame(envelope(1)) + frame(envelope(2))));
    });

    await waitFor(() => expect(result.current.cursor).toBe(2));
    expect(result.current.events.map((event) => event.sequence)).toEqual([1, 2]);
    expect(onEvent.mock.calls.map(([event]) => (event as SessionEventEnvelope).sequence)).toEqual([1, 2]);
    expect(onResync).not.toHaveBeenCalled();
    unmount();
  });

  it("clears the journal and restarts from zero after cursor expiry", async () => {
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const fetchMock = vi.fn<typeof fetch>(async () => openSseResponse((controller) => {
      streams.push(controller);
    }));
    vi.stubGlobal("fetch", fetchMock);
    const onEvent = vi.fn();
    const onResync = vi.fn();
    const { result, unmount } = renderHook(() => useSessionEvents({
      sessionId: "session-1",
      after: 4,
      onEvent,
      onResync,
    }));
    await waitFor(() => expect(streams).toHaveLength(1));

    act(() => {
      streams[0].enqueue(bytes(frame(envelope(5))));
    });
    await waitFor(() => expect(result.current.cursor).toBe(5));
    act(() => {
      streams[0].enqueue(bytes('event: resync\ndata: {"reason":"cursor_expired"}\n\n'));
    });

    await waitFor(() => expect(onResync).toHaveBeenCalledWith("cursor_expired"));
    expect(result.current.events).toEqual([]);
    expect(result.current.cursor).toBe(0);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const resyncUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(resyncUrl.searchParams.get("after")).toBe("0");
    expect(resyncUrl.searchParams.get("resync")).toBe("1");

    await waitFor(() => expect(streams).toHaveLength(2));
    act(() => {
      streams[1].enqueue(bytes(frame(envelope(1))));
    });
    await waitFor(() => expect(result.current.cursor).toBe(1));
    expect(result.current.events.map((event) => event.sequence)).toEqual([1]);
    expect(onEvent.mock.calls.map(([event]) => (event as SessionEventEnvelope).sequence)).toEqual([5, 1]);
    unmount();
  });

  it("clears assistant and tool content immediately when team scope changes", async () => {
    syncTeamScopeIdentity({ id: "user-1", role: "member", team_id: null });
    setTeamScope("team-a");
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const fetchMock = vi.fn<typeof fetch>(async () => openSseResponse((controller) => {
      streams.push(controller);
    }));
    vi.stubGlobal("fetch", fetchMock);
    const onEvent = vi.fn();
    const { result, unmount } = renderHook(() => useSessionEvents({
      sessionId: "session-1",
      onEvent,
    }));
    await waitFor(() => expect(streams).toHaveLength(1));
    const oldAssistant: SessionEventEnvelope = {
      ...envelope(1),
      event_type: "assistant.content",
      payload: { content: "old-team assistant" },
    };
    act(() => {
      streams[0].enqueue(bytes(frame(oldAssistant)));
    });
    await waitFor(() => expect(result.current.cursor).toBe(1));

    act(() => {
      setTeamScope("team-b");
    });
    expect(result.current.events).toEqual([]);
    expect(result.current.cursor).toBe(0);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("X-AILA-Team-ID")).toBe("team-a");
    expect(new Headers(fetchMock.mock.calls[1]?.[1]?.headers).get("X-AILA-Team-ID")).toBe("team-b");
    await waitFor(() => expect(streams).toHaveLength(2));

    act(() => {
      streams[0].enqueue(bytes(frame({
        ...envelope(2),
        event_type: "tool.output",
        payload: { content: "old-team tool output" },
      })));
    });
    const newAssistant: SessionEventEnvelope = {
      ...envelope(1),
      payload: { content: "new-team assistant" },
    };
    act(() => {
      streams[1].enqueue(bytes(frame(newAssistant)));
    });

    await waitFor(() => expect(result.current.events).toEqual([newAssistant]));
    expect(JSON.stringify(result.current.events)).not.toContain("old-team");
    expect(onEvent).toHaveBeenCalledTimes(2);
    expect(onEvent.mock.calls[1]?.[0]).toEqual(newAssistant);
    unmount();
  });
});
