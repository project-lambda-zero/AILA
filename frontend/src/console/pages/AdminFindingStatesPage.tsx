/**
 * Admin read-only overview of the finding-workflow state machine.
 *
 * The backend platform owns the base states (new / investigating / mitigated /
 * verified / closed) and each production module contributes module-prefixed
 * extensions (vr.* / malware.* / forensics.*). This page fetches the merged
 * view -- GET /findings/workflow/states with no module filter -- so an admin
 * can inspect every registered state and its legal outbound edges in one
 * place. Editing is intentionally NOT surfaced here; state transitions happen
 * per-finding on the module's findings view, gated by role and the module-
 * scoped transition graph.
 */
import type { CSSProperties, JSX } from "react";

import { useFindingWorkflowStates } from "../../api/findingWorkflow";
import type { WindowChromeProps } from "../contract";
import { css } from "../css";
import { Panel, QueryState } from "../ui";
import { ConsoleWindow } from "../window";
import { WorkflowStateBadge } from "./badges";

function moduleOfState(state: string): string {
  const dot = state.indexOf(".");
  return dot > 0 ? state.slice(0, dot) : "base";
}

const MODULE_ORDER: readonly string[] = ["base", "vr", "malware", "forensics"];

const pageScroll = css("position:absolute;inset:0;overflow:auto;");
const pageBody = css("display:flex;flex-direction:column;gap:var(--space-4);padding:var(--space-4);min-width:0;");
const prose = css(
  "margin:0;max-width:var(--content-measure);font-family:var(--font-sans);font-size:var(--text-prose);line-height:var(--line-height-body);color:var(--text-muted);",
);
const stateList = css("display:flex;flex-direction:column;gap:var(--space-2);min-width:0;");
const stateRow: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 14rem), 1fr))",
  gap: "var(--space-3)",
  padding: "var(--space-3)",
  border: "1px solid var(--border-soft)",
  background: "var(--surface-sunk)",
  borderRadius: "var(--radius-sm)",
  minWidth: 0,
};
const stateGroup = css("display:flex;flex-direction:column;gap:var(--space-2);align-items:flex-start;min-width:0;");
const stateLabel = css("font-size:var(--text-body);font-weight:var(--weight-semibold);color:var(--text-muted);");
const transitionList = css("display:flex;align-items:center;flex-wrap:wrap;gap:var(--space-2);font-size:var(--text-body);color:var(--text-muted);");
const terminalText = css("font-size:var(--text-body);color:var(--text-muted);");

function moduleTitle(moduleId: string): string {
  if (moduleId === "base") return "Platform base states";
  const label = moduleId === "vr" ? "VR" : moduleId.charAt(0).toUpperCase() + moduleId.slice(1);
  return `${label} module extensions`;
}

function AdminFindingStatesPage(props: WindowChromeProps): JSX.Element {
  const machineQ = useFindingWorkflowStates(null);
  const def = machineQ.data;

  const grouped: Record<string, string[]> = {};
  for (const s of def?.states ?? []) {
    const m = moduleOfState(s);
    (grouped[m] ??= []).push(s);
  }
  const moduleKeys = Object.keys(grouped).sort((a, b) => {
    const ai = MODULE_ORDER.indexOf(a);
    const bi = MODULE_ORDER.indexOf(b);
    if (ai !== bi) return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
    return a.localeCompare(b);
  });

  return (
    <ConsoleWindow
      id={props.windowId}
      kind="page"
      title={props.title}
      isFocused={props.isFocused ?? true}
      onFocus={props.onFocus}
      onClose={props.onBack}
      onMinimize={props.onMinimize}
      isFullscreen={props.isFullscreen}
      onToggleFullscreen={props.onToggleFullscreen}
    >
      <main style={pageScroll}>
        <div style={pageBody}>
          <Panel
            title="Finding workflow states"
            eyebrow="Admin · read-only"
            status={def ? `${def.states.length} states` : undefined}
            actions={(
              <button
                className="ui-button"
                type="button"
                onClick={() => void machineQ.refetch()}
                disabled={machineQ.isFetching}
                style={{ fontSize: "var(--text-body)" }}
              >
                {machineQ.isFetching ? "Refreshing\u2026" : "Refresh"}
              </button>
            )}
          >
            <p style={prose}>
              Review every registered finding state and its legal outbound transitions. State changes are performed
              on each finding and remain governed by its module-specific workflow.
            </p>
          </Panel>

          <QueryState
            loading={machineQ.isLoading}
            error={machineQ.isError ? machineQ.error : null}
            empty={!def || def.states.length === 0}
            emptyTitle="No workflow states"
            emptyText="The platform returned no finding workflow states. Retry the request."
            onRetry={() => void machineQ.refetch()}
          >
            {def ? moduleKeys.map((mod) => (
              <Panel
                key={mod}
                title={moduleTitle(mod)}
                status={`${grouped[mod].length} state${grouped[mod].length === 1 ? "" : "s"}`}
              >
                <div style={stateList}>
                  {grouped[mod].map((state) => {
                    const outs = def.transitions[state] ?? [];
                    return (
                      <div key={state} style={stateRow}>
                        <div style={stateGroup}>
                          <span style={stateLabel}>Current state</span>
                          <WorkflowStateBadge value={state} />
                        </div>
                        <div style={stateGroup}>
                          <span style={stateLabel}>Allowed next states</span>
                          <div style={transitionList}>
                            {outs.length === 0 ? (
                              <span style={terminalText}>Terminal state; no outbound transitions.</span>
                            ) : outs.map((target) => (
                              <WorkflowStateBadge key={target} value={target} />
                            ))}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Panel>
            )) : null}
          </QueryState>
        </div>
      </main>
    </ConsoleWindow>
  );
}

export default AdminFindingStatesPage;
