/**
 * Ops War Room (#212) -- one admin view of what the platform is doing now.
 *
 *   - vitals: authoritative task queue depth by status (GET
 *     /tasks/queue-depth), including dead_letter TaskRecords, and the state of
 *     the shell's /events/stream connection; dead-letter entry rows remain
 *     isolated in their own table page;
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
import type { JSX, ReactNode } from "react";
import { memo, useMemo, useState } from "react";

import { useIsGodTierAdmin } from "../../api/admin";
import { apiFetch } from "../../api/client";
import { useLiveEvents, type LiveEvent } from "../../api/liveEvents";
import { asRecord, readNum, readStr } from "../../api/parse";
import type { SseConnectionState } from "../../api/sse";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "cn";
import type { PageOpenerProps, WindowChromeProps } from "../contract";
import { ConsoleWindow } from "../window";
import { StructuredData } from "../StructuredData";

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
  if (!Array.isArray(raw)) throw new Error("Unexpected /tasks response shape");
  return raw.flatMap((value) => {
    const t = asRecord(value);
    const taskId = t ? readStr(t, "task_id") : null;
    if (!t || taskId === null) return [];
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

const STATE_TONE = {
  open: "text-[var(--status-ok-text)]",
  connecting: "text-[var(--status-warn-text)]",
  reconnecting: "text-[var(--status-warn-text)]",
  closed: "text-[var(--status-signal-text)]",
} satisfies Record<SseConnectionState, string>;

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

/** Structured payloads are parsed once by LiveEventsProvider at ingestion. */
function eventValue(event: LiveEvent): unknown {
  if (event.investigation) {
    return {
      Module: event.investigation.module,
      "Investigation ID": event.investigation.investigationId,
      "Previous status": event.investigation.previousStatus ?? "new",
      Status: event.investigation.status,
    };
  }
  return event.structuredValue ?? event.summary;
}

const LiveEventRow = memo(function LiveEventRow({ event }: { event: LiveEvent }): JSX.Element {
  const value = useMemo(() => eventValue(event), [event]);
  const parsedTime = new Date(event.timestamp);
  const validTime = !Number.isNaN(parsedTime.getTime());
  return (
    <TableRow>
      <TableCell className="w-40 text-xs text-muted-foreground">
        <time dateTime={validTime ? parsedTime.toISOString() : undefined}>{validTime ? parsedTime.toLocaleString() : event.timestamp}</time>
      </TableCell>
      <TableCell className="w-56 text-primary">{event.type}</TableCell>
      <TableCell className="min-w-0 align-top"><StructuredData label={`${event.type} details`} value={value} /></TableCell>
    </TableRow>
  );
}, (previous, next) => previous.event.seq === next.event.seq);

function WarSection({ label, title, children, className }: { label: string; title: string; children: ReactNode; className?: string }): JSX.Element {
  return (
    <section aria-label={label} className={cn("min-w-0", className)}>
      <Card className="h-full min-w-0 gap-2 rounded-md bg-card py-3">
        <CardHeader className="px-3"><CardTitle className="font-[var(--font-display)] text-xs font-normal uppercase tracking-[0.14em] text-muted-foreground">{title}</CardTitle></CardHeader>
        <CardContent className="flex min-h-0 flex-col gap-2 px-3">{children}</CardContent>
      </Card>
    </section>
  );
}

/* ------------------------------- page ------------------------------------ */

