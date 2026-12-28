import type { JSX } from "react";
import { useQuery } from "@tanstack/react-query";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";

import { apiFetch } from "../../api/client";
import { StructuredData } from "../StructuredData";
import { displayAuditActor, formatTimestamp, humanizeAction, StatusBadge } from "./badges";

interface TimelineEvent {
  created_at?: string;
  stage?: string;
  action?: string;
  status?: string;
  target?: string;
  user_id?: string;
  user_name?: string | null;
  run_id?: string;
  details?: Record<string, unknown> | null;
  [key: string]: unknown;
}

/**
 * EventTimeline -- newest-first activity history for one entity, rendered in
 * the DataPage detail panel when a config declares `detailEvents`. Feeds off
 * paginated audit-style envelopes ({items:[...], total}) such as
 * /audit/events?run_id=...; each row shows when/what/status/who.
 */
export function EventTimeline({
  endpoint,
  itemsKey = "items",
}: {
  endpoint: string;
  itemsKey?: string;
}): JSX.Element {
  const q = useQuery({
    queryKey: ["detail-events", endpoint, itemsKey],
    queryFn: async () => {
      const data = await apiFetch<Record<string, unknown>>(endpoint);
      const arr = Array.isArray(data)
        ? data
        : Array.isArray(data[itemsKey])
          ? (data[itemsKey] as unknown[])
          : [];
      return (arr as TimelineEvent[]).slice().sort((a, b) => {
        const aTime = Date.parse(a.created_at ?? "");
        const bTime = Date.parse(b.created_at ?? "");
        if (!Number.isNaN(aTime) && !Number.isNaN(bTime)) return bTime - aTime;
        if (!Number.isNaN(aTime)) return -1;
        if (!Number.isNaN(bTime)) return 1;
        return (b.created_at ?? "").localeCompare(a.created_at ?? "");
      });
    },
    retry: false,
  });

  if (q.isLoading) {
    return (
      <div role="status" className="flex flex-col gap-2 border-t border-border pt-2 text-[13px] text-muted-foreground">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
        <span>loading events…</span>
      </div>
    );
  }
  if (q.isError) {
    return (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-wrap items-center gap-2 text-destructive">
          <span className="flex-1">Could not load events.</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void q.refetch()}>Retry</Button>
        </AlertDescription>
      </Alert>
    );
  }
  const events = q.data ?? [];
  if (events.length === 0) {
    return (
      <Empty className="min-h-28 border border-dashed border-border">
        <EmptyHeader><EmptyTitle className="font-mono text-sm font-normal">No activity yet. Events for this record will appear here.</EmptyTitle></EmptyHeader>
      </Empty>
    );
  }

  return (
    <section aria-label="Activity" className="flex flex-col gap-1.5 border-t border-border pt-2">
      <h3 className="m-0 text-xs font-normal uppercase tracking-widest text-muted-foreground">activity</h3>
      <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
        {events.map((ev, i) => {
          const timestamp = typeof ev.created_at === "string" ? formatTimestamp(ev.created_at) : "";
          const action = ev.action ? humanizeAction(ev.action) : ev.target ?? "";
          return (
            <li
              key={`${ev.created_at ?? ""}-${ev.stage ?? ""}-${ev.run_id ?? ""}-${i}`}
              className="rounded-md border border-border bg-card px-1.5 py-1 text-[13px] text-card-foreground"
            >
              <div className="flex flex-wrap items-center gap-2">
                <time dateTime={typeof ev.created_at === "string" ? ev.created_at : undefined} className="whitespace-nowrap text-muted-foreground tabular-nums">
                  {timestamp || "Time not recorded"}
                </time>
                <span className="text-[13px] uppercase tracking-wider text-muted-foreground">{ev.stage ?? ""}</span>
                <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-foreground">
                  {action || "Event recorded"}
                </span>
                <StatusBadge value={ev.status} />
                <span className="whitespace-nowrap text-muted-foreground">{displayAuditActor(ev)}</span>
              </div>
              {ev.details && Object.keys(ev.details).length > 0 ? (
                <details className="mt-1">
                  <summary className="cursor-pointer text-muted-foreground">View event details</summary>
                  <StructuredData label="Event details" value={ev.details} detail />
                </details>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
