/**
 * The shell's single subscription to GET /events/stream.
 *
 * Mounted once (App.tsx) for an authenticated session. Keeps a bounded ring
 * buffer of received platform events plus the connection state, exposed via
 * {@link useLiveEvents}; pages read it instead of opening a second socket
 * (the endpoint is rate limited to 10 connects per user per minute).
 *
 * `investigation.status_changed` events invalidate that module's investigation
 * list caches and the affected detail query. After a reconnect every
 * investigation cache is invalidated, because events emitted while the stream
 * was down are not replayed.
 *
 * Forensics keys carry the project id (`["forensics", projectId, ...]`) and the
 * investigation event does not, so forensics invalidation matches on key
 * shape instead of a fixed prefix. `project.status_changed` events refresh the
 * project detail and the rail list.
 */

import { createContext, useContext, useEffect, useMemo, useRef, useState, type JSX, type ReactNode } from "react";

import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { useTeamScope } from "./admin";
import {
  getTeamScopeSnapshot,
  isTeamScopeGenerationCurrent,
  subscribeTeamScope,
} from "./client";
import { asRecord, readStr } from "./parse";
import { useSseStream, type SseConnectionState, type SseMessage } from "./sse";

export const INVESTIGATION_STATUS_CHANGED = "investigation.status_changed";

/** Ring buffer capacity for the live feed. */
const LIVE_EVENT_CAPACITY = 200;

/** Modules whose investigations use the `[module, "investigations"]` key layout. */
const GENERIC_INVESTIGATION_MODULES = ["vr", "malware"] as const;
type GenericInvestigationModule = (typeof GENERIC_INVESTIGATION_MODULES)[number];

/** Modules whose investigations push status changes over the stream. */
const LIVE_INVESTIGATION_MODULES = [...GENERIC_INVESTIGATION_MODULES, "forensics"] as const;
type LiveInvestigationModule = (typeof LIVE_INVESTIGATION_MODULES)[number];

export const PROJECT_STATUS_CHANGED = "project.status_changed";
export const SESSION_CHANGED = "session.changed";
export const SESSION_MESSAGE_CHANGED = "session.message_changed";

export interface SessionChange {
  sessionId: string;
  change: string;
  messageId: string | null;
}

export interface InvestigationStatusChange {
  module: LiveInvestigationModule;
  investigationId: string;
  status: string;
  previousStatus: string | null;
}

/** A forensics project status change (the only module that pushes them). */
export interface ProjectStatusChange {
  module: "forensics";
  projectId: string;
  status: string;
  previousStatus: string | null;
}

export interface LiveEvent {
  /** Monotonic per-session sequence, stable React key. */
  seq: number;
  /** SSE event type (e.g. "investigation.status_changed", "notification"). */
  type: string;
  /** Server timestamp when present, else the local receive time (ISO). */
  timestamp: string;
  /** Set for investigation.status_changed frames. */
  investigation: InvestigationStatusChange | null;
  /** Set for project.status_changed frames. */
  project: ProjectStatusChange | null;
  /** Set for session.changed and session.message_changed frames. */
  session: SessionChange | null;
  /** Structured payload parsed once at ingestion for memoized feed rows. */
  structuredValue: Record<string, unknown> | null;
  /** One-line rendering of the payload for the feed. */
  summary: string;
}

export interface LiveEventsValue {
  events: LiveEvent[];
  state: SseConnectionState;
  error: string | null;
  /** Number of successful re-opens after the first connection. */
  reconnects: number;
}

const LiveEventsContext = createContext<LiveEventsValue | null>(null);

function isLiveModule(v: string): v is LiveInvestigationModule {
  return (LIVE_INVESTIGATION_MODULES as readonly string[]).includes(v);
}

