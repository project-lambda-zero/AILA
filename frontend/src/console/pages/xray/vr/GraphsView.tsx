import { useId, type JSX } from "react";

import { useBranchOp } from "../../../../api/hooks";
import type { Branch } from "../../../../api/types";
import { css } from "../../../css";
import { Panel } from "../../../ui/Panel";
import { QueryState } from "../../../ui/QueryState";
import { PhaseLegend, type NodeState } from "../dispatch";
import type { PaneProps, PaneView } from "../layout";
import { VR_PERSONA_RULES, personaTone, type PersonaRules } from "../persona";
import { H } from "../theme";
import { BranchActions, StrategySpawnForm } from "./BranchOps";
import { HUB, PHASES } from "./constants";
import { EvidenceGraphPanel } from "./EvidenceGraphPanel";

const PERSONA_RULES: PersonaRules = VR_PERSONA_RULES;

// GRAPHS branch lanes: one card per branch with persona, role, turns, status
// and the operator branch controls, followed by the strategy-spawn form.
export function BranchLanes({ pane, invId, branchList }: { pane?: PaneProps; invId: string | null; branchList: readonly Branch[] }): JSX.Element {
  const op = useBranchOp(invId);
  return (
    <Panel {...pane} title="Branch lanes" eyebrow="Agent status and operations" status={`${branchList.length} branches`} padding="none">
      <QueryState empty={branchList.length === 0} emptyTitle="No branches spawned" emptyText="Use the strategy form below to start the first branch, or wait for the investigation engine to spawn one.">
        <ul style={css("list-style:none;margin:0;padding:0;")}>
          {branchList.map((b) => {
            const voice = b.persona_voice ?? "branch";
            const role = PERSONA_RULES.roles[(b.persona_voice ?? "").toLowerCase()] ?? (b.strategy_family ?? "").split(".").pop() ?? "";
            return (
              <li key={b.id} style={css("display:flex;flex-direction:column;gap:10px;padding:12px;border-bottom:1px solid var(--border-faint);")}>
                <div style={css("display:flex;align-items:center;gap:10px;flex-wrap:wrap;")}>
                  <span style={css(`font-size:14px;font-weight:700;color:${personaTone(voice.toUpperCase())};overflow-wrap:anywhere;`)}>{voice}</span>
                  <span style={css("font-size:14px;line-height:1.5;color:var(--text-muted);overflow-wrap:anywhere;")}>{role}</span>
                  <span style={css("flex:1;")} />
                  <span style={css("font-size:12px;color:var(--text-muted);")}>{b.turn_count ?? 0} turns</span>
                  <span style={css("font-size:14px;color:var(--text-muted);")}>{b.status}{b.closed_reason ? ` · ${b.closed_reason}` : ""}{b.promoted ? ", Promoted" : ""}</span>
                </div>
                <BranchActions branch={b} branchList={branchList} op={op} />
              </li>
            );
          })}
        </ul>
      </QueryState>
      <div style={css("padding:12px;")}>
        <StrategySpawnForm invId={invId} branchList={branchList} />
      </div>
    </Panel>
  );
}

