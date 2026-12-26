/**
 * Ops War Room (#212) -- one admin view of what the platform is doing now.
 *
 *   - vitals: task queue depth by status (GET /tasks/queue-depth), the
 *     dead-letter count (GET /admin/tasks/dead-letter), and the state of the
 *     shell's /events/stream connection;
 *   - active runs: running tasks (GET /tasks?status=running) and running VR /
 *     malware investigations (list endpoints filtered by status=running); a
 *     row opens the existing task queue or X-Ray window;
 *   - live feed: the LiveEventsProvider ring buffer with per-type filter chips.
 *
 * The feed reads the provider's single stream; this page never opens its own
 * /events/stream socket. The running-investigation queries live under the
 * ["vr" | "malware", "investigations", ...] prefixes, so a pushed
 * investigation.status_changed event refreshes them immediately.
 */

import { useQuery } from "@tanstack/react-query";
import type { CSSProperties, JSX, ReactNode } from "react";
import { useMemo, useState } from "react";

import { useAuth } from "../../api/auth";
import { apiFetch } from "../../api/client";
import { useLiveEvents, type LiveEvent } from "../../api/liveEvents";
import { asRecord, readNum, readRecordArray, readStr } from "../../api/parse";
import type { SseConnectionState } from "../../api/sse";
import type { PageOpenerProps, WindowChromeProps } from "../contract";
import { Panel, QueryState } from "../ui";
import { ConsoleWindow } from "../window";
import StructuredValue from "./StructuredValue";

/* ------------------------------- data ------------------------------------ */

const POLL_MS = 10_000;

interface RunningTask {
  taskId: string;
  track: string;
  fnPath: string;
  startedAt: string | null;
  heartbeatAt: string | null;
}

interface RunningInvestigation {
  module: "vr" | "malware";
  id: string;
  title: string;
  startedAt: string | null;
}

function parseRunningTasks(raw: unknown): RunningTask[] {
  const o = asRecord(raw);
  if (!o) throw new Error("Unexpected /tasks response shape");
  return readRecordArray(o, "tasks").flatMap((t) => {
    const taskId = readStr(t, "task_id");
    if (taskId === null) return [];
    return [{
      taskId,
      track: readStr(t, "track") ?? "",
      fnPath: readStr(t, "fn_path") ?? "",
      startedAt: readStr(t, "started_at"),
      heartbeatAt: readStr(t, "heartbeat_at"),
    }];
  });
}

function parseRunningInvestigations(module: "vr" | "malware", raw: unknown): RunningInvestigation[] {
  if (!Array.isArray(raw)) throw new Error(`Unexpected /${module}/investigations response shape`);
  return raw.flatMap((row) => {
    const r = asRecord(row);
    const id = r ? readStr(r, "id") : null;
    if (!r || id === null) return [];
    return [{ module, id, title: readStr(r, "title") ?? id, startedAt: readStr(r, "started_at") }];
  });
}

function parseQueueDepth(raw: unknown): [string, number][] {
  const o = asRecord(raw);
  if (!o) throw new Error("Unexpected /tasks/queue-depth response shape");
  return Object.keys(o).flatMap((k) => {
    const n = readNum(o, k);
    return n === null ? [] : [[k, n] as [string, number]];
  });
}

function useRunningInvestigations(module: "vr" | "malware") {
  return useQuery({
    queryKey: [module, "investigations", "ops-war-room-running"],
    queryFn: async () =>
      parseRunningInvestigations(module, await apiFetch<unknown>(`/${module}/investigations?status=running&limit=100`)),
    refetchInterval: POLL_MS,
  });
}

/* ------------------------------ styling ---------------------------------- */

const pageBody: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--space-4)",
  padding: "var(--space-4)",
  overflow: "auto",
  height: "100%",
  minWidth: 0,
};

const vitalsGrid: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 14rem), 1fr))",
  gap: "var(--space-4)",
  minWidth: 0,
};

const mutedCss: CSSProperties = {
  fontSize: "var(--text-meta)",
  lineHeight: "var(--line-height-body)",
  color: "var(--text-muted)",
  overflowWrap: "anywhere",
};

const operationalCss: CSSProperties = {
  fontSize: "var(--text-body)",
  lineHeight: "var(--line-height-body)",
  color: "var(--text-primary)",
  overflowWrap: "anywhere",
};