function parseLiveEvent(msg: SseMessage, seq: number): LiveEvent {
  let raw: unknown = null;
  try {
    raw = JSON.parse(msg.data);
  } catch {
    raw = null;
  }
  const envelope = asRecord(raw);
  const data = envelope ? asRecord(envelope.data) : null;
  const timestamp = (envelope && readStr(envelope, "timestamp")) ?? new Date().toISOString();

  let investigation: InvestigationStatusChange | null = null;
  if (msg.event === INVESTIGATION_STATUS_CHANGED && data) {
    const module = readStr(data, "module");
    const investigationId = readStr(data, "investigation_id");
    const status = readStr(data, "status");
    if (module !== null && isLiveModule(module) && investigationId !== null && status !== null) {
      investigation = { module, investigationId, status, previousStatus: readStr(data, "previous_status") };
    }
  }
  let project: ProjectStatusChange | null = null;
  if (msg.event === PROJECT_STATUS_CHANGED && data) {
    const module = readStr(data, "module");
    const projectId = readStr(data, "project_id");
    const status = readStr(data, "status");
    if (module === "forensics" && projectId !== null && status !== null) {
      project = { module, projectId, status, previousStatus: readStr(data, "previous_status") };
    }
  }
  let session: SessionChange | null = null;
  if ((msg.event === SESSION_CHANGED || msg.event === SESSION_MESSAGE_CHANGED) && data) {
    const sessionId = readStr(data, "session_id");
    const change = readStr(data, "change");
    if (sessionId !== null && change !== null) {
      session = { sessionId, change, messageId: readStr(data, "message_id") };
    }
  }
  const summary = investigation
    ? `${investigation.module} ${investigation.investigationId.slice(0, 8)}: ${investigation.previousStatus ?? "new"} → ${investigation.status}`
    : project
      ? `${project.module} ${project.projectId.slice(0, 8)}: ${project.previousStatus ?? "new"} → ${project.status}`
      : session
        ? `session ${session.sessionId.slice(0, 8)}: ${session.change}`
        : data
          ? JSON.stringify(data)
          : msg.data;
  return { seq, type: msg.event, timestamp, investigation, project, session, structuredValue: data, summary };
}

function invalidateInvestigationLists(qc: QueryClient, module: GenericInvestigationModule): void {
  const endpoint = `/${module}/investigations`;
  void qc.invalidateQueries({ queryKey: [module, "investigations"] });
  // DataPage keys are `["datapage", endpoint, page]` and the endpoint carries the
  // active server-filter query string, so match on the path before `?`.
  void qc.invalidateQueries({
    predicate: (q) =>
      q.queryKey[0] === "datapage" && typeof q.queryKey[1] === "string" && q.queryKey[1].split("?")[0] === endpoint,
  });
  void qc.invalidateQueries({ queryKey: ["target-investigations", endpoint] });
}

/**
 * Stream events are collected for this window before one invalidation pass, so
 * a burst of status events costs one refetch per key instead of one per event.
 */
const INVALIDATION_WINDOW_MS = 300;

/** Invalidations queued by stream events until the current window flushes. */
interface PendingInvalidations {
  timer: number | undefined;
  /** Changed investigation ids per generic module (detail keys are per id). */
  generic: Map<GenericInvestigationModule, Set<string>>;
  forensicsInvestigations: Set<string>;
  forensicsProjects: Set<string>;
  sessionMessages: Set<string>;
  sessionDetails: Set<string>;
  sessionLists: boolean;
}

/**
 * Forensics keys are `["forensics", projectId, ...]`. An investigation event
 * carries no project id, so it matches every project's investigation keys.
 */
function invalidateForensicsInvestigations(qc: QueryClient, investigationIds: ReadonlySet<string>): void {
  void qc.invalidateQueries({
    predicate: (q) =>
      q.queryKey[0] === "forensics" &&
      (q.queryKey[2] === "investigations" ||
        (q.queryKey[2] === "investigation" &&
          typeof q.queryKey[3] === "string" &&
          investigationIds.has(q.queryKey[3]))),
  });
}

/** Project keys for the changed projects plus the project list and rail. */
function invalidateForensicsProjects(qc: QueryClient, projectIds: ReadonlySet<string>): void {
  void qc.invalidateQueries({
    predicate: (q) =>
      q.queryKey[0] === "forensics" &&
      (q.queryKey[1] === "projects" || (typeof q.queryKey[1] === "string" && projectIds.has(q.queryKey[1]))),
  });
}

function flushInvalidations(qc: QueryClient, batch: PendingInvalidations): void {
  for (const [module, ids] of batch.generic) {
    invalidateInvestigationLists(qc, module);
    for (const id of ids) void qc.invalidateQueries({ queryKey: [module, "investigation", id] });
  }
  if (batch.forensicsInvestigations.size > 0) invalidateForensicsInvestigations(qc, batch.forensicsInvestigations);
  if (batch.forensicsProjects.size > 0) invalidateForensicsProjects(qc, batch.forensicsProjects);
  for (const sessionId of batch.sessionMessages) {
    void qc.invalidateQueries({ queryKey: ["sessions", sessionId, "messages"], exact: true });
    void qc.invalidateQueries({ queryKey: ["sessions", sessionId, "message-history"], exact: true });
  }
  for (const sessionId of batch.sessionDetails) {
    void qc.invalidateQueries({ queryKey: ["sessions", sessionId, "detail"], exact: true });
  }
  if (batch.sessionLists) {
    void qc.invalidateQueries({ queryKey: ["sessions", "active"], exact: true });
    void qc.invalidateQueries({ queryKey: ["sessions", "archived"], exact: true });
  }
}

