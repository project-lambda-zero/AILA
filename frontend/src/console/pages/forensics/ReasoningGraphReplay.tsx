/**
 * Reasoning-graph replay for one forensics investigation. A step scrubber
 * (prev/next, range slider, per-step chips) selects one durable
 * ReasoningGraphSnapshot and lists its nodes and edges; a diff block compares
 * two chosen steps through GET .../reasoning-graphs/diff (added/removed nodes
 * and edges) and lists nodes/edges present in both steps whose label, kind,
 * or attributes changed, compared from the two loaded snapshots.
 */
import type { JSX, ReactNode } from "react";
import { useMemo, useState } from "react";

import { useReasoningGraphDiff, useReasoningGraphs } from "../../../api/forensicsReasoning";
import type { ReasoningGraphEdge, ReasoningGraphNode, ReasoningSnapshot } from "../../../api/forensicsReasoning";
import { Select } from "./formControls";
import { CtlBtn, DictPanel, Panel } from "./panels";
import type { ForensicsTone } from "./panels";

const edgeKey = (e: ReasoningGraphEdge): string => `${e.source}\u0000${e.target}\u0000${e.kind}`;

export function ReasoningGraphReplay({ projectId, investigationId }: { projectId: string; investigationId: string }): JSX.Element {
  const graphs = useReasoningGraphs(projectId, investigationId);
  const snapshots = graphs.data ?? [];
  const [selStep, setSelStep] = useState<number | null>(null);
  const [diffFrom, setDiffFrom] = useState<number | null>(null);
  const [diffTo, setDiffTo] = useState<number | null>(null);

  if (graphs.isLoading) return <div className="forensics-empty-note">{"loading\u2026"}</div>;
  if (graphs.isError) {
    return (
      <div className="forensics-empty-note forensics-query-error tone-err" role="alert">
        <span className="forensics-query-error-message">
          could not load reasoning-graphs: {graphs.error instanceof Error ? graphs.error.message : "request failed"}
        </span>
        <CtlBtn label="Retry" ariaLabel="Retry reasoning graphs" tone="accent" onClick={() => void graphs.refetch()} />
      </div>
    );
  }
  if (snapshots.length === 0) return <div className="forensics-empty-note">no reasoning graphs recorded.</div>;

  const foundIdx = snapshots.findIndex((s) => s.step_number === selStep);
  const idx = foundIdx === -1 ? snapshots.length - 1 : foundIdx;
  const cur = snapshots[idx];
  const toStep = diffTo ?? cur.step_number;
  const fromStep = diffFrom ?? snapshots[Math.max(0, idx - 1)].step_number;
  const stepOptions = snapshots.map((s) => ({ value: String(s.step_number), label: `step ${s.step_number}` }));

  return (
    <div className="forensics-replay">
      <Panel title="reasoning graph replay" tag={`step ${cur.step_number} \u00b7 ${idx + 1} of ${snapshots.length}`}>
        <div className="forensics-replay-content">
          <div className="forensics-replay-controls">
            <button
              type="button"
              className="forensics-replay-button"
              aria-label="Previous graph step"
              disabled={idx === 0}
              onClick={() => setSelStep(snapshots[idx - 1].step_number)}
            >
              {"\u25c0 prev"}
            </button>
            <input
              type="range"
              min={0}
              max={snapshots.length - 1}
              value={idx}
              onChange={(e) => setSelStep(snapshots[Number(e.target.value)].step_number)}
              aria-label="reasoning graph step"
              className="forensics-replay-range"
            />
            <button
              type="button"
              className="forensics-replay-button"
              aria-label="Next graph step"
              disabled={idx === snapshots.length - 1}
              onClick={() => setSelStep(snapshots[idx + 1].step_number)}
            >
              {"next \u25b6"}
            </button>
          </div>
          <div className="forensics-step-chips" aria-label="Reasoning graph steps">
            {snapshots.map((s, i) => (
              <button
                key={s.id}
                type="button"
                className={`forensics-step-chip${i === idx ? " is-active" : ""}`}
                aria-pressed={i === idx}
                title={s.strategy_family}
                onClick={() => setSelStep(s.step_number)}
              >
                {s.step_number}
              </button>
            ))}
          </div>
          <div className="forensics-replay-metadata">
            <span>
              strategy <span className="forensics-replay-value">{cur.strategy_family || "Not recorded"}</span>
            </span>
            <span>
              nodes <span className="forensics-replay-value">{cur.nodes.length}</span>
            </span>
            <span>
              edges <span className="forensics-replay-value">{cur.edges.length}</span>
            </span>
            <span className="forensics-panel-spacer" />
            <span>{cur.updated_at ?? cur.created_at ?? "Not recorded"}</span>
          </div>
          <GraphLists snapshot={cur} />
        </div>
      </Panel>

      <Panel title="step diff" tag={`${fromStep} \u2192 ${toStep}`}>
        <div className="forensics-replay-content">
          <div className="forensics-replay-diff-controls">
            <span className="forensics-detail-caption">from</span>
            <div className="forensics-replay-select">
              <Select ariaLabel="Diff from step" value={String(fromStep)} onChange={(v) => setDiffFrom(Number(v))} options={stepOptions} />
            </div>
            <span className="forensics-detail-caption">to</span>
            <div className="forensics-replay-select">
              <Select ariaLabel="Diff to step" value={String(toStep)} onChange={(v) => setDiffTo(Number(v))} options={stepOptions} />
            </div>
          </div>
          {fromStep === toStep ? (
            <div className="forensics-empty-note">pick two different steps to compare.</div>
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
    <div className="forensics-replay-grid">
      <div className="forensics-replay-list">
        <span className="forensics-detail-caption">nodes</span>
        {snapshot.nodes.length === 0 ? <div className="forensics-empty-note">no nodes.</div> : <NodeList nodes={snapshot.nodes} />}
      </div>
      <div className="forensics-replay-list">
        <span className="forensics-detail-caption">edges</span>
        {snapshot.edges.length === 0 ? <div className="forensics-empty-note">no edges.</div> : <EdgeList edges={snapshot.edges} labels={labels} />}
      </div>
    </div>
  );
}

function NodeList({ nodes, tone = "accent" }: { nodes: ReasoningGraphNode[]; tone?: ForensicsTone | "accent" }): JSX.Element {
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <div className={`forensics-replay-list forensics-tone-${tone}`}>
      {nodes.map((n) => {
        const open = openId === n.id;
        const attrCount = Object.keys(n.attributes).length;
        return (
          <div key={n.id} className="forensics-graph-node">
            <button
              type="button"
              className="forensics-graph-node-button"
              onClick={() => setOpenId(open ? null : n.id)}
              disabled={attrCount === 0}
              aria-expanded={attrCount > 0 ? open : undefined}
            >
              <span className="forensics-graph-kind">{n.kind}</span>
              <span className="forensics-graph-label">{n.label || n.id}</span>
              <span className="forensics-graph-meta">{attrCount ? `${attrCount} attr ${open ? "\u25be" : "\u25b8"}` : n.id.slice(0, 12)}</span>
            </button>
            {open ? (
              <div className="forensics-graph-node-detail">
                <DictPanel data={n.attributes} initialOpen />
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function EdgeList({ edges, labels, tone = "accent" }: { edges: ReasoningGraphEdge[]; labels: Map<string, string>; tone?: ForensicsTone | "accent" }): JSX.Element {
  return (
    <div className={`forensics-replay-list forensics-tone-${tone}`}>
      {edges.map((e) => (
        <div key={edgeKey(e)} className="forensics-graph-edge">
          <span className="forensics-graph-label">{labels.get(e.source) ?? e.source}</span>
          <span className="forensics-graph-edge-kind">{`${e.kind} \u2192`}</span>
          <span className="forensics-graph-label">{labels.get(e.target) ?? e.target}</span>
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

  if (diff.isLoading) return <div className="forensics-empty-note">{"loading diff\u2026"}</div>;
  if (diff.isError) {
    return (
      <div className="forensics-empty-note forensics-query-error tone-err" role="alert">
        <span className="forensics-query-error-message">
          could not load diff: {diff.error instanceof Error ? diff.error.message : "request failed"}
        </span>
        <CtlBtn label="Retry" ariaLabel="Retry reasoning graph diff" tone="accent" onClick={() => void diff.refetch()} />
      </div>
    );
  }
  const d = diff.data;
  if (!d) return <div className="forensics-empty-note">no diff.</div>;

  return (
    <div className="forensics-replay-grid">
      <DiffBlock label="added nodes" tone="ok" count={d.added_nodes.length}>
        <NodeList nodes={d.added_nodes} tone="ok" />
      </DiffBlock>
      <DiffBlock label="added edges" tone="ok" count={d.added_edges.length}>
        <EdgeList edges={d.added_edges} labels={labels} tone="ok" />
      </DiffBlock>
      <DiffBlock label="removed nodes" tone="err" count={d.removed_nodes.length}>
        <NodeList nodes={d.removed_nodes} tone="err" />
      </DiffBlock>
      <DiffBlock label="removed edges" tone="err" count={d.removed_edges.length}>
        <EdgeList edges={d.removed_edges} labels={labels} tone="err" />
      </DiffBlock>
      <DiffBlock label="changed nodes" tone="warn" count={changedNodes.length}>
        <NodeList nodes={changedNodes} tone="warn" />
      </DiffBlock>
      <DiffBlock label="changed edges" tone="warn" count={changedEdges.length}>
        <EdgeList edges={changedEdges} labels={labels} tone="warn" />
      </DiffBlock>
    </div>
  );
}

function DiffBlock({ label, tone, count, children }: { label: string; tone: ForensicsTone; count: number; children: ReactNode }): JSX.Element {
  return (
    <div className={`forensics-replay-list forensics-tone-${tone}`}>
      <span className="forensics-diff-caption">
        {label} {"\u00b7"} {count}
      </span>
      {count === 0 ? <div className="forensics-diff-empty">none.</div> : children}
    </div>
  );
}
