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
import type { JSX } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { apiErrDetail } from "../../api/parse";
import { useFindingWorkflowStates } from "../../api/findingWorkflow";
import type { WindowChromeProps } from "../contract";
import { ConsoleWindow } from "../window";
import { Section } from "./admin/kit";
import { WorkflowStateBadge } from "./badges";

function moduleOfState(state: string): string {
  const dot = state.indexOf(".");
  return dot > 0 ? state.slice(0, dot) : "base";
}

const MODULE_ORDER: readonly string[] = ["base", "vr", "malware", "forensics"];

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
      <div className="absolute inset-0 flex flex-col gap-3 overflow-auto bg-background p-4 text-foreground">
        <h2 className="font-mono text-xs tracking-[0.14em] uppercase">{"finding workflow · read-only overview"}</h2>

        {machineQ.isLoading ? (
          <div className="flex items-center justify-center gap-2 p-6 text-sm text-muted-foreground" aria-busy="true">
            <Spinner />
            <span>loading state machine …</span>
          </div>
        ) : machineQ.isError || !def ? (
          <Alert variant="destructive">
            <AlertTitle>Failed to load finding workflow states.</AlertTitle>
            <AlertDescription>{machineQ.error ? apiErrDetail(machineQ.error) : "The state machine response was unavailable."}</AlertDescription>
            <AlertAction><Button type="button" variant="outline" size="sm" onClick={() => void machineQ.refetch()}>Retry finding states</Button></AlertAction>
          </Alert>
        ) : moduleKeys.length === 0 ? (
          <div role="status" className="rounded-md border border-border bg-muted/30 p-6 text-center text-sm text-muted-foreground">
            No finding states are registered. The workflow graph is empty.
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <p className="m-0 text-sm text-muted-foreground">
              State badges are graph nodes; badges after the arrow are legal outbound transitions. States marked terminal have no outbound edges.
            </p>
            {moduleKeys.map((mod) => (
              <Section
                key={mod}
                title={mod === "base" ? "platform base states" : mod + " module extensions"}
                aside={<span className="text-sm text-muted-foreground">{grouped[mod].length + " state(s)"}</span>}
              >
                <div className="flex flex-col gap-2">
                  {grouped[mod].map((state) => {
                    const outs = def.transitions[state] ?? [];
                    return (
                      <div key={state} className="grid gap-3 rounded-md border border-border bg-muted/30 p-2 md:grid-cols-[220px_minmax(0,1fr)]">
                        <div className="flex items-center"><WorkflowStateBadge value={state} /></div>
                        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                          {outs.length === 0 ? (
                            <span className="italic text-muted-foreground">terminal (no outbound transitions)</span>
                          ) : (
                            <>
                              <span className="mr-1 text-sm uppercase tracking-[0.08em] text-muted-foreground" aria-hidden="true">→</span>
                              {outs.map((t) => <WorkflowStateBadge key={t} value={t} />)}
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Section>
            ))}
          </div>
        )}
      </div>
    </ConsoleWindow>
  );
}

export default AdminFindingStatesPage;