function isScopeBoundQuery(query: { queryKey: readonly unknown[] }): boolean {
  return !(query.queryKey[0] === "me" && query.queryKey[1] === "team-scopes");
}

export function LiveEventsProvider({ children }: { children: ReactNode }): JSX.Element {
  const qc = useQueryClient();
  const teamScope = useTeamScope();
  const [events, setEvents] = useState<LiveEvent[]>([]);
  const [reconnects, setReconnects] = useState(0);
  const seq = useRef(0);
  const pending = useRef<PendingInvalidations>({
    timer: undefined,
    generic: new Map(),
    forensicsInvestigations: new Set(),
    forensicsProjects: new Set(),
    sessionMessages: new Set(),
    sessionDetails: new Set(),
    sessionLists: false,
  });

  // The first queued invalidation opens the window; later events in it join the
  // same batch. The batch is swapped out before flushing so nothing is lost.
  const scheduleFlush = (): void => {
    if (pending.current.timer !== undefined) return;
    pending.current.timer = window.setTimeout(() => {
      const batch = pending.current;
      pending.current = {
        timer: undefined,
        generic: new Map(),
        forensicsInvestigations: new Set(),
        forensicsProjects: new Set(),
        sessionMessages: new Set(),
        sessionDetails: new Set(),
        sessionLists: false,
      };
      flushInvalidations(qc, batch);
    }, INVALIDATION_WINDOW_MS);
  };

  useEffect(() => {
    const resetScope = (): void => {
      const generation = getTeamScopeSnapshot().generation;
      window.clearTimeout(pending.current.timer);
      pending.current = {
        timer: undefined,
        generic: new Map(),
        forensicsInvestigations: new Set(),
        forensicsProjects: new Set(),
        sessionMessages: new Set(),
        sessionDetails: new Set(),
        sessionLists: false,
      };
      seq.current = 0;
      setEvents([]);
      setReconnects(0);

      // Cancellation prevents late fetch resolutions from writing; reset removes
      // the old data and starts active observers again under the new generation.
      void qc.cancelQueries({ predicate: isScopeBoundQuery }).then(() => {
        if (!isTeamScopeGenerationCurrent(generation)) return;
        return qc.resetQueries({ predicate: isScopeBoundQuery });
      });
    };
    const unsubscribe = subscribeTeamScope(resetScope);
    return () => {
      unsubscribe();
      window.clearTimeout(pending.current.timer);
    };
  }, [qc]);

  const stream = useSseStream({
    path: teamScope.hasUsableScope ? "/events/stream" : null,
    teamId: teamScope.hasUsableScope ? teamScope.teamId : undefined,
    onOpen: ({ reconnected }) => {
      if (!reconnected) return;
      setReconnects((n) => n + 1);
      for (const module of GENERIC_INVESTIGATION_MODULES) {
        invalidateInvestigationLists(qc, module);
        void qc.invalidateQueries({ queryKey: [module, "investigation"] });
      }
      void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === "forensics" });
      void qc.invalidateQueries({ queryKey: ["sessions"] });
    },
    onMessage: (msg) => {
      seq.current += 1;
      const evt = parseLiveEvent(msg, seq.current);
      setEvents((prev) => {
        const next = prev.length >= LIVE_EVENT_CAPACITY ? prev.slice(prev.length - LIVE_EVENT_CAPACITY + 1) : prev.slice();
        next.push(evt);
        return next;
      });
      const change = evt.investigation;
      if (change) {
        const batch = pending.current;
        if (change.module === "forensics") {
          batch.forensicsInvestigations.add(change.investigationId);
        } else {
          const ids = batch.generic.get(change.module) ?? new Set<string>();
          ids.add(change.investigationId);
          batch.generic.set(change.module, ids);
        }
        scheduleFlush();
      }
      if (evt.project) {
        pending.current.forensicsProjects.add(evt.project.projectId);
        scheduleFlush();
      }
      if (evt.session) {
        pending.current.sessionLists = true;
        if (evt.type === SESSION_MESSAGE_CHANGED) {
          pending.current.sessionMessages.add(evt.session.sessionId);
        } else {
          pending.current.sessionDetails.add(evt.session.sessionId);
        }
        scheduleFlush();
      }
    },
  });

  const { state, error } = stream;
  const value = useMemo<LiveEventsValue>(
    () => ({ events, state, error, reconnects }),
    [events, state, error, reconnects],
  );
  return <LiveEventsContext.Provider value={value}>{children}</LiveEventsContext.Provider>;
}

export function useLiveEvents(): LiveEventsValue {
  const value = useContext(LiveEventsContext);
  if (!value) throw new Error("useLiveEvents must be used inside <LiveEventsProvider>");
  return value;
}
