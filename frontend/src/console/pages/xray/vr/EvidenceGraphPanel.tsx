import { useState, type JSX, type KeyboardEvent } from "react";

import {
  VR_EVIDENCE_LAYOUTS,
  useVrEvidenceGraph,
  useVrObservable,
  type VrEvidenceGraphNode,
  type VrEvidenceLayout,
} from "../../../../api/hooks";
import { readStr } from "../../../../api/parse";
import { css } from "../../../css";
import { Dialog } from "../../../ui/Dialog";
import { Panel } from "../../../ui/Panel";
import { QueryState } from "../../../ui/QueryState";
import { StructuredValue } from "../../StructuredValue";
import type { PaneProps } from "../layout";
import { H } from "../theme";

const NODE_WIDTH = 168;
const NODE_HEIGHT = 42;
const GRAPH_PADDING = 100;
const meta = css("font-size:12px;line-height:1.5;color:var(--text-muted);overflow-wrap:anywhere;");
const listReset = css("margin:0;padding:0;list-style:none;");

const NODE_COLOR: Record<string, string> = {
  evidence: H.lav,
  outcome: H.mint,
  finding: H.mint,
  hypothesis: H.cream,
};

function observableKey(node: VrEvidenceGraphNode): string | null {
  return node.kind === "evidence" ? readStr(node.attributes, "observable_key") : null;
}

