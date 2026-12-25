import { useEffect, useMemo, useRef } from "react";
import type { JSX } from "react";

import { apiErrDetail } from "../../api/parse";
import { useTaskTransitions } from "../../api/tasks";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { KvGrid } from "./admin/kit";
import StructuredValue from "./StructuredValue";
import { WorkflowHistoryTimeline } from "./WorkflowHistoryTimeline";
import type { WorkflowHistoryEntry } from "./WorkflowHistoryTimeline";

/** Admin task detail with ordered workflow audit history. Existing DataPage
 * transition actions remain in the detail header. */
export function TaskTransitionsDetail({ row }: { row: Record<string, unknown> }): JSX.Element {
  const taskId = String(row["task_id"] ?? "");
  const q = useTaskTransitions(taskId);
  const status = String(row["status"] ?? "");
  const previousStatus = useRef(status);
  useEffect(() => {
    if (previousStatus.current === status) return;
    previousStatus.current = status;
    void q.refetch();
  }, [status, q.refetch]);

  const entries = useMemo<WorkflowHistoryEntry[]>(() => (q.data ?? []).map((transition) => ({
    key: `${transition.run_id}:${transition.seq}`,
    sequence: transition.seq,
    fromState: transition.from_state,
    toState: transition.to_state,
    happenedAt: transition.happened_at,
    event: transition.event,
    durationMs: transition.duration_ms,
    errorClass: transition.error_class,
    errorMessage: transition.error_message,
  })), [q.data]);

  return (
    <div className="col-span-full flex min-w-0 flex-col gap-3">
      <KvGrid rows={Object.entries(row).map(([key, value]) => [key.replaceAll("_", " "), <StructuredValue key={key} value={value} />])} />
      <div className="flex flex-col gap-2">
        <div className="font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground">task transitions{entries.length > 0 ? ` (${entries.length})` : ""}</div>
        {q.isLoading ? (
          <div className="flex items-center gap-2 font-mono text-sm text-muted-foreground" aria-busy="true"><Spinner /><span>loading transitions…</span></div>
        ) : q.error ? (
          <Alert variant="destructive">
            <AlertTitle>could not load task transitions</AlertTitle>
            <AlertDescription>{apiErrDetail(q.error)}</AlertDescription>
          </Alert>
        ) : entries.length === 0 ? (
          <Empty className="min-h-20 p-3"><EmptyHeader><EmptyTitle>no transitions recorded</EmptyTitle></EmptyHeader></Empty>
        ) : (
          <WorkflowHistoryTimeline entries={entries} />
        )}
      </div>
    </div>
  );
}