export default function OpsWarRoom(props: WindowChromeProps & PageOpenerProps): JSX.Element {
  const { windowId, title, isFullscreen, isFocused, onFocus, onBack, onMinimize, onToggleFullscreen } = props;
  const isGodTierAdmin = useIsGodTierAdmin();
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
      {isGodTierAdmin ? (
        <WarRoomBody onOpenPage={props.onOpenPage} />
      ) : (
        <div className="p-4 text-sm text-muted-foreground">The ops war room is available to platform admins only.</div>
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
  const tasks = useQuery({
    queryKey: ["ops-war-room", "running-tasks"],
    queryFn: async () => parseRunningTasks(await apiFetch<unknown>("/tasks?status=running&limit=100")),
    refetchInterval: POLL_MS,
  });
  const vrRunning = useRunningInvestigations("vr");
  const malwareRunning = useRunningInvestigations("malware");

  return (
    <div className="flex h-full flex-col gap-3 overflow-auto bg-background p-3 text-foreground">
      <WarSection label="vitals" title="vitals">
        <div className="flex flex-wrap items-baseline gap-4">
          <Vital label="event stream">
            <span className={STATE_TONE[live.state]}>{live.state}</span>
            {live.reconnects > 0 ? <span className="text-xs text-muted-foreground">{` · ${live.reconnects} reconnects`}</span> : null}
            {live.error ? <span className="text-sm text-[var(--status-signal-text)]">{` · ${live.error}`}</span> : null}
          </Vital>
          <Vital label="queue depth">
            {queueDepth.isPending ? (
              <span className="inline-flex items-center gap-2"><Spinner /><span>Loading queue depth…</span></span>
            ) : queueDepth.isError ? (
              <VitalError label="queue depth" error={queueDepth.error} onRetry={() => void queueDepth.refetch()} />
            ) : (
              <span className="inline-flex flex-wrap gap-2.5">
                {queueDepth.data.map(([status, n]) => (
                  <span key={status} className="inline-flex items-center gap-1">
                    <span className="text-xs text-muted-foreground">{status}</span>
                    {status === "dead_letter" ? (
                      <Button
                        type="button"
                        size="xs"
                        variant={n > 0 ? "default" : "outline"}
                        onClick={() => onOpenPage?.("admin", "dead-letter", "dead letter")}
                        title="Open the dead-letter entry table"
                      >
                        {n}
                      </Button>
                    ) : n}
                  </span>
                ))}
              </span>
            )}
          </Vital>
        </div>
      </WarSection>

      <WarSection label="active runs" title="active runs">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(280px,1fr))] gap-3">
          <RunColumn
            label="tasks"
            pending={tasks.isPending}
            error={tasks.isError ? errorLine(tasks.error) : null}
            rows={(tasks.data ?? []).map((t) => ({
              key: t.taskId,
              tag: t.track,
              label: t.fnPath || t.taskId,
              meta: `${since(t.startedAt)} · beat ${since(t.heartbeatAt)}`,
              onOpen: () => onOpenPage?.("admin", "task-queue", "task queue", t.taskId),
            }))}
          />
          <RunColumn
            label="investigations"
            pending={vrRunning.isPending || malwareRunning.isPending}
            error={[vrRunning, malwareRunning].flatMap((q) => (q.isError ? [errorLine(q.error)] : [])).join("; ") || null}
            rows={[...(vrRunning.data ?? []), ...(malwareRunning.data ?? [])].map((inv) => ({
              key: `${inv.module}:${inv.id}`,
              tag: inv.module,
              label: inv.title,
              meta: since(inv.startedAt),
              onOpen: () => onOpenPage?.(inv.module, "xray", "x-ray", inv.id),
            }))}
          />
        </div>
      </WarSection>

      <LiveFeed events={live.events} />
    </div>
  );
}

function Vital({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <div className="flex flex-col gap-1 text-sm">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div>{children}</div>
    </div>
  );
}

function VitalError({ label, error, onRetry }: { label: string; error: unknown; onRetry: () => void }): JSX.Element {
  return (
    <Alert variant="destructive" className="max-w-xl">
      <AlertTitle>{errorLine(error)}</AlertTitle>
      <AlertDescription>
        <Button type="button" variant="ghost" size="sm" aria-label={`Retry ${label}`} onClick={onRetry}>Retry</Button>
      </AlertDescription>
    </Alert>
  );
}

interface RunRow {
  key: string;
  tag: string;
  label: string;
  meta: string;
  onOpen: () => void;
}

