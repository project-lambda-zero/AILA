/** Platform task queue with truthful destructive-action scope. The existing
 * queue-depth API supplies a current queued count for drain confirmation; the
 * requeue endpoint's 24-hour window is confirmed without pretending the
 * all-time failed count is its eligible population. */
import { useMemo } from "react";
import type { JSX } from "react";
import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "../../../api/client";
import { asRecord, readNum } from "../../../api/parse";
import type { ModulePageProps } from "../../contract";
import DataPage from "../DataPage";
import { TaskTransitionsDetail } from "../TaskTransitionsDetail";
import { PAGE_CONFIGS } from "../configs";

const BASE_CONFIG = PAGE_CONFIGS["admin:task-queue"];

export default function TaskQueuePage(props: ModulePageProps): JSX.Element {
  const queueDepth = useQuery({
    queryKey: ["admin", "task-queue", "queue-depth-confirmation"],
    queryFn: async () => {
      const depth = asRecord(await apiFetch<unknown>("/tasks/queue-depth"));
      return depth ? readNum(depth, "queued") : null;
    },
    refetchInterval: 10_000,
  });
  const queuedCount = queueDepth.data ?? null;
  const config = useMemo(() => ({
    ...BASE_CONFIG,
    pageActions: BASE_CONFIG.pageActions?.map((action) => {
      if (action.label !== "drain" || queuedCount === null) return action;
      return {
        ...action,
        confirm: `${action.confirm ?? "Drain the queue?"} Current queue depth: ${queuedCount} queued ${queuedCount === 1 ? "task" : "tasks"}.`,
      };
    }),
  }), [queuedCount]);

  return (
    <DataPage
      config={config}
      configKey="admin:task-queue"
      {...props}
      toolbarExtra={queuedCount === null ? null : (
        <span className="text-xs text-muted-foreground">
          {queuedCount} queued {queuedCount === 1 ? "task" : "tasks"}
        </span>
      )}
      detailBody={(row) => <TaskTransitionsDetail row={row} />}
    />
  );
}
