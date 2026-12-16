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
import { StatusBadge } from "./badges";
import "./TargetInvestigations.css";

export interface TargetInvestigationsProps {
  targetId: string;
  /** List endpoint carrying the `target_id` filter (e.g. "/vr/investigations"). */
  endpoint: string;
  /** Opens the X-Ray for one investigation. Caller wires the module key. */
  onOpenXray: (inv: Investigation) => void;
}

export default function TargetInvestigations({ targetId, endpoint, onOpenXray }: TargetInvestigationsProps): JSX.Element {
  const q = useQuery({
    queryKey: ["target-investigations", endpoint, targetId],
    queryFn: () => apiFetch<Investigation[]>(`${endpoint}?target_id=${encodeURIComponent(targetId)}&limit=100`),
    enabled: Boolean(targetId),
    retry: false,
    refetchInterval: 15000,
  });

  if (q.isLoading) {
    return <div className="target-investigations__state">loading investigations&#8230;</div>;
  }
  if (q.isError) {
    return (
      <div className="target-investigations__state target-investigations__state--error" role="alert">
        could not load investigations &mdash; {q.error instanceof Error ? q.error.message : "request failed"}
        <button type="button" className="button-ghost" disabled={q.isFetching} onClick={() => void q.refetch()}>
          Retry investigations
        </button>
      </div>
    );
  }
  const invs = q.data ?? [];
  if (invs.length === 0) {
    return <div className="target-investigations__state">no investigation is running for this target.</div>;
  }

  return (
    <div className="target-investigations">
      <div className="target-investigations__heading">
        investigations ({invs.length})
      </div>
      {invs.map((inv) => (
        <button
          key={inv.id}
          type="button"
          className="target-investigations__row"
          title={`open x-ray for ${inv.title}`}
          onClick={() => onOpenXray(inv)}
        >
          <StatusBadge value={inv.status} />
          <span className="target-investigations__title">{inv.title}</span>
          <span className="target-investigations__metadata">{inv.kind ?? "\u2014"}</span>
          {typeof inv.branch_count === "number" ? (
            <span className="target-investigations__branches">{inv.branch_count} br</span>
          ) : null}
          <span className="target-investigations__open">{"\u25b8"}</span>
        </button>
      ))}
    </div>
  );
}
