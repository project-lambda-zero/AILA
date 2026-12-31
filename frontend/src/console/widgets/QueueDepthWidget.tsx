/** QueueDepthWidget -- task counts by status.
 *
 * GET /tasks/queue-depth returns a map of task status -> count. Only present
 * statuses come back; absent ones are omitted (not zero). We render every
 * present status in the canonical order below, colored by tone. */

import type { JSX } from "react";

import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { useIsGodTierAdmin } from "../../api/admin";
import { useTaskQueueDepth } from "../../api/tasks";
import type { WidgetProps } from "./types";

const CANONICAL: readonly string[] = [
  "queued",
  "waiting",
  "running",
  "paused",
  "done",
  "failed",
  "cancelled",
  "dead_letter",
];

function toneFor(status: string): string {
  if (status === "running") return "border-chart-2/40 text-chart-2";
  if (status === "failed" || status === "dead_letter") return "border-chart-4/40 text-chart-4";
  if (status === "done") return "border-chart-3/40 text-chart-3";
  return "text-muted-foreground";
}

export default function QueueDepthWidget(_props: WidgetProps): JSX.Element {
  const isGodTierAdmin = useIsGodTierAdmin();
  const q = useTaskQueueDepth(isGodTierAdmin);

  if (!isGodTierAdmin) {
    return (
      <Card className="min-h-0 flex-1 gap-1.5 overflow-auto rounded-none p-2.5 font-mono ring-0">
        <div className="mb-1 text-xs uppercase tracking-[0.12em] text-muted-foreground">task queue by status</div>
        <Empty className="min-h-0 items-start justify-center gap-0 rounded-none p-1.5 text-left">
          <EmptyHeader className="max-w-none items-start">
            <EmptyTitle className="font-mono text-xs font-normal text-muted-foreground">available to platform admins only</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </Card>
    );
  }

  if (q.isLoading) {
    return (
      <Card className="min-h-0 flex-1 gap-1.5 overflow-auto rounded-none p-2.5 font-mono ring-0">
        <div className="mb-1 text-xs uppercase tracking-[0.12em] text-muted-foreground">task queue by status</div>
        <div className="flex flex-col gap-2" role="status">
          <span className="sr-only">loading...</span>
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-5/6" />
          <Skeleton className="h-3.5 w-2/3" />
        </div>
      </Card>
    );
  }
  if (q.isError && !q.data) {
    return (
      <Card className="min-h-0 flex-1 gap-1.5 overflow-auto rounded-none p-2.5 font-mono ring-0">
        <div className="mb-1 text-xs uppercase tracking-[0.12em] text-muted-foreground">task queue by status</div>
        <Alert variant="destructive" className="border-destructive/30 bg-transparent px-2 py-1.5">
          <AlertDescription className="text-xs">
            failed to load{q.error instanceof Error && q.error.message ? `: ${q.error.message}` : ""}
          </AlertDescription>
          <AlertAction>
            <Button type="button" variant="outline" size="sm" onClick={() => void q.refetch()}>
              Retry
            </Button>
          </AlertAction>
        </Alert>
      </Card>
    );
  }

  const map = q.data ?? {};
  const present = CANONICAL.filter((s) => Object.prototype.hasOwnProperty.call(map, s));

  if (present.length === 0) {
    return (
      <Card className="min-h-0 flex-1 gap-1.5 overflow-auto rounded-none p-2.5 font-mono ring-0">
        <div className="mb-1 text-xs uppercase tracking-[0.12em] text-muted-foreground">task queue by status</div>
        <Empty className="min-h-0 items-start justify-center gap-0 rounded-none p-1.5 text-left">
          <EmptyHeader className="max-w-none items-start">
            <EmptyTitle className="font-mono text-xs font-normal text-muted-foreground">no active tasks</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </Card>
    );
  }

  return (
    <Card className="min-h-0 flex-1 gap-1.5 overflow-auto rounded-none p-2.5 font-mono ring-0">
      <div className="mb-1 text-xs uppercase tracking-[0.12em] text-muted-foreground">task queue by status</div>
      {q.isError ? (
        <Alert variant="destructive" className="border-destructive/30 bg-transparent px-2 py-1.5">
          <AlertDescription className="text-xs">
            Refresh failed. Showing counts from {new Date(q.dataUpdatedAt).toLocaleString()}.
          </AlertDescription>
          <AlertAction>
            <Button type="button" variant="outline" size="sm" disabled={q.isFetching} onClick={() => void q.refetch()}>Retry</Button>
          </AlertAction>
        </Alert>
      ) : null}
      {present.map((status) => (
        <div key={status} className="flex items-center justify-between gap-2 text-[13px] leading-snug">
          <Badge variant="outline" className={`font-mono text-[11px] font-normal uppercase ${toneFor(status)}`}>
            {status}
          </Badge>
          <span className="text-foreground tabular-nums">{map[status]}</span>
        </div>
      ))}
    </Card>
  );
}