// 3 GRAPHS: DISPATCH HUB node graph + evidence snapshot + branch lanes.
export function GraphsView({
  pv,
  invId,
  nodeState,
  branchList,
}: {
  pv: PaneView;
  invId: string | null;
  nodeState: (id: string) => NodeState;
  branchList: readonly Branch[];
}): JSX.Element {
  const graphId = useId();
  const titleId = `${graphId}-title`;
  const descriptionId = `${graphId}-description`;
  const phaseStates = PHASES.map((phase) => ({ phase, state: nodeState(phase.id) }));
  const phaseStateSummary = phaseStates.map(({ phase, state }) => `${phase.label}: ${state}`).join("; ");
  return (
    <div style={css("flex:1;min-height:0;display:flex;flex-direction:column;padding:12px;gap:12px;overflow:auto;")}>
      <Panel {...pv("phasegraph")} title="Dispatch hub" eyebrow="VR investigate hub phase graph" padding="none">
        <div style={css("display:flex;flex-direction:column;height:100%;min-height:0;")}>
          <div tabIndex={0} role="region" aria-label="Scrollable VR investigation phase graph" style={css("overflow:auto;max-width:100%;")}>
            <svg
              viewBox="0 0 1160 420"
              preserveAspectRatio="xMidYMid meet"
              role="img"
              aria-labelledby={`${titleId} ${descriptionId}`}
              style={{ display: "block", width: "100%", minWidth: "72.5rem", height: "auto", aspectRatio: "1160 / 420", background: "var(--surface-sunk)" }}
            >
              <title id={titleId}>VR investigation phase graph</title>
              <desc id={descriptionId}>Dispatch hub connections. Phase states: {phaseStateSummary}.</desc>
            {/* Category Column Headers */}
              <text x={100} y={20} fill="var(--text-muted)" fontSize={14} fontFamily="var(--font-sans, system-ui)" textAnchor="middle">Orchestration</text>
              <text x={470} y={20} fill="var(--text-muted)" fontSize={14} fontFamily="var(--font-sans, system-ui)" textAnchor="middle">Recon and discovery</text>
              <text x={660} y={20} fill="var(--text-muted)" fontSize={14} fontFamily="var(--font-sans, system-ui)" textAnchor="middle">Source and semantic</text>
              <text x={850} y={20} fill="var(--text-muted)" fontSize={14} fontFamily="var(--font-sans, system-ui)" textAnchor="middle">Binary and memory</text>
              <text x={1040} y={20} fill="var(--text-muted)" fontSize={14} fontFamily="var(--font-sans, system-ui)" textAnchor="middle">Synthesis and PoC</text>

            {/* Column Separator Guides */}
            <line x1={180} y1={25} x2={180} y2={405} stroke="var(--border-soft)" strokeDasharray="2 4" />
            <line x1={360} y1={25} x2={360} y2={405} stroke="var(--border-soft)" strokeDasharray="2 4" />
            <line x1={560} y1={25} x2={560} y2={405} stroke="var(--border-soft)" strokeDasharray="2 4" />
            <line x1={750} y1={25} x2={750} y2={405} stroke="var(--border-soft)" strokeDasharray="2 4" />
            <line x1={940} y1={25} x2={940} y2={405} stroke="var(--border-soft)" strokeDasharray="2 4" />

            {/* Hub to Node Edges */}
            {PHASES.map((p) => {
              const st = nodeState(p.id);
              const col = st === "active" ? H.mint : st === "done" ? H.cream : "var(--border)";
              const targetX = p.x < HUB.x ? p.x + 140 : p.x;
              const targetY = p.y + 15;
              return (
                <line
                  key={`l-${p.id}`}
                  x1={HUB.x}
                  y1={HUB.y}
                  x2={targetX}
                  y2={targetY}
                  stroke={col}
                  strokeWidth={st === "active" ? 2 : 1}
                  strokeDasharray={st === "eligible" ? "3 3" : "0"}
                  opacity={st === "eligible" ? 0.75 : 0.9}
                />
              );
            })}

            {/* Central Dispatch Hub */}
            <g>
              <rect x={HUB.x - 80} y={HUB.y - 20} width={160} height={40} rx={4} fill="var(--surface-chrome)" stroke={H.acc} strokeWidth={1.8} />
              <text x={HUB.x} y={HUB.y + 5} fill={H.acc} fontSize={14} fontFamily="var(--font-mono, monospace)" fontWeight="700" textAnchor="middle">vr.investigate.hub</text>
            </g>

            {/* Phase Nodes */}
            {PHASES.map((p) => {
              const st = nodeState(p.id);
              const col = st === "active" ? H.mint : st === "done" ? H.cream : "var(--border)";
              const fill = st === "active"
                ? "color-mix(in srgb,var(--status-ok) 12%,var(--surface-sunk))"
                : st === "done"
                  ? "var(--surface-chrome)"
                  : "var(--surface-sunk)";
              const txt = st === "eligible" ? "var(--text-muted)" : col;
              return (
                <g key={p.id}>
                  <rect
                    x={p.x}
                    y={p.y}
                    width={140}
                    height={30}
                    rx={3}
                    fill={fill}
                    stroke={col}
                    strokeWidth={st === "active" ? 1.8 : 1}
                    strokeDasharray={st === "eligible" ? "3 3" : "0"}
                  />
                  <text
                    x={p.x + 70}
                    y={p.y + 20}
                    fill={txt}
                    fontSize={14}
                    fontFamily="var(--font-mono, monospace)"
                    textAnchor="middle"
                  >
                    {p.label}
                  </text>
                </g>
              );
            })}
            </svg>
          </div>
          <PhaseLegend />
          <ul aria-label="Investigation phase states" style={css("flex:0 0 auto;display:flex;flex-wrap:wrap;gap:6px 20px;margin:0;padding:8px 12px 12px;list-style:none;font-size:14px;line-height:1.5;color:var(--text-primary);")}>
            {phaseStates.map(({ phase, state }) => (
              <li key={phase.id} style={css("overflow-wrap:anywhere;")}>
                {phase.label}: <strong>{state}</strong>
              </li>
            ))}
          </ul>
        </div>
      </Panel>
      <EvidenceGraphPanel pane={pv("evidence")} invId={invId} />
      <BranchLanes pane={pv("lanes")} invId={invId} branchList={branchList} />
    </div>
  );
}