const runGrid: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 18rem), 1fr))",
  gap: "var(--space-4)",
  minWidth: 0,
};

const runColumnCss: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--space-2)",
  minWidth: 0,
};

const runHeadingCss: CSSProperties = {
  margin: 0,
  fontSize: "var(--text-section)",
  lineHeight: "var(--line-height-heading)",
  color: "var(--text-primary)",
};

const runListCss: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--space-2)",
  minWidth: 0,
};

const rowButtonCss: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 8rem), 1fr))",
  gap: "var(--space-2)",
  alignItems: "center",
  minHeight: "var(--control-h)",
  width: "100%",
  minWidth: 0,
  padding: "var(--space-2) var(--space-3)",
  border: "1px solid var(--border-soft)",
  borderRadius: "var(--radius-sm)",
  background: "transparent",
  color: "var(--text-primary)",
  fontSize: "var(--text-body)",
  lineHeight: "var(--line-height-body)",
  textAlign: "left",
  cursor: "pointer",
};

const filterRowCss: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: "var(--space-2)",
  margin: 0,
  padding: 0,
  border: 0,
  minWidth: 0,
};

const filterLegendCss: CSSProperties = {
  width: "100%",
  marginBottom: "var(--space-2)",
  padding: 0,
  color: "var(--text-muted)",
  fontSize: "var(--text-body)",
  fontWeight: "var(--weight-semibold)",
};

const eventListCss: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--space-3)",
  margin: 0,
  padding: 0,
  listStyle: "none",
  minWidth: 0,
};

const eventItemCss: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--space-2)",
  padding: "var(--space-3) 0",
  borderTop: "1px solid var(--border-soft)",
  minWidth: 0,
};

const eventHeaderCss: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  alignItems: "baseline",
  gap: "var(--space-2) var(--space-3)",
  minWidth: 0,
};

const eventTypeCss: CSSProperties = {
  color: "var(--accent)",
  fontSize: "var(--text-body)",
  fontWeight: "var(--weight-semibold)",
  overflowWrap: "anywhere",
};

const STATE_COLOR = {
  open: "var(--status-ok)",
  connecting: "var(--status-warn)",
  reconnecting: "var(--status-warn)",
  closed: "var(--status-signal)",
} satisfies Record<SseConnectionState, string>;

function chipCss(active: boolean): CSSProperties {
  return {
    minHeight: "var(--control-h)",
    padding: "var(--space-1) var(--space-3)",
    fontSize: "var(--text-body)",
    lineHeight: "var(--line-height-body)",
    border: `1px solid ${active ? "var(--accent)" : "var(--border-soft)"}`,
    borderRadius: "var(--radius-sm)",
    background: active ? "var(--surface-hover)" : "transparent",
    color: active ? "var(--accent)" : "var(--text-primary)",
    cursor: "pointer",
  };
}

