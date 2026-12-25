import { useEffect, useMemo, useRef } from "react";
import type { JSX } from "react";

import { useFindingWorkflow } from "../../api/findingWorkflow";
import { apiErrDetail } from "../../api/parse";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { WorkflowStateBadge } from "./badges";
import { WorkflowHistoryTimeline } from "./WorkflowHistoryTimeline";
import type { WorkflowHistoryEntry } from "./WorkflowHistoryTimeline";

export interface FindingWorkflowHistoryProps {
  findingId: number | string;
  /** A changed host-row state means its existing transition action completed. */
  observedState?: string | null;
  className?: string;
  headingClassName?: string;
}

/** Current state and chronological history from GET /findings/{id}/workflow.
 * Read-only: module actions and role checks stay in the host detail surface. */
export function FindingWorkflowHistory({ findingId, observedState = null, className, headingClassName }: FindingWorkflowHistoryProps): JSX.Element {
  const q = useFindingWorkflow(findingId);
  const previousObservedState = useRef(observedState);
  useEffect(() => {
    if (previousObservedState.current === observedState) return;
    previousObservedState.current = observedState;
    void q.refetch();
  }, [observedState, q.refetch]);

  const entries = useMemo<WorkflowHistoryEntry[]>(() => (q.data?.history ?? []).map((row, index) => ({
    key: row.id,
    sequence: index + 1,
    fromState: row.previous_state,
    toState: row.current_state,
    happenedAt: row.created_at,
    transitionedBy: row.transitioned_by,
    notes: row.notes || null,
  })), [q.data?.history]);
  const currentState = q.data?.current_state ?? observedState;

  return (
    <section aria-label="Finding workflow history" className={className ?? "col-span-full flex min-w-0 flex-col gap-2"}>
      <div className="flex items-center gap-2">
        <div className={headingClassName ?? "font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground"}>
          workflow history{entries.length > 0 ? ` (${entries.length})` : ""}
        </div>
        <span className="flex-1" />
        {currentState ? <WorkflowStateBadge value={currentState} /> : null}
      </div>
      {q.isLoading ? (
        <div className="flex items-center gap-2 font-mono text-sm text-muted-foreground" aria-busy="true"><Spinner /><span>loading workflow history…</span></div>
      ) : q.error ? (
        <Alert variant="destructive">
          <AlertTitle>could not load workflow history</AlertTitle>
          <AlertDescription>{apiErrDetail(q.error)}</AlertDescription>
        </Alert>
      ) : entries.length === 0 ? (
        <Empty className="min-h-20 p-3"><EmptyHeader><EmptyTitle>no workflow transitions recorded</EmptyTitle></EmptyHeader></Empty>
      ) : (
        <WorkflowHistoryTimeline entries={entries} />
      )}
    </section>
  );
}
