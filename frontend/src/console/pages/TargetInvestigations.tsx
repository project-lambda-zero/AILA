/**
 * In-window drill-down for the targets pages: when a target row is selected,
 * its right-hand detail panel lists the investigations scoped to that target
 * (server-side `?target_id=` filter). Clicking an investigation opens the
 * module's X-Ray window bound to that investigation -- same scene to X-Ray,
 * no intermediate list hops.
 */
import type { JSX } from "react";
import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "../../api/client";
import type { Investigation } from "../../api/types";
import { css } from "../css";
import { QueryState } from "../ui";
import { StatusBadge } from "./badges";

export interface TargetInvestigationsProps {
  targetId: string;
  /** List endpoint carrying the `target_id` filter (e.g. "/vr/investigations"). */
  endpoint: string;
  /** Opens the X-Ray for one investigation. Caller wires the module key. */
  onOpenXray: (inv: Investigation) => void;
}

const rootStyle = css("grid-column:1/-1;display:flex;flex-direction:column;gap:var(--space-2);min-width:0;font-family:var(--font-sans);font-size:var(--text-body);");
const listStyle = css("display:flex;flex-direction:column;gap:var(--space-2);margin:0;padding:0;list-style:none;");
const invRowStyle = css(
  "display:flex;align-items:center;flex-wrap:wrap;gap:var(--space-2);width:100%;min-height:40px;padding:var(--space-2) var(--space-3);border:1px solid var(--border-faint);border-radius:var(--radius-sm);background:var(--surface-sunk);color:var(--text-primary);font-family:var(--font-sans);font-size:var(--text-body);line-height:var(--line-height-body);text-align:left;cursor:pointer;",
);
const identityStyle = css("flex:1 1 220px;min-width:0;display:flex;flex-direction:column;gap:var(--space-1);overflow-wrap:anywhere;");
const idStyle = css("font-family:var(--font-mono);font-size:var(--text-body);color:var(--text-muted);overflow-wrap:anywhere;");
const metaStyle = css("font-size:var(--text-meta);color:var(--text-muted);");

export default function TargetInvestigations({ targetId, endpoint, onOpenXray }: TargetInvestigationsProps): JSX.Element {
  const q = useQuery({
    queryKey: ["target-investigations", endpoint, targetId],
    queryFn: () => apiFetch<Investigation[]>(`${endpoint}?target_id=${encodeURIComponent(targetId)}&limit=100`),
    enabled: Boolean(targetId),
    retry: false,
    refetchInterval: 15000,
  });
  const invs = q.data ?? [];

  return (
    <section style={rootStyle} aria-label="Target investigations">
      <div style={css("display:flex;align-items:baseline;gap:var(--space-2);")}>
        <h3 style={css("margin:0;font-size:var(--text-body);font-weight:var(--weight-medium);")}>Investigations</h3>
        {q.isSuccess ? <span style={metaStyle}>{invs.length} total</span> : null}
      </div>
      {q.isLoading && !q.data ? <QueryState loading /> : null}
      {q.isError ? <QueryState error={q.error} onRetry={() => { void q.refetch(); }} /> : null}
      {q.isError && invs.length > 0 ? <p style={{ ...metaStyle, margin: 0, fontSize: "var(--text-body)", color: "var(--text-primary)" }}>Showing the last loaded investigations.</p> : null}
      {!q.isLoading && !q.isError && invs.length === 0 ? (
        <QueryState
          empty
          emptyTitle="No investigations yet"
          emptyText="No investigation has been started for this target."
        />
      ) : null}
      {invs.length > 0 ? (
        <ul style={listStyle}>
          {invs.map((inv) => {
            const title = inv.title || "Untitled investigation";
            return (
              <li key={inv.id}>
                <button
                  type="button"
                  aria-label={`Open X-Ray for ${title}`}
                  onClick={() => onOpenXray(inv)}
                  style={invRowStyle}
                >
                  <span style={identityStyle}>
                    <span>{title}</span>
                    <code style={idStyle}>{inv.id}</code>
                  </span>
                  <span style={metaStyle}>Kind: {inv.kind ?? "Not specified"}</span>
                  <StatusBadge value={inv.status ?? "Unknown"} />
                  {typeof inv.branch_count === "number" ? <span style={metaStyle}>{inv.branch_count} branches</span> : null}
                  <span aria-hidden="true" style={{ whiteSpace: "nowrap" }}>Open X-Ray</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
