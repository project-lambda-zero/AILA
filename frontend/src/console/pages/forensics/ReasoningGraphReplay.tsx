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
import { ChevronLeft, ChevronRight } from "lucide-react";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";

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

  if (graphs.isLoading) return (
    <div className="forensics-empty-note gap-2" role="status">
      <Spinner aria-hidden="true" />
      <span>{"loading…"}</span>
    </div>
  );
  if (graphs.isError) {
    return (
      <Alert variant="destructive" className="forensics-empty-note forensics-query-error tone-err">
        <AlertDescription className="forensics-query-error-message">
          could not load reasoning-graphs: {graphs.error instanceof Error ? graphs.error.message : "request failed"}
        </AlertDescription>
        <AlertAction className="static">
          <CtlBtn label="Retry" ariaLabel="Retry reasoning graphs" tone="accent" onClick={() => void graphs.refetch()} />
        </AlertAction>
      </Alert>
    );
  }
  if (snapshots.length === 0) return (
    <Empty className="forensics-empty-note border-0">
      <EmptyHeader><EmptyTitle>no reasoning graphs recorded.</EmptyTitle></EmptyHeader>
    </Empty>
  );

  const foundIdx = snapshots.findIndex((s) => s.step_number === selStep);
  const idx = foundIdx === -1 ? snapshots.length - 1 : foundIdx;
  const cur = snapshots[idx];
  const currentStepNumbers = new Set(snapshots.map((snapshot) => snapshot.step_number));
  const toStep = diffTo !== null && currentStepNumbers.has(diffTo) ? diffTo : cur.step_number;
  const adjacentStep = snapshots[Math.max(0, idx - 1)].step_number;
  const fromStep = diffFrom !== null && currentStepNumbers.has(diffFrom) ? diffFrom : adjacentStep;
  const stepOptions = snapshots.map((s) => ({ value: String(s.step_number), label: `step ${s.step_number}` }));

  return (
    <div className="forensics-replay">
      <Panel title="reasoning graph replay" tag={`step ${cur.step_number} \u00b7 ${idx + 1} of ${snapshots.length}`}>
        <div className="forensics-replay-content">
          <div className="forensics-replay-controls">
            <CtlBtn
              label={<><ChevronLeft aria-hidden="true" />prev</>}
              ariaLabel="Previous graph step"
              disabled={idx === 0}
              onClick={() => setSelStep(snapshots[idx - 1].step_number)}
            />
            <input
              type="range"
              min={0}
              max={snapshots.length - 1}
              value={idx}
              onChange={(e) => setSelStep(snapshots[Number(e.target.value)].step_number)}
              aria-label="reasoning graph step"
              className="forensics-replay-range accent-primary"
            />
            <CtlBtn
              label={<>next<ChevronRight aria-hidden="true" /></>}
              ariaLabel="Next graph step"
              disabled={idx === snapshots.length - 1}
              onClick={() => setSelStep(snapshots[idx + 1].step_number)}
            />
          </div>
          <div className="forensics-step-chips" aria-label="Reasoning graph steps">
            {snapshots.map((snapshot, index) => (
              <Button
                key={snapshot.id}
                type="button"
                variant={index === idx ? "default" : "outline"}
                size="icon-sm"
                aria-label={`Graph step ${snapshot.step_number}`}
                aria-pressed={index === idx}
                title={snapshot.strategy_family}
                onClick={() => setSelStep(snapshot.step_number)}
              >
                {snapshot.step_number}
              </Button>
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
            <Empty className="forensics-empty-note border-0">
              <EmptyHeader><EmptyTitle>pick two different steps to compare.</EmptyTitle></EmptyHeader>
            </Empty>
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
        {snapshot.nodes.length === 0 ? (
          <Empty className="forensics-empty-note border-0">
            <EmptyHeader><EmptyTitle>no nodes.</EmptyTitle></EmptyHeader>
          </Empty>
        ) : <NodeList nodes={snapshot.nodes} />}
      </div>
      <div className="forensics-replay-list">
        <span className="forensics-detail-caption">edges</span>
        {snapshot.edges.length === 0 ? (
          <Empty className="forensics-empty-note border-0">
            <EmptyHeader><EmptyTitle>no edges.</EmptyTitle></EmptyHeader>
          </Empty>
        ) : <EdgeList edges={snapshot.edges} labels={labels} />}
      </div>
    </div>
  );
}

function NodeList({ nodes, tone = "accent" }: { nodes: ReasoningGraphNode[]; tone?: ForensicsTone | "accent" }): JSX.Element {
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <Accordion
      className={`forensics-replay-list forensics-tone-${tone}`}
      value={openId ? [openId] : []}
      onValueChange={(values: string[]) => setOpenId(values.at(-1) ?? null)}
    >
      {nodes.map((node) => {
        const attrCount = Object.keys(node.attributes).length;
        return (
          <AccordionItem key={node.id} value={node.id} className="forensics-graph-node border-0" disabled={attrCount === 0}>
            <AccordionTrigger className="forensics-graph-node-button" disabled={attrCount === 0}>
              <span className="forensics-graph-kind">{node.kind}</span>
              <span className="forensics-graph-label">{node.label || node.id}</span>
              <span className="forensics-graph-meta">{attrCount ? `${attrCount} attr` : node.id.slice(0, 12)}</span>
            </AccordionTrigger>
            <AccordionContent className="forensics-graph-node-detail">
              <DictPanel data={node.attributes} initialOpen />
            </AccordionContent>
          </AccordionItem>
        );
      })}
    </Accordion>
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

  if (diff.isLoading) return (
    <div className="forensics-empty-note gap-2" role="status">
      <Spinner aria-hidden="true" />
      <span>{"loading diff…"}</span>
    </div>
  );
  if (diff.isError) {
    return (
      <Alert variant="destructive" className="forensics-empty-note forensics-query-error tone-err">
        <AlertDescription className="forensics-query-error-message">
          could not load diff: {diff.error instanceof Error ? diff.error.message : "request failed"}
        </AlertDescription>
        <AlertAction className="static">
          <CtlBtn label="Retry" ariaLabel="Retry reasoning graph diff" tone="accent" onClick={() => void diff.refetch()} />
        </AlertAction>
      </Alert>
    );
  }
  const d = diff.data;
  if (!d) return (
    <Empty className="forensics-empty-note border-0">
      <EmptyHeader><EmptyTitle>no diff.</EmptyTitle></EmptyHeader>
    </Empty>
  );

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
      {count === 0 ? (
        <Empty className="forensics-diff-empty min-h-0 flex-none gap-1 border-0 p-2">
          <EmptyHeader><EmptyTitle>none.</EmptyTitle></EmptyHeader>
        </Empty>
      ) : children}
    </div>
  );
}