/** Server-laid-out evidence snapshot with fetch-on-click observable detail. */
export function EvidenceGraphPanel({ pane, invId }: { pane: PaneProps; invId: string | null }): JSX.Element {
  const [layout, setLayout] = useState<VrEvidenceLayout>("concentric");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const graphQ = useVrEvidenceGraph(invId, layout);
  const observableQ = useVrObservable(invId, selectedKey);
  const graph = graphQ.data;
  const nodes = graph?.nodes ?? [];
  const edges = graph?.edges ?? [];

  const xs = nodes.map((node) => node.x);
  const ys = nodes.map((node) => node.y);
  const minX = Math.min(...xs, 0) - GRAPH_PADDING;
  const maxX = Math.max(...xs, 0) + GRAPH_PADDING;
  const minY = Math.min(...ys, 0) - GRAPH_PADDING;
  const maxY = Math.max(...ys, 0) + GRAPH_PADDING;
  const width = Math.max(maxX - minX, 720);
  const height = Math.max(maxY - minY, 420);
  const labels = new Map(nodes.map((node) => [node.id, node.label]));
  const nodesById = new Map(nodes.map((node) => [node.id, node]));

  const inspect = (node: VrEvidenceGraphNode): void => {
    const key = observableKey(node);
    if (key) setSelectedKey(key);
  };
  const onNodeKeyDown = (event: KeyboardEvent<SVGGElement>, node: VrEvidenceGraphNode): void => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    inspect(node);
  };

  return (
    <Panel
      {...pane}
      title="Evidence graph"
      eyebrow="Reasoning, evidence, outcomes"
      status={`${nodes.length} nodes, ${edges.length} edges`}
      actions={(
        <label style={css("display:flex;align-items:center;gap:8px;font-size:14px;color:var(--text-primary);")}>
          Layout
          <select
            aria-label="Evidence graph layout"
            className="ui-input"
            value={layout}
            onChange={(event) => {
              const value = event.target.value;
              const next = VR_EVIDENCE_LAYOUTS.find((candidate) => candidate === value);
              if (next) setLayout(next);
            }}
          >
            {VR_EVIDENCE_LAYOUTS.map((option) => (
              <option key={option} value={option}>{option.charAt(0).toUpperCase() + option.slice(1)}</option>
            ))}
          </select>
        </label>
      )}
      padding="none"
    >
      {graphQ.isError && graph ? (
        <QueryState error={graphQ.error} onRetry={() => { void graphQ.refetch(); }} />
      ) : null}
      <QueryState
        loading={graphQ.isLoading && !graph}
        error={!graph ? graphQ.error : null}
        onRetry={() => { void graphQ.refetch(); }}
        empty={!graphQ.isLoading && !graphQ.isError && nodes.length === 0}
        emptyTitle="No evidence graph yet"
        emptyText="Branches, hypotheses, tool readings, outcomes, and findings appear here as the investigation records them."
      >
        <div style={css("display:flex;flex-direction:column;min-height:0;")}>
          <div tabIndex={0} role="region" aria-label="Scrollable VR evidence graph" style={css("max-width:100%;overflow:auto;background:var(--surface-sunk);")}>
            <svg
              viewBox={`${minX} ${minY} ${width} ${height}`}
              role="img"
              aria-label={`VR evidence graph in ${layout} layout`}
              style={{ display: "block", width: "100%", minWidth: 900, height: "auto", minHeight: 420, background: "var(--surface-sunk)" }}
            >
              {edges.map((edge, index) => {
                const source = nodesById.get(edge.source);
                const target = nodesById.get(edge.target);
                if (!source || !target) return null;
                return (
                  <line
                    key={`${edge.source}-${edge.target}-${edge.kind}-${index}`}
                    x1={source.x}
                    y1={source.y}
                    x2={target.x}
                    y2={target.y}
                    stroke={edge.kind === "refutes" || edge.kind === "rejects" ? H.acc : H.cream}
                    strokeWidth={1}
                    opacity={0.45}
                  />
                );
              })}
              {nodes.map((node) => {
                const key = observableKey(node);
                const selected = key !== null && key === selectedKey;
                const color = NODE_COLOR[node.kind] ?? H.acc;
                return (
                  <g
                    key={node.id}
                    role={key ? "button" : undefined}
                    tabIndex={key ? 0 : undefined}
                    aria-label={key ? `Inspect observable ${node.label}` : undefined}
                    aria-pressed={key ? selected : undefined}
                    onClick={key ? () => inspect(node) : undefined}
                    onKeyDown={key ? (event) => onNodeKeyDown(event, node) : undefined}
                    style={key ? { cursor: "pointer", outline: "none" } : undefined}
                  >
                    <title>{`${node.kind}: ${node.label}${node.state ? ` (${node.state})` : ""}`}</title>
                    <rect
                      x={node.x - NODE_WIDTH / 2}
                      y={node.y - NODE_HEIGHT / 2}
                      width={NODE_WIDTH}
                      height={NODE_HEIGHT}
                      rx={4}
                      fill="var(--surface-card)"
                      stroke={selected ? H.mint : color}
                      strokeWidth={selected ? 3 : 1.5}
                    />
                    <text x={node.x} y={node.y + 5} fill={color} fontSize={13} fontFamily="var(--font-sans,system-ui)" textAnchor="middle" pointerEvents="none">
                      {node.label.length > 28 ? `${node.label.slice(0, 27)}…` : node.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
          <section aria-label="Evidence graph nodes" style={css("padding:12px 14px;border-top:1px solid var(--border-faint);")}>
            <h3 style={css("margin:0 0 8px;font-size:16px;color:var(--text-primary);")}>Evidence nodes</h3>
            <ul style={{ ...listReset, display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,230px),1fr))", gap: 8 }}>
              {nodes.map((node) => {
                const key = observableKey(node);
                return (
                  <li key={`label-${node.id}`} style={css("padding:8px 10px;border-left:2px solid var(--border-soft);font-size:14px;line-height:1.5;overflow-wrap:anywhere;")}>
                    <span style={meta}>{node.kind.replace(/_/g, " ")}{node.state ? `, ${node.state}` : ""}</span>
                    {key ? (
                      <button className="ui-button ui-button--quiet" type="button" onClick={() => inspect(node)} style={css("display:block;width:100%;padding:4px 0;text-align:left;overflow-wrap:anywhere;")}>
                        Inspect {node.label}
                      </button>
                    ) : <div style={css("color:var(--text-primary);")}>{node.label}</div>}
                  </li>
                );
              })}
            </ul>
          </section>
          {edges.length > 0 ? (
            <details style={css("margin:0 14px 14px;font-size:14px;line-height:1.5;")}>
              <summary style={css("min-height:36px;cursor:pointer;color:var(--text-primary);")}>Evidence connections ({edges.length})</summary>
              <ul style={{ ...listReset, marginTop: 8, display: "flex", flexDirection: "column", gap: 8 }}>
                {edges.map((edge, index) => (
                  <li key={`connection-${index}`} style={css("overflow-wrap:anywhere;color:var(--text-primary);")}>
                    {labels.get(edge.source) ?? edge.source} → {labels.get(edge.target) ?? edge.target}
                    <span style={meta}>, {edge.kind.replace(/_/g, " ")}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      </QueryState>
      {selectedKey ? (
        <Dialog title="Observable evidence" onClose={() => setSelectedKey(null)} wide>
          <div style={css("display:flex;flex-direction:column;gap:12px;min-width:0;")}>
            <code style={css("overflow-wrap:anywhere;color:var(--text-primary);")}>{selectedKey}</code>
            <QueryState
              loading={observableQ.isLoading}
              error={observableQ.error}
              onRetry={() => { void observableQ.refetch(); }}
            >
              {observableQ.data ? (
                <>
                  {observableQ.data.branch_id ? <span style={meta}>Recorded by branch {observableQ.data.branch_id}</span> : null}
                  <StructuredValue value={observableQ.data.value} />
                </>
              ) : null}
            </QueryState>
          </div>
        </Dialog>
      ) : null}
    </Panel>
  );
}
