import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { JSX, ReactNode } from "react";

import { useWorkflowTransition } from "../../api/admin";
import { apiFetch } from "../../api/client";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { KvGrid } from "./admin/kit";

/** One row of GET /admin/workflows/runs/{run_id}/transitions
 * (schemas/transitions.py TransitionView). `input_hash`/`output_hash` are
 * audit-internal and never exposed; `error_message` is pre-redacted at write
 * time and passed through verbatim. */
interface Transition {
  run_id: string;
  seq: number;
  from_state: string | null;
  to_state: string;
  event: string;
  duration_ms: number | null;
  error_class: string | null;
  error_message: string | null;
  happened_at: string;
  task_id: string | null;
}

/** A collapsed timeline segment: a single transition, or a run of >=2
 * consecutive transitions sharing the same `to_state` (repeat retries into the
 * same state), which AC4 collapses into one expandable row. */
interface Segment {
  key: string;
  items: Transition[];
}

/** Group consecutive transitions by equal `to_state`. Order-preserving: a
 * segment holds one item unless the next transition lands in the same state. */
function collapse(rows: Transition[]): Segment[] {
  const segs: Segment[] = [];
  for (const r of rows) {
    const last = segs[segs.length - 1];
    if (last && last.items[last.items.length - 1].to_state === r.to_state) {
      last.items.push(r);
    } else {
      segs.push({ key: `${r.run_id}:${r.seq}`, items: [r] });
    }
  }
  return segs;
}

