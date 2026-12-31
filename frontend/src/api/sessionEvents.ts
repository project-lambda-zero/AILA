import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { getTeamScopeSnapshot, subscribeTeamScope } from "./client";
import { useSseStream } from "./sse";
import type { SseMessage, SseStreamStatus } from "./sse";

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

/** The durable event envelope carried in a session stream's SSE data field. */
export interface SessionEventEnvelope {
  event_id: string;
  stream_id: string;
  sequence: number;
  event_type: string;
  payload: JsonObject;
  created_at: string;
}

export interface SessionEventJournalState {
  /** Accepted events in strictly ascending sequence order. */
  readonly events: readonly SessionEventEnvelope[];
  /** Sequence after which the next replay should start. */
  readonly cursor: number;
}

export type SessionEventJournalAction =
  | { type: "event"; event: SessionEventEnvelope }
  | { type: "resync"; after?: number };

export type SessionResyncReason = "slow_consumer" | "cursor_expired" | "replay_unavailable" | "invalid_event" | "sequence_gap" | "unknown";

export interface UseSessionEventsOptions {
  /** Null disables transport. An empty id is also treated as disabled. */
  sessionId: string | null;
  enabled?: boolean;
  /** Initial replay cursor; reconnects replace it with the latest received SSE id. */
  after?: number;
  /** Called only for events accepted by the monotonic journal. */
  onEvent?: (event: SessionEventEnvelope) => void;
  /** Called after a terminal server resync has cleared the journal and cursor. */
  onResync?: (reason?: SessionResyncReason) => void;
  /** Called after a transport reconnect opens with the last accepted cursor. */
  onReconnect?: () => void;
  /** Reports malformed envelopes or mismatched SSE ids and starts a fresh replay. */
  onInvalidEvent?: (error: Error) => void;
}

export interface UseSessionEventsResult extends SseStreamStatus {
  events: readonly SessionEventEnvelope[];
  cursor: number;
  /** Reopen a terminally closed stream from the last accepted cursor. */
  reconnect: () => void;
}

interface KeyedJournal {
  key: string | null;
  journal: SessionEventJournalState;
}

function invalid(detail: string): Error {
  return new Error(`Invalid session event: ${detail}`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === Object.prototype || prototype === null;
}

function isJsonValue(value: unknown, ancestors: WeakSet<object>): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object") return false;
  if (ancestors.has(value)) return false;
  if (!Array.isArray(value) && !isPlainObject(value)) return false;

  ancestors.add(value);
  try {
    const children = Array.isArray(value) ? value : Object.values(value);
    return children.every((child) => isJsonValue(child, ancestors));
  } finally {
    ancestors.delete(value);
  }
}

function requiredString(row: Record<string, unknown>, field: string): string {
  const value = row[field];
  if (typeof value !== "string" || value.length === 0) throw invalid(field);
  return value;
}

function checkedCursor(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw invalid("cursor");
  return value;
}

/** Parse and validate an envelope without trusting its statically decoded JSON type. */
export function parseSessionEventEnvelope(value: unknown): SessionEventEnvelope {
  if (!isPlainObject(value)) throw invalid("envelope must be an object");
  const sequence = value.sequence;
  if (typeof sequence !== "number" || !Number.isSafeInteger(sequence) || sequence <= 0) {
    throw invalid("sequence must be a positive safe integer");
  }
  if (!isPlainObject(value.payload) || !isJsonValue(value.payload, new WeakSet())) {
    throw invalid("payload must be a JSON object");
  }
  return {
    event_id: requiredString(value, "event_id"),
    stream_id: requiredString(value, "stream_id"),
    sequence,
    event_type: requiredString(value, "event_type"),
    payload: value.payload,
    created_at: requiredString(value, "created_at"),
  };
}

/**
 * Parse an SSE application message, binding its body sequence and stream to the
 * transport id and expected session stream. Resync frames are handled separately.
 */
export function parseSessionEventMessage(
  message: SseMessage,
  expectedStreamId: string,
): SessionEventEnvelope {
  if (message.event !== "message") throw invalid(`unexpected SSE event ${message.event}`);
  let decoded: unknown;
  try {
    decoded = JSON.parse(message.data) as unknown;
  } catch {
    throw invalid("data must be valid JSON");
  }
  const event = parseSessionEventEnvelope(decoded);
  if (event.stream_id !== expectedStreamId) throw invalid("stream_id does not match the session");
  if (message.lastEventId !== String(event.sequence)) throw invalid("SSE id does not match sequence");
  return event;
}

export function createSessionEventJournal(after = 0): SessionEventJournalState {
  return { events: [], cursor: checkedCursor(after) };
}

export const SESSION_EVENT_JOURNAL_LIMIT = 512;

/** At-least-once transport can replay a prefix: only strictly newer events are observable. */
export function sessionEventJournalReducer(
  state: SessionEventJournalState,
  action: SessionEventJournalAction,
  onAccept?: (event: SessionEventEnvelope) => void,
): SessionEventJournalState {
  if (action.type === "resync") return createSessionEventJournal(action.after ?? 0);
  if (action.event.sequence <= state.cursor) return state;
  if (action.event.sequence !== state.cursor + 1) {
    throw invalid(`sequence gap after ${state.cursor}: received ${action.event.sequence}`);
  }
  onAccept?.(action.event);
  return {
    events: [...state.events, action.event].slice(-SESSION_EVENT_JOURNAL_LIMIT),
    cursor: action.event.sequence,
  };
}