function RunColumn({ label, pending, error, rows }: { label: string; pending: boolean; error: string | null; rows: RunRow[] }): JSX.Element {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-xs text-muted-foreground">{`${label} (${rows.length})`}</span>
      {error ? <Alert variant="destructive"><AlertTitle>{error}</AlertTitle></Alert> : null}
      {pending ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground" aria-busy="true"><Spinner /><span>loading…</span></div>
      ) : null}
      {!pending && !error && rows.length === 0 ? <span className="text-sm text-muted-foreground">{`no running ${label}.`}</span> : null}
      {rows.map((r) => (
        <Button
          key={r.key}
          type="button"
          variant="outline"
          onClick={r.onOpen}
          title={r.label}
          className="grid h-auto min-h-8 w-full grid-cols-[70px_minmax(0,1fr)_auto] items-center gap-2 px-2 py-1 text-left text-sm"
        >
          <span className="truncate text-xs text-muted-foreground">{r.tag}</span>
          <span className="truncate">{r.label}</span>
          <span className="text-xs text-muted-foreground">{r.meta}</span>
        </Button>
      ))}
    </div>
  );
}

const LIVE_FEED_PAGE_SIZE = 50;

export function LiveFeed({ events }: { events: LiveEvent[] }): JSX.Element {
  // null = every type shown; otherwise only the selected types.
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
  const [visibleCount, setVisibleCount] = useState(LIVE_FEED_PAGE_SIZE);
  const types = useMemo(() => [...new Set(events.map((e) => e.type))].sort(), [events]);
  const shown = useMemo(
    () => [...events].reverse().filter((e) => selected === null || selected.has(e.type)),
    [events, selected],
  );
  const visible = useMemo(() => shown.slice(0, visibleCount), [shown, visibleCount]);

  const toggle = (type: string) => {
    setVisibleCount(LIVE_FEED_PAGE_SIZE);
    setSelected((prev) => {
      const next = new Set(prev ?? []);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next.size === 0 ? null : next;
    });
  };

  return (
    <WarSection label="live feed" title={`live feed (${events.length})`} className="min-h-[200px] flex-1">
      <div className="flex flex-wrap gap-1.5">
        <Button type="button" size="sm" variant={selected === null ? "default" : "outline"} aria-pressed={selected === null} onClick={() => { setSelected(null); setVisibleCount(LIVE_FEED_PAGE_SIZE); }}>all</Button>
        {types.map((t) => {
          const active = selected?.has(t) ?? false;
          return (
            <Button key={t} type="button" size="sm" variant={active ? "default" : "outline"} aria-pressed={active} onClick={() => toggle(t)}>{t}</Button>
          );
        })}
      </div>
      <div className="min-h-0 overflow-auto rounded-md border border-border">
        {shown.length === 0 ? (
          <div className="p-3 text-sm text-muted-foreground">{events.length === 0 ? "No events received during this session yet." : "No events match the selected types. Clear or change the filters."}</div>
        ) : (
          <Table>
            <TableHeader><TableRow><TableHead scope="col">Time</TableHead><TableHead scope="col">Type</TableHead><TableHead scope="col">Details</TableHead></TableRow></TableHeader>
            <TableBody>
              {visible.map((event) => <LiveEventRow key={event.seq} event={event} />)}
            </TableBody>
          </Table>
        )}
        {visible.length < shown.length ? (
          <div className="flex items-center justify-between gap-2 border-t border-border p-2">
            <span className="text-xs text-muted-foreground">Showing {visible.length} of {shown.length} matching events.</span>
            <Button type="button" variant="outline" size="sm" onClick={() => setVisibleCount((count) => count + LIVE_FEED_PAGE_SIZE)}>
              Show {Math.min(LIVE_FEED_PAGE_SIZE, shown.length - visible.length)} more
            </Button>
          </div>
        ) : null}
      </div>
    </WarSection>
  );
}