function fmtDuration(ms: number | null): string {
  if (ms == null) return "";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/** One transition rendered as a card: seq gutter, from -> to, timestamp, the
 * triggering event, duration, and (when present) the redacted error class +
 * message. */
function TransitionCard({ t, selected = false, onSelect }: { t: Transition; selected?: boolean; onSelect?: (t: Transition) => void }): JSX.Element {
  return (
    <Button
      type="button"
      variant={selected ? "secondary" : "outline"}
      aria-pressed={onSelect ? selected : undefined}
      onClick={onSelect ? () => onSelect(t) : undefined}
      className="h-auto w-full min-w-0 flex-col items-stretch justify-start gap-1 whitespace-normal rounded-md px-2 py-2 text-left"
    >
      <span className="flex min-w-0 items-baseline gap-2">
        <span className="shrink-0 font-mono text-xs text-muted-foreground">#{t.seq}</span>
        <span className="min-w-0 break-words font-mono text-sm text-foreground">{t.from_state ?? "∅"} → {t.to_state}</span>
        <span className="flex-1" />
        <span className="shrink-0 font-mono text-xs text-muted-foreground">{t.happened_at}</span>
      </span>
      <span className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">event</span>
        <span className="font-mono text-muted-foreground">{t.event}</span>
        {t.duration_ms != null ? (
          <>
            <span className="text-muted-foreground">took</span>
            <span className="font-mono text-muted-foreground">{fmtDuration(t.duration_ms)}</span>
          </>
        ) : null}
        {t.error_class ? <span className="font-mono text-[var(--status-warn-text)]">{t.error_class}</span> : null}
      </span>
      {t.error_message ? (
        <span className="whitespace-pre-wrap break-words rounded-sm bg-[color-mix(in_srgb,var(--status-warn)_8%,transparent)] px-2 py-1 font-mono text-sm text-[var(--status-warn-text)]">{t.error_message}</span>
      ) : null}
    </Button>
  );
}

/** A timeline segment. Single-item segments render the card directly; a run of
 * repeat retries into the same state renders one expandable header showing the
 * seq range + count, revealing the individual cards on expand. */
function SegmentRow({ seg, selectedSeq, onSelect }: { seg: Segment; selectedSeq: number | null; onSelect: (t: Transition) => void }): JSX.Element {
  const [open, setOpen] = useState(false);
  if (seg.items.length === 1) return <TransitionCard t={seg.items[0]} selected={seg.items[0].seq === selectedSeq} onSelect={onSelect} />;
  const first = seg.items[0];
  const last = seg.items[seg.items.length - 1];
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Button
        type="button"
        variant="outline"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="h-auto w-full min-w-0 justify-start gap-2 whitespace-normal border-dashed px-2 py-2 text-left"
      >
        <span className="shrink-0 font-mono text-xs text-muted-foreground">
          <span aria-hidden="true">{open ? "▾" : "▸"} </span>#{first.seq}–{last.seq}
        </span>
        <span className="min-w-0 break-words font-mono text-sm text-foreground">{first.from_state ?? "∅"} → {first.to_state}</span>
        <span className="flex-1" />
        <span className="shrink-0 font-mono text-sm text-primary">×{seg.items.length}</span>
      </Button>
      {open ? (
        <div className="ml-1 flex flex-col gap-1 border-l border-border pl-3">
          {seg.items.map((t) => (
            <TransitionCard key={`${t.run_id}:${t.seq}`} t={t} selected={t.seq === selectedSeq} onSelect={onSelect} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Observed state machine derived from the transition rows: unique states as
 * nodes (first-appearance order), one edge per distinct from -> to pair with
 * the observed count folded in. Rendered as an inline SVG below the timeline. */
interface StateNode {
  state: string;
  y: number;
}

interface StateEdge {
  from: string;
  to: string;
  count: number;
}

function buildStateMachine(rows: Transition[]): { nodes: StateNode[]; edges: StateEdge[] } {
  const order: string[] = [];
  const edgeCounts = new Map<string, StateEdge>();
  for (const r of rows) {
    const from = r.from_state ?? "∅";
    for (const s of [from, r.to_state]) {
      if (!order.includes(s)) order.push(s);
    }
    const key = `${from}→${r.to_state}`;
    const edge = edgeCounts.get(key) ?? { from, to: r.to_state, count: 0 };
    edge.count += 1;
    edgeCounts.set(key, edge);
  }
  const nodes = order.map((state, i) => ({ state, y: 30 + i * 56 }));
  return { nodes, edges: [...edgeCounts.values()] };
}

const NODE_W = 150;
const NODE_H = 30;
const DIAGRAM_W = 480;
const NODE_X = 24;

function StateMachineDiagram({ rows }: { rows: Transition[] }): JSX.Element {
  const { nodes, edges } = buildStateMachine(rows);
  const yOf = new Map(nodes.map((n) => [n.state, n.y]));
  const maxCount = Math.max(1, ...edges.map((e) => e.count));
  const height = nodes.length * 56 + 12;
  const edgeColor = "var(--accent)";

  return (
    <svg
      role="img"
      aria-label="observed state machine"
      width={DIAGRAM_W}
      height={height}
      className="block max-w-full"
    >
      <defs>
        <marker id="wfd-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
          <path d="M0,0 L7,3.5 L0,7 Z" style={{ fill: edgeColor }} />
        </marker>
      </defs>
      {edges.map((e) => {
        const y1 = yOf.get(e.from) ?? 0;
        const y2 = yOf.get(e.to) ?? 0;
        const strokeW = 1 + (e.count / maxCount) * 3;
        if (e.from === e.to) {
          const cx = NODE_X + NODE_W + 28;
          return (
            <g key={`${e.from}→${e.to}`}>
              <path
                d={`M ${NODE_X + NODE_W} ${y1} C ${cx + 26} ${y1 - 22}, ${cx + 26} ${y1 + 22}, ${NODE_X + NODE_W} ${y1 + 4}`}
                fill="none"
                style={{ stroke: edgeColor }}
                strokeWidth={strokeW}
                opacity={0.75}
                markerEnd="url(#wfd-arrow)"
              />
              <text x={cx + 30} y={y1 + 4} fontSize={13} style={{ fill: "var(--text-muted)" }} fontFamily="var(--font-mono)">
                {"×"}{e.count}
              </text>
            </g>
          );
        }
        const forward = y2 > y1;
        const bend = Math.min(90, Math.abs(y2 - y1) * 0.6 + 30);
        const x1 = NODE_X + NODE_W;
        const x2 = NODE_X + NODE_W + bend;
        const midY = (y1 + y2) / 2;
        return (
          <g key={`${e.from}→${e.to}`}>
            <path
              d={
                forward
                  ? `M ${x1} ${y1} C ${x2} ${y1}, ${x2} ${y2}, ${x1} ${y2}`
                  : `M ${x1} ${y1} C ${x2 + 30} ${y1}, ${x2 + 30} ${y2}, ${x1} ${y2}`
              }
              fill="none"
              style={{ stroke: edgeColor }}
              strokeWidth={strokeW}
              opacity={0.75}
              markerEnd="url(#wfd-arrow)"
            />
            <text x={x2 + (forward ? 8 : 38)} y={midY + 3} fontSize={13} style={{ fill: "var(--text-muted)" }} fontFamily="var(--font-mono)">
              {"×"}{e.count}
            </text>
          </g>
        );
      })}
      {nodes.map((n) => (
        <g key={n.state}>
          <rect x={NODE_X} y={n.y - NODE_H / 2} width={NODE_W} height={NODE_H} rx={2} style={{ fill: "var(--surface-card)", stroke: "var(--border)" }} />
          <text x={NODE_X + 8} y={n.y + 3.5} fontSize={13} style={{ fill: "var(--text-primary)" }} fontFamily="var(--font-mono)">
            {n.state}
          </text>
        </g>
      ))}
    </svg>
  );
}

/** Row-detail body for `admin:workflows` (req 38): drills a cursor row into its
 * full transition history from GET /admin/workflows/runs/{run_id}/transitions,
 * shown as an ordered timeline beneath the six cursor fields. Because DataPage
 * renders `detailBody` INSTEAD of the generic field grid (DataPage.tsx ~1159),
 * this component owns both the cursor-field header and the timeline. Inspection
 * only -- the admin_workflows router is read-only. */
export function WorkflowTransitionsDetail({ row }: { row: Record<string, unknown> }): JSX.Element {
  const runId = String(row["run_id"] ?? "");
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);
  const q = useQuery<Transition[]>({
    queryKey: ["admin-workflow-transitions", runId],
    queryFn: () => apiFetch<Transition[]>(`/admin/workflows/runs/${encodeURIComponent(runId)}/transitions`),
    enabled: runId !== "",
    retry: false,
    refetchOnWindowFocus: false,
  });
  const seqQ = useWorkflowTransition(runId, selectedSeq);

  const rows = q.data ?? [];

  const onSelect = (t: Transition): void => setSelectedSeq((cur) => (cur === t.seq ? null : t.seq));

  let body: JSX.Element;
  if (q.isLoading) {
    body = (
      <div className="flex items-center gap-2 font-mono text-sm text-muted-foreground" aria-busy="true">
        <Spinner /><span>loading transitions…</span>
      </div>
    );
  } else if (q.error) {
    body = (
      <Alert variant="destructive">
        <AlertTitle>could not load transitions</AlertTitle>
        <AlertDescription>{(q.error as Error).message}</AlertDescription>
      </Alert>
    );
  } else if (rows.length === 0) {
    body = <Empty className="min-h-20 p-3"><EmptyHeader><EmptyTitle>no transitions recorded</EmptyTitle></EmptyHeader></Empty>;
  } else {
    body = (
      <div className="flex flex-col gap-1">
        {collapse(rows).map((s) => (
          <SegmentRow key={s.key} seg={s} selectedSeq={selectedSeq} onSelect={onSelect} />
        ))}
      </div>
    );
  }

  const selected = seqQ.data ?? null;
  const selectedRows: (readonly [string, ReactNode])[] = selected ? [
    ["from", selected.from_state ?? "∅"],
    ["to", selected.to_state],
    ["event", selected.event],
    ["duration", fmtDuration(selected.duration_ms) || "—"],
    ["task", selected.task_id ?? "—"],
    ["happened", selected.happened_at],
  ] : [];
  if (selected?.error_class) selectedRows.push(["error", selected.error_class]);
  if (selected?.error_message) selectedRows.push(["detail", <span className="whitespace-pre-wrap text-[var(--status-warn-text)]">{selected.error_message}</span>]);

  return (
    <div className="col-span-full flex min-w-0 flex-col gap-3">
      <KvGrid rows={[
        ["run", runId || "—"],
        ["state", String(row["current_state"] ?? "—")],
        ["definition", `${String(row["definition_id"] ?? "—")} · v${String(row["version"] ?? "?")}`],
        ["retries", String(row["retries_in_state"] ?? "0")],
        ["updated", String(row["updated_at"] ?? "—")],
      ]} />
      <div className="flex flex-col gap-2">
        <div className="font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground">transitions{rows.length > 0 ? ` (${rows.length})` : ""}</div>
        {body}
      </div>
      {selectedSeq !== null ? (
        <div className="flex flex-col gap-2">
          <div className="font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground">transition #{selectedSeq}</div>
          {seqQ.isLoading ? (
            <div className="flex items-center gap-2 font-mono text-sm text-muted-foreground" aria-busy="true"><Spinner /><span>loading…</span></div>
          ) : seqQ.error ? (
            <Alert variant="destructive">
              <AlertTitle>could not load transition</AlertTitle>
              <AlertDescription>{(seqQ.error as Error).message}</AlertDescription>
            </Alert>
          ) : selected ? (
            <KvGrid rows={selectedRows} />
          ) : null}
        </div>
      ) : null}
      {rows.length > 0 ? (
        <div className="flex flex-col gap-2">
          <div className="font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground">state machine</div>
          <StateMachineDiagram rows={rows} />
        </div>
      ) : null}
    </div>
  );
}
