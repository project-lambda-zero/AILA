/**
 * Reasoning-graph replay for one forensics investigation. A step scrubber
 * (prev/next, range slider, per-step chips) selects one durable
 * ReasoningGraphSnapshot and lists its nodes and edges; a diff block compares
 * two chosen steps through GET .../reasoning-graphs/diff (added/removed nodes
 * and edges) and lists nodes/edges present in both steps whose label, kind,
 * or attributes changed, compared from the two loaded snapshots.
 */
import type { JSX, ReactNode } from "react";
import { useId, useMemo, useState } from "react";

import { useReasoningGraphDiff, useReasoningGraphs } from "../../../api/forensicsReasoning";
import type { ReasoningGraphEdge, ReasoningGraphNode, ReasoningSnapshot } from "../../../api/forensicsReasoning";
import { css } from "../../css";
import { QueryState } from "../../ui/QueryState";
import { Panel } from "../../ui/Panel";
import { Select } from "./formControls";
import { DictPanel, H } from "./panels";

const btn = (on: boolean): string =>
  `min-height:32px;min-width:32px;padding:4px 10px;font-family:var(--font-sans,system-ui);font-size:var(--text-body,0.875rem);line-height:1.3;border-radius:var(--radius-md,3px);cursor:pointer;border:1px solid ${on ? "var(--accent)" : "var(--border-soft)"};background:${on ? "var(--accent)" : "transparent"};color:${on ? "var(--text-on-accent)" : "var(--text-primary)"};`;

const caption = css("font-size:var(--text-meta,0.75rem);font-weight:600;line-height:1.4;color:var(--text-muted);");

const edgeKey = (e: ReasoningGraphEdge): string => `${e.source}\u0000${e.target}\u0000${e.kind}`;

export function ReasoningGraphReplay({ projectId, investigationId }: { projectId: string; investigationId: string }): JSX.Element {
  const graphs = useReasoningGraphs(projectId, investigationId);
  const snapshots = graphs.data ?? [];
  const [selStep, setSelStep] = useState<number | null>(null);
  const [diffFrom, setDiffFrom] = useState<number | null>(null);
  const [diffTo, setDiffTo] = useState<number | null>(null);

  if (graphs.isLoading) return <QueryState loading />;
  if (graphs.isError) {
    return (
      <QueryState
        error={new Error(`Could not load reasoning graphs: ${graphs.error instanceof Error ? graphs.error.message : "Request failed"}`)}
        onRetry={() => { void graphs.refetch(); }}
      />
    );
  }
  if (snapshots.length === 0) return <QueryState empty emptyTitle="No reasoning graphs recorded" emptyText="Graph snapshots appear after agent steps complete." />;

  const foundIdx = snapshots.findIndex((s) => s.step_number === selStep);
  const idx = foundIdx === -1 ? snapshots.length - 1 : foundIdx;
  const cur = snapshots[idx];
  const toStep = diffTo ?? cur.step_number;
  const fromStep = diffFrom ?? snapshots[Math.max(0, idx - 1)].step_number;
  const stepOptions = snapshots.map((s) => ({ value: String(s.step_number), label: `step ${s.step_number}` }));

  return (
    <div style={css("flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:10px;")}>
      <Panel title="Reasoning graph replay" eyebrow={`Step ${cur.step_number}, ${idx + 1} of ${snapshots.length}`} className="forensics-panel">
        <div style={css("padding:10px 12px;display:flex;flex-direction:column;gap:10px;")}>
          <div style={css("display:flex;align-items:center;gap:8px;")}>
            <button type="button" style={css(btn(false))} disabled={idx === 0} onClick={() => setSelStep(snapshots[idx - 1].step_number)}>
              {"\u25c0 prev"}
            </button>
            <input
              type="range"
              min={0}
              max={snapshots.length - 1}
              value={idx}
              onChange={(e) => setSelStep(snapshots[Number(e.target.value)].step_number)}
              aria-label="reasoning graph step"
              style={css("flex:1;height:28px;accent-color:var(--accent);")}
            />
            <button
              type="button"
              style={css(btn(false))}
              disabled={idx === snapshots.length - 1}
              onClick={() => setSelStep(snapshots[idx + 1].step_number)}
            >
              {"next \u25b6"}
            </button>
          </div>
          <div role="region" aria-label="Reasoning graph steps" tabIndex={0} style={css("display:flex;gap:4px;max-width:100%;overflow-x:auto;padding:2px 2px 6px;")}>
            {snapshots.map((s, i) => (
              <button key={s.id} type="button" title={s.strategy_family} style={css(btn(i === idx))} onClick={() => setSelStep(s.step_number)}>
                {s.step_number}
              </button>
            ))}
          </div>
          <div style={css("display:flex;flex-wrap:wrap;gap:14px;font-family:var(--font-mono);font-size:var(--text-body,0.875rem);color:var(--text-muted);")}>
            <span>
              strategy <span style={css("color:var(--text-primary);")}>{cur.strategy_family || "Unavailable"}</span>
            </span>
            <span>
              nodes <span style={css("color:var(--text-primary);")}>{cur.nodes.length}</span>
            </span>
            <span>
              edges <span style={css("color:var(--text-primary);")}>{cur.edges.length}</span>
            </span>
            <span style={css("flex:1;")} />
            <span style={css("color:var(--text-faint);")}>{cur.updated_at ?? cur.created_at ?? ""}</span>
          </div>
          <GraphLists snapshot={cur} />
        </div>
      </Panel>

      <Panel title="Step diff" eyebrow={`${fromStep} → ${toStep}`} className="forensics-panel">
        <div style={css("padding:10px 12px;display:flex;flex-direction:column;gap:10px;")}>
          <div style={css("display:flex;flex-wrap:wrap;align-items:center;gap:12px;font-size:var(--text-body,0.875rem);color:var(--text-muted);")}>
            <span style={caption}>from</span>
            <div style={css("flex:1 1 12rem;min-width:min(100%,10rem);max-width:100%;")}>
              <Select ariaLabel="From step" value={String(fromStep)} onChange={(v) => setDiffFrom(Number(v))} options={stepOptions} />
            </div>
            <span style={caption}>to</span>
            <div style={css("flex:1 1 12rem;min-width:min(100%,10rem);max-width:100%;")}>
              <Select ariaLabel="To step" value={String(toStep)} onChange={(v) => setDiffTo(Number(v))} options={stepOptions} />
            </div>
          </div>
          {fromStep === toStep ? (
            <QueryState empty emptyTitle="Select two different steps" emptyText="Choose separate From and To steps to compare their graphs." />
          ) : (
            <StepDiff
              projectId={projectId}
              investigationId={investigationId}
              from={snapshots.find((s) => s.step_number === fromStep)}
              to={snapshots.find((s) => s.step_number === toStep)}
              fromStep={fromStep}
              toStep={toStep}
            />
          )}
        </div>
      </Panel>
    </div>
  );
}

