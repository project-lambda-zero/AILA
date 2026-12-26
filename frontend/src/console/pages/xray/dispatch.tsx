import type { JSX } from "react";

import type { DispatchState } from "../../../api/types";
import { css } from "../../css";
import { QueryState } from "../../ui/QueryState";
import { H, kLabel, kVal, kv } from "./theme";

export type NodeState = "active" | "done" | "eligible";

// Structural hub nodes are not gated dispatch phases.
const STRUCTURAL = { setup: true, oracle: true, emit: true, investigation_ledger: true } as const satisfies Record<string, true>;

// Phase-node state from real dispatch-hub state (visited / current phases,
// aggregated across the investigation's branch cursors) -- never a fabricated
// heuristic. Structural nodes infer their state from real signals: setup /
// oracle / ledger have run once any branch exists; emit only completes when
// the investigation does.
export function nodeStateOf(
  id: string,
  { invRunning, visited, current, branchCount }: { invRunning: boolean; visited: ReadonlySet<string>; current: ReadonlySet<string>; branchCount: number },
): NodeState {
  // Only a running investigation has a live "active" phase; a finished run's
  // current_state is just the last phase it reached -> render as done.
  if (invRunning && current.has(id)) return "active";
  if (visited.has(id) || current.has(id)) return "done";
  if (Object.hasOwn(STRUCTURAL, id)) {
    if (id === "emit") return invRunning ? "eligible" : "done";
    return branchCount > 0 ? "done" : "eligible";
  }
  return "eligible";
}

// Colour key under a phase graph.
export function PhaseLegend(): JSX.Element {
  return (
    <div style={css("flex:0 0 auto;display:flex;flex-wrap:wrap;gap:8px 16px;padding:8px 12px;border-top:1px solid var(--border-soft);font-size:14px;color:var(--text-muted);")}>
      {([["active", H.mint], ["done", H.cream], ["eligible", "var(--text-muted)"], ["gated", H.amber], ["blocked", H.acc]] as const).map(([lbl, c]) => (
        <span key={lbl} style={css("display:flex;align-items:center;gap:5px;")}>
          <span style={css(`width:7px;height:7px;background:${c};border-radius:1px;`)} />{lbl}
        </span>
      ))}
    </div>
  );
}

// Body of the DISPATCH HUB panel: active phase, per-phase gate evaluation and
// the hub-state readout.
export function DispatchHubState({
  dispatchState,
  nodeState,
}: {
  dispatchState: DispatchState | undefined;
  nodeState: (id: string) => NodeState;
}): JSX.Element {
  const activePhase = dispatchState?.current?.[0] ?? dispatchState?.last ?? null;
  return (
    <>
      <div style={kv}>
        <span style={kLabel}>Active phase</span><span style={kVal}>{activePhase ?? "—"}</span>
      </div>
      <div style={css("padding:0 12px 8px;font-size:14px;font-weight:600;color:var(--text-muted);")}>Gate evaluation</div>
      {dispatchState && dispatchState.phases.length > 0 ? (
        dispatchState.phases.map((p) => {
          const st = nodeState(p.id);
          const col = st === "active" ? H.mint : st === "done" ? H.cream : "var(--text-muted)";
          return (
            <div key={p.id} style={css("display:flex;align-items:flex-start;flex-wrap:wrap;gap:4px 12px;padding:8px 12px;font-size:14px;line-height:1.5;")}>
              <span aria-hidden="true" style={css(`width:8px;height:8px;margin-top:6px;flex:0 0 auto;border-radius:1px;background:${col};`)} />
              <span style={css("color:var(--text-primary);overflow-wrap:anywhere;")}>{p.id}</span>
              {p.capability ? <span style={css("font-size:14px;color:var(--text-muted);")}>{p.capability}</span> : null}
              <span style={css("flex:1;")} />
              {p.trust ? <span style={css("font-size:14px;color:var(--text-muted);")}>{p.trust}</span> : null}
              <span style={css(`color:${st === "eligible" ? "var(--text-muted)" : col};font-size:14px;`)}>{st === "done" ? "visited" : st}</span>
            </div>
          );
        })
      ) : (
        <QueryState empty emptyTitle="Dispatch state unavailable" emptyText="Gate decisions will appear when the investigation reports dispatch state." />
      )}
      {dispatchState ? (
        <>
          <div style={css("padding:8px 12px 4px;margin-top:4px;border-top:1px solid var(--border-faint);font-size:14px;font-weight:600;color:var(--text-muted);")}>Hub state</div>
          <div style={kv}>
            <span style={kLabel}>Visited</span><span style={kVal}>{dispatchState.visited.length ? dispatchState.visited.join(", ") : "—"}</span>
            <span style={kLabel}>Last</span><span style={kVal}>{dispatchState.last ?? "—"}</span>
            {dispatchState.reason ? (<><span style={kLabel}>Reason</span><span style={kVal}>{dispatchState.reason}</span></>) : null}
            <span style={kLabel}>Phase trust</span><span style={kVal}>{dispatchState.phase_trust ?? "—"}</span>
            <span style={kLabel}>Replan relax</span><span style={kVal}>{dispatchState.replan_relax ? "Yes" : "No"}</span>
            <span style={kLabel}>Budget</span><span style={kVal}>{dispatchState.budget_exhausted ? "Exhausted" : "Within budget"}</span>
          </div>
        </>
      ) : null}
    </>
  );
}