function since(iso: string | null): string {
  if (!iso) return "\u2014";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "\u2014";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

function errorLine(err: unknown): string {
  return err instanceof Error ? err.message : "request failed";
}

function eventTime(iso: string): string {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? iso : parsed.toLocaleString();
}

/** LiveEvent retains a compact summary for non-investigation events. Parse it
 * back into the structured payload instead of presenting that JSON as prose. */
function eventValue(event: LiveEvent): unknown {
  if (event.investigation) {
    return {
      Module: event.investigation.module,
      "Investigation ID": event.investigation.investigationId,
      "Previous status": event.investigation.previousStatus ?? "new",
      Status: event.investigation.status,
    };
  }
  try {
    return JSON.parse(event.summary) as unknown;
  } catch {
    return event.summary;
  }
}

/* ------------------------------- page ------------------------------------ */

export default function OpsWarRoom(props: WindowChromeProps & PageOpenerProps): JSX.Element {
  const { windowId, title, isFullscreen, isFocused, onFocus, onBack, onMinimize, onToggleFullscreen } = props;
  const isAdmin = useAuth((s) => s.user?.role === "admin");
  return (
    <ConsoleWindow
      id={windowId}
      kind="page"
      title={title}
      isFullscreen={isFullscreen}
      isFocused={isFocused}
      onFocus={onFocus}
      onClose={onBack}
      onMinimize={onMinimize}
      onToggleFullscreen={onToggleFullscreen}
    >
      {isAdmin ? (
        <WarRoomBody onOpenPage={props.onOpenPage} />
      ) : (
        <main style={pageBody}>
          <Panel title="Operations war room">
            <p style={operationalCss}>The operations war room is available to admins only.</p>
          </Panel>
        </main>
      )}
    </ConsoleWindow>
  );
}

function WarRoomBody({ onOpenPage }: { onOpenPage: PageOpenerProps["onOpenPage"] }): JSX.Element {
  const live = useLiveEvents();

  const queueDepth = useQuery({
    queryKey: ["ops-war-room", "queue-depth"],
    queryFn: async () => parseQueueDepth(await apiFetch<unknown>("/tasks/queue-depth")),
    refetchInterval: POLL_MS,
  });
  const deadLetter = useQuery({
    queryKey: ["ops-war-room", "dead-letter-count"],
    queryFn: async () => {
      const rows = await apiFetch<unknown>("/admin/tasks/dead-letter");
      if (!Array.isArray(rows)) throw new Error("Unexpected dead-letter response shape");
      return rows.length;
    },
    refetchInterval: POLL_MS,
  });
  const tasks = useQuery({
    queryKey: ["ops-war-room", "running-tasks"],
    queryFn: async () => parseRunningTasks(await apiFetch<unknown>("/tasks?status=running&limit=100")),
    refetchInterval: POLL_MS,
  });
  const vrRunning = useRunningInvestigations("vr");
  const malwareRunning = useRunningInvestigations("malware");

  return (
    <main style={pageBody}>
      <Panel title="Vitals" status={`Event stream: ${live.state}`}>
        <div style={vitalsGrid}>
          <Vital label="Event stream">
            <span style={{ ...operationalCss, color: STATE_COLOR[live.state] }}>{live.state}</span>
            {live.reconnects > 0 ? <span style={mutedCss}>{` · ${live.reconnects} reconnects`}</span> : null}
            {live.error ? <span style={{ ...operationalCss, color: "var(--status-signal)" }}>{` · ${live.error}`}</span> : null}
          </Vital>
          <Vital label="Dead-letter tasks">
            <QueryState
              loading={deadLetter.isPending}
              error={deadLetter.isError ? deadLetter.error : null}
              empty={deadLetter.data === undefined}
              emptyTitle="No dead-letter count"
              emptyText="The endpoint returned no count."
              onRetry={() => void deadLetter.refetch()}
            >
              <button
                className="ui-button"
                type="button"
                onClick={() => onOpenPage?.("admin", "dead-letter", "Dead letter")}
                style={{ ...chipCss((deadLetter.data ?? 0) > 0), color: (deadLetter.data ?? 0) > 0 ? "var(--status-signal)" : "var(--text-primary)" }}
                aria-label={`Open dead-letter tasks (${deadLetter.data ?? 0})`}
              >
                {deadLetter.data ?? "\u2014"}
              </button>
            </QueryState>
          </Vital>
          <Vital label="Queue depth">
            <QueryState
              loading={queueDepth.isPending}
              error={queueDepth.isError ? queueDepth.error : null}
              empty={!queueDepth.data || queueDepth.data.length === 0}
              emptyTitle="No queue metrics"
              emptyText="The queue-depth endpoint returned no statuses."
              onRetry={() => void queueDepth.refetch()}
            >
              <span style={{ display: "inline-flex", gap: "var(--space-3)", flexWrap: "wrap", ...operationalCss }}>
                {(queueDepth.data ?? []).map(([status, n]) => (
                  <span key={status}>
                    <span style={{ ...operationalCss, color: "var(--text-muted)" }}>{status}</span> {n}
                  </span>
                ))}
              </span>
            </QueryState>
          </Vital>
        </div>
      </Panel>

      <Panel title="Active runs">
        <div style={runGrid}>
          <RunColumn
            label="Tasks"
            pending={tasks.isPending}
            error={tasks.isError ? errorLine(tasks.error) : null}
            onRetry={() => void tasks.refetch()}
            rows={(tasks.data ?? []).map((t) => ({
              key: t.taskId,
              tag: t.track || "Task",
              label: t.fnPath || t.taskId,
              meta: `${since(t.startedAt)} · heartbeat ${since(t.heartbeatAt)}`,
              onOpen: () => onOpenPage?.("admin", "task-queue", "Task queue", t.taskId),
            }))}
          />
          <RunColumn
            label="Investigations"
            pending={vrRunning.isPending || malwareRunning.isPending}
            error={[vrRunning, malwareRunning].flatMap((query) => (query.isError ? [errorLine(query.error)] : [])).join("; ") || null}
            onRetry={() => {
              void vrRunning.refetch();
              void malwareRunning.refetch();
            }}
            rows={[...(vrRunning.data ?? []), ...(malwareRunning.data ?? [])].map((inv) => ({
              key: `${inv.module}:${inv.id}`,
              tag: inv.module === "vr" ? "VR" : "Malware",
              label: inv.title,
              meta: since(inv.startedAt),
              onOpen: () => onOpenPage?.(inv.module, "xray", "X-Ray", inv.id),
            }))}
          />
        </div>
      </Panel>

      <LiveFeed events={live.events} />
    </main>
  );
}

function Vital({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)", minWidth: 0, ...operationalCss }}>
      <span style={{ ...operationalCss, color: "var(--text-muted)", fontWeight: "var(--weight-semibold)" }}>{label}</span>
      <div style={{ minWidth: 0 }}>{children}</div>
    </div>
  );
}

