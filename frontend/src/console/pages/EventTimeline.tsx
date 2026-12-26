import type { JSX } from "react";
import { useId } from "react";
import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "../../api/client";
import { QueryState } from "../ui";
import { StructuredValue } from "./StructuredValue";

interface TimelineEvent {
  created_at?: string;
  stage?: string;
  action?: string;
  status?: string;
  target?: string;
  user_id?: string;
  run_id?: string;
  details?: Record<string, unknown> | null;
  [key: string]: unknown;
}

function EventTime({ value }: { value?: string }): JSX.Element {
  if (!value) return <span className="ui-timeline__time">Time not recorded</span>;
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) return <span className="ui-timeline__time">{value}</span>;
  const date = new Date(timestamp);
  return <time className="ui-timeline__time" dateTime={date.toISOString()}>{date.toLocaleString()}</time>;
}

/** Newest-first, readable activity history with retryable query states. */
export function EventTimeline({
  endpoint,
  itemsKey = "items",
}: {
  endpoint: string;
  itemsKey?: string;
}): JSX.Element {
  const headingId = useId();
  const q = useQuery({
    queryKey: ["detail-events", endpoint, itemsKey],
    queryFn: async () => {
      const data = await apiFetch<Record<string, unknown>>(endpoint);
      const items = Array.isArray(data) ? data : Array.isArray(data[itemsKey]) ? data[itemsKey] : [];
      return (items as TimelineEvent[]).slice().sort((a, b) => {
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

  const events = q.data ?? [];
  const hasEvents = events.length > 0;
  const retry = () => { void q.refetch(); };

  return (
    <section className="ui-timeline" aria-labelledby={headingId}>
      <h3 id={headingId}>Activity</h3>
      {q.isFetching && hasEvents && !q.isError ? <p className="ui-inline-status" role="status">Refreshing activity…</p> : null}
      {q.isError && hasEvents ? <QueryState error={q.error} onRetry={retry} /> : null}
      <QueryState
        loading={q.isLoading}
        error={q.isError && !hasEvents ? q.error : null}
        empty={!q.isLoading && !q.isError && !hasEvents}
        emptyTitle="No activity yet"
        emptyText="Events for this record will appear here."
        onRetry={retry}
      >
        <ol className="ui-timeline__list">
          {events.map((event, index) => {
            const action = event.action?.trim() || event.target?.trim() || "Event recorded";
            return (
              <li key={`${event.created_at ?? ""}-${event.stage ?? ""}-${event.run_id ?? ""}-${index}`}>
                <article className="ui-timeline__event">
                  <header className="ui-timeline__event-header">
                    <EventTime value={event.created_at} />
                    {event.status ? <span className="ui-timeline__status">Status: <strong>{event.status}</strong></span> : null}
                  </header>
                  <p className="ui-timeline__message">{action}</p>
                  {event.stage ? <p className="ui-timeline__stage">Stage: {event.stage}</p> : null}
                  {event.action && event.target ? <p className="ui-timeline__target">Target: {event.target}</p> : null}
                  {event.user_id || event.run_id ? (
                    <dl className="ui-timeline__meta">
                      {event.user_id ? <div><dt>Actor</dt><dd>{event.user_id}</dd></div> : null}
                      {event.run_id ? <div><dt>Run ID</dt><dd>{event.run_id}</dd></div> : null}
                    </dl>
                  ) : null}
                  {event.details && Object.keys(event.details).length > 0 ? (
                    <details className="ui-value-disclosure">
                      <summary>View event details</summary>
                      <StructuredValue value={event.details} />
                    </details>
                  ) : null}
                </article>
              </li>
            );
          })}
        </ol>
      </QueryState>
    </section>
  );
}