function resyncReason(data: string): SessionResyncReason {
  try {
    const value: unknown = JSON.parse(data);
    if (isPlainObject(value)) {
      if (value.reason === "slow_consumer" || value.reason === "cursor_expired" || value.reason === "replay_unavailable") {
        return value.reason;
      }
    }
  } catch {
    // A resync still requires a fresh replay when its optional reason is malformed.
  }
  return "unknown";
}

/** Authorized, replayable session events. Socket closure only reconnects transport. */
export function useSessionEvents(options: UseSessionEventsOptions): UseSessionEventsResult {
  const { sessionId, enabled = true, after = 0 } = options;
  checkedCursor(after);
  const active = enabled && sessionId !== null && sessionId.length > 0;
  const scopeGeneration = useSyncExternalStore(subscribeTeamScope, getTeamScopeSnapshot).generation;
  const streamKey = active ? JSON.stringify([sessionId, after, scopeGeneration]) : null;
  const expectedStreamId = active ? `session:${sessionId}` : null;
  const initialJournal = useMemo(() => createSessionEventJournal(after), [streamKey, after]);
  const [snapshot, setSnapshot] = useState<KeyedJournal>(() => ({ key: streamKey, journal: initialJournal }));
  const snapshotRef = useRef(snapshot);
  const callbacksRef = useRef(options);
  const recoveringRef = useRef(false);
  const [resyncGeneration, setResyncGeneration] = useState(0);
  const [retryGeneration, setRetryGeneration] = useState(0);

  useEffect(() => {
    callbacksRef.current = options;
  });

  useEffect(() => {
    const next = { key: streamKey, journal: createSessionEventJournal(after) };
    snapshotRef.current = next;
    recoveringRef.current = false;
    setSnapshot(next);
    setResyncGeneration(0);
    setRetryGeneration(0);
  }, [streamKey, after]);

  const reconnect = useCallback(() => setRetryGeneration((generation) => generation + 1), []);

  const path = useMemo(() => {
    if (!active || sessionId === null) return null;
    const query = new URLSearchParams();
    if (after > 0 || resyncGeneration > 0 || retryGeneration > 0) {
      const resumeAfter = resyncGeneration > 0
        ? 0
        : retryGeneration > 0 ? snapshotRef.current.journal.cursor : after;
      query.set("after", String(resumeAfter));
    }
    // Path generations reset the transport's private cursor without discarding
    // accepted live content for an explicit terminal-error retry.
    if (resyncGeneration > 0) query.set("resync", String(resyncGeneration));
    if (retryGeneration > 0) query.set("reconnect", String(retryGeneration));
    const suffix = query.size > 0 ? `?${query.toString()}` : "";
    return `/sessions/${encodeURIComponent(sessionId)}/events${suffix}`;
  }, [active, sessionId, after, resyncGeneration, retryGeneration]);

  const status = useSseStream({
    path,
    resumeParam: "after",
    onOpen: ({ reconnected }) => {
      if (reconnected) callbacksRef.current.onReconnect?.();
      recoveringRef.current = false;
    },
    onMessage: (message): boolean => {
      const current = snapshotRef.current;
      if (current.key !== streamKey || expectedStreamId === null) return false;
      if (recoveringRef.current) return false;

      if (message.event === "resync" || message.event === "error") {
        const reason = resyncReason(message.data);
        if (message.event === "error" && reason !== "replay_unavailable") {
          recoveringRef.current = true;
          callbacksRef.current.onInvalidEvent?.(invalid("unexpected SSE error frame"));
          callbacksRef.current.onResync?.("invalid_event");
        } else {
          recoveringRef.current = true;
          callbacksRef.current.onResync?.(reason);
        }
        const next = { key: streamKey, journal: sessionEventJournalReducer(current.journal, { type: "resync" }) };
        snapshotRef.current = next;
        setSnapshot(next);
        setResyncGeneration((generation) => generation + 1);
        return false;
      }

      let event: SessionEventEnvelope;
      try {
        event = parseSessionEventMessage(message, expectedStreamId);
      } catch (error) {
        recoveringRef.current = true;
        const failure = error instanceof Error ? error : invalid("unknown parse failure");
        callbacksRef.current.onInvalidEvent?.(failure);
        const next = { key: streamKey, journal: sessionEventJournalReducer(current.journal, { type: "resync" }) };
        snapshotRef.current = next;
        setSnapshot(next);
        setResyncGeneration((generation) => generation + 1);
        callbacksRef.current.onResync?.("invalid_event");
        return false;
      }
      let journal: SessionEventJournalState;
      try {
        journal = sessionEventJournalReducer(
          current.journal,
          { type: "event", event },
          (accepted) => callbacksRef.current.onEvent?.(accepted),
        );
      } catch (error) {
        recoveringRef.current = true;
        const failure = error instanceof Error ? error : invalid("sequence gap");
        callbacksRef.current.onInvalidEvent?.(failure);
        const next = { key: streamKey, journal: sessionEventJournalReducer(current.journal, { type: "resync" }) };
        snapshotRef.current = next;
        setSnapshot(next);
        setResyncGeneration((generation) => generation + 1);
        callbacksRef.current.onResync?.("sequence_gap");
        return false;
      }
      if (journal === current.journal) return false;
      const next = { key: streamKey, journal };
      snapshotRef.current = next;
      setSnapshot(next);
      return true;
    },
  });

  const journal = snapshot.key === streamKey ? snapshot.journal : initialJournal;
  return { ...status, events: journal.events, cursor: journal.cursor, reconnect };
}
