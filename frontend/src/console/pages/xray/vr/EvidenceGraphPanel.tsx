import { useMemo, useState, type JSX, type KeyboardEvent } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { useVrEvidenceGraph, useVrObservable } from "../../../../api/hooks";
import { apiErrDetail, readStr } from "../../../../api/parse";
import type { VrEvidenceGraphLayout, VrEvidenceGraphNode } from "../../../../api/types";
import { css } from "../../../css";
import type { PaneProps } from "../layout";
import { Panel } from "../Panel";
import { H } from "../theme";

const LAYOUTS: readonly VrEvidenceGraphLayout[] = ["concentric", "grid", "radial"];
const KIND_COLORS: Readonly<Record<string, string>> = {
  investigation: H.acc,
  branch: H.cream,
  hypothesis: H.lav,
  evidence: H.amber,
  outcome: H.mint,
  finding: H.mint,
};
const NODE_WIDTH = 168;
const NODE_HEIGHT = 36;

function displayValue(value: unknown): string {
  if (typeof value === "string") return value;
  const encoded = JSON.stringify(value, null, 2);
  return encoded === undefined ? "undefined" : encoded;
}

function activateOnKeyboard(event: KeyboardEvent<SVGGElement>, activate: () => void): void {
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  activate();
}

function NodeDetails({
  invId,
  node,
  nodes,
  edges,
  onSelect,
}: {
  invId: string;
  node: VrEvidenceGraphNode;
  nodes: readonly VrEvidenceGraphNode[];
  edges: readonly { source: string; target: string; kind: string }[];
  onSelect: (id: string) => void;
}): JSX.Element {
  const observableKey = readStr(node.attributes, "observable_key");
  const observable = useVrObservable(invId, observableKey);
  const byId = useMemo(() => new Map(nodes.map((item) => [item.id, item])), [nodes]);
  const connections = edges.flatMap((edge) => {
    const otherId = edge.source === node.id ? edge.target : edge.target === node.id ? edge.source : null;
    if (!otherId) return [];
    const other = byId.get(otherId);
    return other ? [{ edge, other, direction: edge.source === node.id ? "outgoing" : "incoming" }] : [];
  });

  return (
    <aside className="flex min-h-0 w-full flex-col gap-3 overflow-auto border-t border-border bg-muted/20 p-3 lg:w-[320px] lg:flex-none lg:border-l lg:border-t-0" aria-label={`${node.kind} details`}>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-xs uppercase tracking-widest text-muted-foreground">{node.kind}{node.state ? ` · ${node.state}` : ""}</span>
        <strong className="break-words text-sm text-foreground">{node.label}</strong>
        <span className="break-all text-xs text-muted-foreground">{node.id}</span>
      </div>

      {connections.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="text-xs uppercase tracking-widest text-muted-foreground">connections ({connections.length})</span>
          {connections.map(({ edge, other, direction }) => (
            <Button
              key={`${direction}-${edge.kind}-${other.id}`}
              type="button"
              variant="ghost"
              size="sm"
              className="h-auto min-h-8 justify-start whitespace-normal break-words text-left font-mono text-xs"
              onClick={() => onSelect(other.id)}
              title={`${direction} ${edge.kind}`}
            >
              {edge.kind} · {other.label}
            </Button>
          ))}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-col gap-1">
        <span className="text-xs uppercase tracking-widest text-muted-foreground">attributes</span>
        <pre className="m-0 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-background p-2 font-mono text-xs text-foreground">{displayValue(node.attributes)}</pre>
      </div>

      {observableKey ? (
        <div className="flex min-h-0 flex-1 flex-col gap-1">
          <span className="text-xs uppercase tracking-widest text-muted-foreground">full observable</span>
          <span className="break-all text-xs text-muted-foreground">{observableKey}</span>
          {observable.isPending ? (
            <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner /> loading observable…</div>
          ) : observable.isError ? (
            <Alert variant="destructive">
              <AlertTitle>Could not load observable</AlertTitle>
              <AlertDescription className="break-words">{apiErrDetail(observable.error)}</AlertDescription>
              <AlertAction><Button type="button" variant="outline" size="sm" disabled={observable.isFetching} onClick={() => void observable.refetch()}>Retry observable</Button></AlertAction>
            </Alert>
          ) : observable.data ? (
            <>
              <span className="text-xs text-muted-foreground">source branch: {observable.data.branch_id ?? "not recorded"}</span>
              <pre aria-label="Observable value" className="m-0 min-h-32 flex-1 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-background p-2 font-mono text-xs text-foreground">{displayValue(observable.data.value)}</pre>
            </>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}

/** VR evidence graph using authoritative server coordinates and fetch-on-click observables. */
export function EvidenceGraphPanel({ pane, invId }: { pane: PaneProps; invId: string | null }): JSX.Element {
  const [layout, setLayout] = useState<VrEvidenceGraphLayout>("concentric");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const graph = useVrEvidenceGraph(invId, layout);
  const nodes = useMemo(() => graph.data?.nodes ?? [], [graph.data]);
  const edges = useMemo(() => graph.data?.edges ?? [], [graph.data]);
  const selected = nodes.find((node) => node.id === selectedId) ?? null;
  const positions = useMemo(() => new Map(nodes.map((node) => [node.id, { x: node.x, y: node.y }])), [nodes]);
  const bounds = useMemo(() => {
    if (nodes.length === 0) return { x: -450, y: -240, width: 900, height: 480 };
    const xs = nodes.map((node) => node.x);
    const ys = nodes.map((node) => node.y);
    const left = Math.min(...xs) - NODE_WIDTH;
    const right = Math.max(...xs) + NODE_WIDTH;
    const top = Math.min(...ys) - 80;
    const bottom = Math.max(...ys) + 80;
    return { x: left, y: top, width: Math.max(900, right - left), height: Math.max(480, bottom - top) };
  }, [nodes]);

  return (
    <Panel
      {...pane}
      title="evidence graph"
      tag="G"
      signature="reasoning · tool readings · outcomes"
      actions={(
        <div className="flex items-center gap-1" aria-label="Evidence graph layout">
          {LAYOUTS.map((choice) => (
            <Button key={choice} type="button" variant={layout === choice ? "secondary" : "ghost"} size="sm" className="h-6 px-1.5 font-mono text-[10px]" aria-pressed={layout === choice} onClick={() => setLayout(choice)}>{choice}</Button>
          ))}
        </div>
      )}
      right={<span style={css("font-size:12px;color:var(--text-faint);")}>{nodes.length} nodes · {edges.length} edges</span>}
    >
      {!invId ? (
        <Empty className="gap-0 border-0 p-4"><EmptyDescription>No investigation is bound to this graph.</EmptyDescription></Empty>
      ) : graph.isPending ? (
        <div role="status" className="flex h-full items-center justify-center gap-2 p-4 text-sm text-muted-foreground"><Spinner /> loading evidence graph…</div>
      ) : graph.isError ? (
        <Alert variant="destructive" className="m-3">
          <AlertTitle>Could not load evidence graph</AlertTitle>
          <AlertDescription className="break-words">{apiErrDetail(graph.error)}</AlertDescription>
          <AlertAction><Button type="button" variant="outline" size="sm" disabled={graph.isFetching} onClick={() => void graph.refetch()}>Retry evidence graph</Button></AlertAction>
        </Alert>
      ) : nodes.length === 0 ? (
        <Empty className="gap-0 border-0 p-4"><EmptyDescription>No evidence has been recorded for this investigation.</EmptyDescription></Empty>
      ) : (
        <div className="flex h-full min-h-0 flex-col lg:flex-row">
          <svg viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`} preserveAspectRatio="xMidYMid meet" aria-label="VR evidence graph canvas" className="min-h-[280px] min-w-0 flex-1 bg-background">
            <defs>
              <marker id="vr-evidence-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="var(--muted-foreground)" /></marker>
            </defs>
            {edges.map((edge, index) => {
              const source = positions.get(edge.source);
              const target = positions.get(edge.target);
              if (!source || !target) return null;
              return <line key={`${edge.source}-${edge.kind}-${edge.target}-${index}`} x1={source.x} y1={source.y} x2={target.x} y2={target.y} stroke="var(--muted-foreground)" strokeWidth={1.2} opacity={0.48} markerEnd="url(#vr-evidence-arrow)"><title>{edge.kind}</title></line>;
            })}
            {nodes.map((node) => {
              const color = KIND_COLORS[node.kind] ?? H.cream;
              const isSelected = node.id === selectedId;
              const label = node.label.length > 25 ? `${node.label.slice(0, 25)}…` : node.label;
              return (
                <g
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`Inspect ${node.kind} ${node.label}`}
                  aria-pressed={isSelected}
                  className="cursor-pointer outline-none"
                  onClick={() => setSelectedId(node.id)}
                  onKeyDown={(event) => activateOnKeyboard(event, () => setSelectedId(node.id))}
                >
                  <rect x={node.x - NODE_WIDTH / 2} y={node.y - NODE_HEIGHT / 2} width={NODE_WIDTH} height={NODE_HEIGHT} rx={5} fill="var(--card)" stroke={color} strokeWidth={isSelected ? 3 : 1.4} />
                  <text x={node.x} y={node.y - 1} fill={color} fontSize={11} fontFamily="var(--font-mono)" textAnchor="middle" style={{ pointerEvents: "none" }}>{label}</text>
                  <text x={node.x} y={node.y + 12} fill="var(--muted-foreground)" fontSize={8} fontFamily="var(--font-mono)" textAnchor="middle" style={{ pointerEvents: "none" }}>{node.kind}{node.state ? ` · ${node.state}` : ""}</text>
                </g>
              );
            })}
          </svg>
          {selected && invId ? <NodeDetails invId={invId} node={selected} nodes={nodes} edges={edges} onSelect={setSelectedId} /> : (
            <aside className="flex w-full items-center justify-center border-t border-border p-4 text-center text-sm text-muted-foreground lg:w-[280px] lg:border-l lg:border-t-0">Select a node to inspect its attributes, connections, and full observable.</aside>
          )}
        </div>
      )}
    </Panel>
  );
}
