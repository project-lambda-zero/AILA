import type { JSX } from "react";
import { useQuery } from "@tanstack/react-query";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";

import { apiFetch } from "../../api/client";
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
    queryKey: ["detail-events", endpoint],
    queryFn: async () => {
      const data = await apiFetch<Record<string, unknown>>(endpoint);
      const arr = Array.isArray(data)
        ? data
        : Array.isArray(data[itemsKey])
          ? (data[itemsKey] as unknown[])
          : [];
      return (arr as TimelineEvent[]).slice().sort((a, b) => {
        const ta = a.created_at ?? "";
        const tb = b.created_at ?? "";
        return ta < tb ? 1 : ta > tb ? -1 : 0;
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
    return <Alert variant="destructive"><AlertDescription className="text-destructive">could not load events</AlertDescription></Alert>;
  }
  const events = q.data ?? [];
  if (events.length === 0) {
    return (
      <Empty className="min-h-28 border border-dashed border-border">
        <EmptyHeader><EmptyTitle className="font-mono text-sm font-normal">no events.</EmptyTitle></EmptyHeader>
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
              key={`${ev.created_at ?? ""}-${ev.stage ?? ""}-${i}`}
              className="flex items-center gap-2 rounded-md border border-border bg-card px-1.5 py-1 text-[13px] text-card-foreground"
            >
              <time dateTime={typeof ev.created_at === "string" ? ev.created_at : undefined} className="whitespace-nowrap text-muted-foreground tabular-nums">
                {timestamp}
              </time>
              <span className="text-[13px] uppercase tracking-wider text-muted-foreground">{ev.stage ?? ""}</span>
              <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-foreground">
                {action}
              </span>
              <StatusBadge value={ev.status} />
              <span className="whitespace-nowrap text-muted-foreground">{displayAuditActor(ev)}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
