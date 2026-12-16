/** QueueDepthWidget -- task counts by status.
 *
 * GET /tasks/queue-depth returns a map of task status -> count. Only present
 * statuses come back; absent ones are omitted (not zero). We render every
 * present status in the canonical order below, colored by tone. */

import type { JSX } from "react";
import { useQuery } from "@tanstack/react-query";

import { useIsGodTierAdmin } from "../../api/admin";
import { apiFetch } from "../../api/client";
import { css } from "../css";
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

const ROOT = css(
  "flex:1;min-height:0;display:flex;flex-direction:column;overflow:auto;" +
  "padding:calc(var(--space-1) * 2.5) var(--space-3);background:var(--surface-card);" +
  "font-family:var(--font-mono);color:var(--text-primary);gap:calc(var(--space-1) * 1.5);",
);

const LABEL = css(
  "font-size:12px;letter-spacing:0.12em;text-transform:uppercase;" +
  "color:var(--text-faint);margin-bottom:var(--space-1);",
);

const ROW = css(
  "display:flex;align-items:baseline;justify-content:space-between;gap:var(--space-2);" +
  "font-size:13px;line-height:1.4;",
);

const EMPTY = css("font-size:13px;color:var(--text-faint);padding:calc(var(--space-1) * 1.5) 0;");

export default function QueueDepthWidget(_props: WidgetProps): JSX.Element {
  const isGodTierAdmin = useIsGodTierAdmin();
  const q = useQuery({
    queryKey: ["tasks", "queue-depth"],
    queryFn: () => apiFetch<Record<string, number>>("/tasks/queue-depth"),
    enabled: isGodTierAdmin,
    retry: false,
    staleTime: 15000,
  });

  if (!isGodTierAdmin) {
    return (
      <div style={ROOT}>
        <div style={LABEL}>task queue by status</div>
        <div style={EMPTY}>available to platform admins only</div>
      </div>
    );
  }

  if (q.isLoading) {
    return (
      <div style={ROOT}>
        <div style={LABEL}>task queue by status</div>
        <div style={EMPTY}>loading...</div>
      </div>
    );
  }
  if (q.isError) {
    return (
      <div style={ROOT}>
        <div style={LABEL}>task queue by status</div>
        <div role="alert" style={{ ...EMPTY, color: "var(--status-warn)" }}>
          <span>failed to load{q.error instanceof Error && q.error.message ? `: ${q.error.message}` : ""}</span>
          <button type="button" className="button-ghost" onClick={() => void q.refetch()}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  const map = q.data ?? {};
  const present = CANONICAL.filter((s) => Object.prototype.hasOwnProperty.call(map, s));

  if (present.length === 0) {
    return (
      <div style={ROOT}>
        <div style={LABEL}>task queue by status</div>
        <div style={EMPTY}>no active tasks</div>
      </div>
    );
  }

  return (
    <div style={ROOT}>
      <div style={LABEL}>task queue by status</div>
      {present.map((s) => (
        <div key={s} style={ROW}>
          <span style={{ color: toneFor(s), textTransform: "uppercase", letterSpacing: "0.06em" }}>
            {s}
          </span>
          <span style={{ color: "var(--text-primary)", fontVariantNumeric: "tabular-nums" }}>
            {map[s]}
          </span>
        </div>
      ))}
    </div>
  );
}