interface RunRow {
  key: string;
  tag: string;
  label: string;
  meta: string;
  onOpen: () => void;
}

function RunColumn({
  label,
  pending,
  error,
  rows,
  onRetry,
}: {
  label: string;
  pending: boolean;
  error: string | null;
  rows: RunRow[];
  onRetry: () => void;
}): JSX.Element {
  return (
    <section style={runColumnCss} aria-label={`${label} active runs`}>
      <h3 style={runHeadingCss}>{`${label} (${rows.length})`}</h3>
      <QueryState
        loading={pending}
        error={error}
        empty={rows.length === 0}
        emptyTitle={`No running ${label.toLowerCase()}`}
        emptyText={`There are no running ${label.toLowerCase()} to display.`}
        onRetry={onRetry}
      />
      {rows.length > 0 ? (
        <div style={runListCss}>
          {rows.map((row) => (
            <button
              key={row.key}
              type="button"
              onClick={row.onOpen}
              style={rowButtonCss}
              aria-label={`Open ${label.toLowerCase()}: ${row.label}`}
            >
              <span style={mutedCss}>{row.tag}</span>
              <span style={operationalCss}>{row.label}</span>
              <span style={mutedCss}>{row.meta}</span>
            </button>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function LiveFeed({ events }: { events: LiveEvent[] }): JSX.Element {
  // null = every type shown; otherwise only the selected types.
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
  const types = useMemo(() => [...new Set(events.map((e) => e.type))].sort(), [events]);
  const shown = useMemo(
    () => [...events].reverse().filter((e) => selected === null || selected.has(e.type)),
    [events, selected],
  );

  const toggle = (type: string) => {
    setSelected((prev) => {
      const next = new Set(prev ?? []);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next.size === 0 ? null : next;
    });
  };

  return (
    <Panel title="Live feed" status={`${events.length} received · ${shown.length} shown`}>
      <fieldset style={filterRowCss}>
        <legend style={filterLegendCss}>Event types</legend>
        <button
          className="ui-button"
          type="button"
          style={chipCss(selected === null)}
          aria-pressed={selected === null}
          onClick={() => setSelected(null)}
        >
          All events
        </button>
        {types.map((type) => (
          <button
            key={type}
            className="ui-button"
            type="button"
            style={chipCss(selected?.has(type) ?? false)}
            aria-pressed={selected?.has(type) ?? false}
            onClick={() => toggle(type)}
          >
            {type}
          </button>
        ))}
      </fieldset>
      <div style={{ marginTop: "var(--space-3)", minWidth: 0 }}>
        <QueryState
          empty={shown.length === 0}
          emptyTitle={events.length === 0 ? "No events received" : "No matching events"}
          emptyText={events.length === 0
            ? "Events received during this session will appear here."
            : "Clear or change the event-type filters to see other events."}
        >
          <ol style={eventListCss}>
            {shown.map((event) => (
              <li key={event.seq} style={eventItemCss}>
                <div style={eventHeaderCss}>
                  <time style={mutedCss} dateTime={event.timestamp}>{eventTime(event.timestamp)}</time>
                  <span style={eventTypeCss}>{event.type}</span>
                </div>
                <div style={{ ...operationalCss, minWidth: 0 }}>
                  <StructuredValue value={eventValue(event)} />
                </div>
              </li>
            ))}
          </ol>
        </QueryState>
      </div>
    </Panel>
  );
}
