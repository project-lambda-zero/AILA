/** Platform task queue with truthful destructive-action scope. The existing
 * queue-depth API supplies a current queued count for drain confirmation; the
 * requeue endpoint's 24-hour window is confirmed without pretending the
 * all-time failed count is its eligible population. */
import { useMemo } from "react";
import type { JSX } from "react";

import { readNum } from "../../../api/parse";
import { useTaskQueueDepth } from "../../../api/tasks";
import { Button } from "@/components/ui/button";
import type { ModulePageProps } from "../../contract";
import DataPage from "../DataPage";
import { TaskTransitionsDetail } from "../TaskTransitionsDetail";
import { PAGE_CONFIGS } from "../configs";

const BASE_CONFIG = PAGE_CONFIGS["admin:task-queue"];

export default function TaskQueuePage(props: ModulePageProps): JSX.Element {
  const queueDepth = useTaskQueueDepth();
  const queuedCount = !queueDepth.isError && queueDepth.data ? readNum(queueDepth.data, "queued") : null;
  const refetchDepth = queueDepth.refetch;
  const config = useMemo(() => ({
    ...BASE_CONFIG,
    pageActions: BASE_CONFIG.pageActions?.flatMap((action) => {
      if (action.label !== "drain") return [action];
      if (queuedCount === null) return [];
      return [{
        ...action,
        confirm: `${action.confirm ?? "Drain the queue?"} Current queue depth: ${queuedCount} queued ${queuedCount === 1 ? "task" : "tasks"}.`,
        refreshConfirmation: async (): Promise<string | null> => {
          const fresh = await refetchDepth();
          const count = !fresh.isError && fresh.data ? readNum(fresh.data, "queued") : null;
          if (count === null) return null;
          return `${action.confirm ?? "Drain the queue?"} Current queue depth: ${count} queued ${count === 1 ? "task" : "tasks"}.`;
        },
      }];
    }),
  }), [queuedCount, refetchDepth]);

  return (
    <DataPage
      config={config}
      configKey="admin:task-queue"
      {...props}
      toolbarExtra={(
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {queueDepth.isError ? (
            <>
              <span role="alert">Queue depth unavailable; drain is disabled.</span>
              <Button type="button" variant="outline" size="sm" disabled={queueDepth.isFetching} onClick={() => void queueDepth.refetch()}>
                {queueDepth.isFetching ? "Retrying…" : "Retry queue depth"}
              </Button>
            </>
          ) : queuedCount === null ? (
            <span role="status">Loading current queue depth…</span>
          ) : (
            <span>{queuedCount} queued {queuedCount === 1 ? "task" : "tasks"}</span>
          )}
        </div>
      )}
      detailBody={(row) => <TaskTransitionsDetail row={row} />}
    />
  );
}