function GraphLists({ snapshot }: { snapshot: ReasoningSnapshot }): JSX.Element {
  const labels = useMemo(() => new Map(snapshot.nodes.map((n) => [n.id, n.label || n.id])), [snapshot]);
  return (
    <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,20rem),1fr));gap:12px;min-width:0;")}>
      <div style={css("display:flex;flex-direction:column;gap:5px;min-width:0;")}>
        <span style={caption}>nodes</span>
        {snapshot.nodes.length === 0 ? <QueryState empty emptyTitle="No nodes" /> : <NodeList nodes={snapshot.nodes} />}
      </div>
      <div style={css("display:flex;flex-direction:column;gap:5px;min-width:0;")}>
        <span style={caption}>edges</span>
        {snapshot.edges.length === 0 ? <QueryState empty emptyTitle="No edges" /> : <EdgeList edges={snapshot.edges} labels={labels} />}
      </div>
    </div>
  );
}

function NodeList({ nodes, tone }: { nodes: ReasoningGraphNode[]; tone?: string }): JSX.Element {
  const [openId, setOpenId] = useState<string | null>(null);
  const listId = useId();
  return (
    <div style={css("display:flex;flex-direction:column;gap:4px;")}>
      {nodes.map((n, index) => {
        const open = openId === n.id;
        const attrCount = Object.keys(n.attributes).length;
        const contentId = `${listId}-node-${index}`;
        return (
          <div key={n.id} style={css("border:1px solid var(--border-soft);border-radius:2px;background:var(--surface-sunk);")}>
            <button
              type="button"
              onClick={() => setOpenId(open ? null : n.id)}
              disabled={attrCount === 0}
              aria-expanded={attrCount > 0 ? open : undefined}
              aria-controls={attrCount > 0 ? contentId : undefined}
              style={css(
                `width:100%;min-height:32px;display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:6px 8px;background:transparent;border:0;text-align:left;font-family:var(--font-sans,system-ui);font-size:var(--text-body,0.875rem);line-height:1.4;color:var(--text-primary);cursor:${attrCount ? "pointer" : "default"};`,
              )}
            >
              <span style={css(`color:${tone ?? "var(--accent)"};font-weight:600;overflow-wrap:anywhere;`)}>{n.kind}</span>
              <span style={css("flex:1 1 12rem;min-width:0;overflow-wrap:anywhere;")}>{n.label || n.id}</span>
              <span style={css("color:var(--text-muted);font-family:var(--font-mono);overflow-wrap:anywhere;")}>{attrCount ? `${attrCount} attributes ${open ? "\u25be" : "\u25b8"}` : n.id}</span>
            </button>
            {open ? (
              <div id={contentId} style={css("padding:0 8px 8px;")}>
                <DictPanel data={n.attributes} initialOpen />
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function EdgeList({ edges, labels, tone }: { edges: ReasoningGraphEdge[]; labels: Map<string, string>; tone?: string }): JSX.Element {
  return (
    <div style={css("display:flex;flex-direction:column;gap:3px;")}>
      {edges.map((e) => (
        <div
          key={edgeKey(e)}
          style={css(
            "display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-height:32px;padding:6px 8px;border:1px solid var(--border-soft);border-radius:var(--radius-md,3px);background:var(--surface-sunk);font-family:var(--font-sans,system-ui);font-size:var(--text-body,0.875rem);line-height:1.4;color:var(--text-primary);",
          )}
        >
          <span style={css("flex:1 1 10rem;min-width:0;overflow-wrap:anywhere;text-align:left;")}>{labels.get(e.source) ?? e.source}</span>
          <span style={css(`flex:0 0 auto;color:${tone ?? "var(--accent)"};font-weight:600;`)}>{`${e.kind} to`}</span>
          <span style={css("flex:1 1 10rem;min-width:0;overflow-wrap:anywhere;")}>{labels.get(e.target) ?? e.target}</span>
        </div>
      ))}
    </div>
  );
}

function StepDiff({
  projectId,
  investigationId,
  from,
  to,
  fromStep,
  toStep,
}: {
  projectId: string;
  investigationId: string;
  from: ReasoningSnapshot | undefined;
  to: ReasoningSnapshot | undefined;
  fromStep: number;
  toStep: number;
}): JSX.Element {
  const diff = useReasoningGraphDiff(projectId, investigationId, fromStep, toStep);

  const { labels, changedNodes, changedEdges } = useMemo(() => {
    const fromNodes = new Map((from?.nodes ?? []).map((n) => [n.id, n]));
    const fromEdges = new Map((from?.edges ?? []).map((e) => [edgeKey(e), e]));
    const toNodes = to?.nodes ?? [];
    const nodeLabels = new Map<string, string>();
    for (const n of [...(from?.nodes ?? []), ...toNodes]) nodeLabels.set(n.id, n.label || n.id);
    return {
      labels: nodeLabels,
      changedNodes: toNodes.filter((n) => {
        const before = fromNodes.get(n.id);
        return before !== undefined && JSON.stringify(before) !== JSON.stringify(n);
      }),
      changedEdges: (to?.edges ?? []).filter((e) => {
        const before = fromEdges.get(edgeKey(e));
        return before !== undefined && JSON.stringify(before.attributes) !== JSON.stringify(e.attributes);
      }),
    };
  }, [from, to]);

  if (diff.isLoading) return <QueryState loading />;
  if (diff.isError) {
    return (
      <QueryState
        error={new Error(`Could not load graph diff: ${diff.error instanceof Error ? diff.error.message : "Request failed"}`)}
        onRetry={() => { void diff.refetch(); }}
      />
    );
  }
  const d = diff.data;
  if (!d) return <QueryState empty emptyTitle="No graph diff" />;

  return (
    <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,20rem),1fr));gap:12px;min-width:0;")}>
      <DiffBlock label="added nodes" tone={H.mint} count={d.added_nodes.length}>
        <NodeList nodes={d.added_nodes} tone={H.mint} />
      </DiffBlock>
      <DiffBlock label="added edges" tone={H.mint} count={d.added_edges.length}>
        <EdgeList edges={d.added_edges} labels={labels} tone={H.mint} />
      </DiffBlock>
      <DiffBlock label="removed nodes" tone={H.danger} count={d.removed_nodes.length}>
        <NodeList nodes={d.removed_nodes} tone={H.danger} />
      </DiffBlock>
      <DiffBlock label="removed edges" tone={H.danger} count={d.removed_edges.length}>
        <EdgeList edges={d.removed_edges} labels={labels} tone={H.danger} />
      </DiffBlock>
      <DiffBlock label="changed nodes" tone={H.amber} count={changedNodes.length}>
        <NodeList nodes={changedNodes} tone={H.amber} />
      </DiffBlock>
      <DiffBlock label="changed edges" tone={H.amber} count={changedEdges.length}>
        <EdgeList edges={changedEdges} labels={labels} tone={H.amber} />
      </DiffBlock>
    </div>
  );
}

function DiffBlock({ label, tone, count, children }: { label: string; tone: string; count: number; children: ReactNode }): JSX.Element {
  return (
    <div style={css("display:flex;flex-direction:column;gap:5px;min-width:0;")}>
      <span style={css(`font-size:var(--text-body,0.875rem);color:${tone};`)}>
        {label}: {count}
      </span>
      {count === 0 ? <div style={css("font-size:var(--text-body,0.875rem);color:var(--text-faint);")}>none.</div> : children}
    </div>
  );
}
