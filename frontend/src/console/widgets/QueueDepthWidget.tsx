/** QueueDepthWidget -- task counts by status.
 *
 * GET /tasks/queue-depth returns a map of task status -> count. Only present
 * statuses come back; absent ones are omitted (not zero). We render every
 * present status in the canonical order below, colored by tone. */

import type { JSX } from "react";
import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "../../api/client";
import { QueryState } from "../ui";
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
  if (status === "running") return "var(--status-info)";
  if (status === "failed" || status === "dead_letter") return "var(--status-warn)";
  if (status === "done") return "var(--status-ok)";
  return "var(--text-muted)";
}

export default function QueueDepthWidget(_props: WidgetProps): JSX.Element {
  const q = useQuery({
    queryKey: ["tasks", "queue-depth"],
    queryFn: () => apiFetch<Record<string, number>>("/tasks/queue-depth"),
    staleTime: 15000,
  });
  const hasData = q.data !== undefined;
  const map = q.data ?? {};
  const present = [
    ...CANONICAL.filter((status) => Object.prototype.hasOwnProperty.call(map, status)),
    ...Object.keys(map).filter((status) => !CANONICAL.includes(status)).sort(),
  ];

  return (
    <div className="widget-body" role="region" aria-label="Queue depth content" tabIndex={0}>
      {q.isError && hasData ? (
        <div className="widget-body__notice" role="alert">
          <p>Refresh failed. Showing the last loaded queue counts.</p>
          <button type="button" className="widget-button" onClick={() => void q.refetch()}>Retry</button>
        </div>
      ) : null}
      <QueryState
        loading={q.isLoading && !hasData}
        error={q.isError && !hasData ? "Could not load task queue counts. Check the connection and try again." : null}
        empty={hasData && present.length === 0}
        emptyTitle="No active tasks"
        emptyText="The queue did not report any task statuses."
        onRetry={() => void q.refetch()}
      >
        <dl className="widget-body__rows">
          {present.map((status) => (
            <div key={status} className="widget-body__row">
              <dt><span className="widget-status" style={{ color: toneFor(status) }}>{status.replaceAll("_", " ")}</span></dt>
              <dd>{map[status]}</dd>
            </div>
          ))}
        </dl>
      </QueryState>
    </div>
  );
}
