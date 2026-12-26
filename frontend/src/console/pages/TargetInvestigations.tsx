/**
 * In-window drill-down for the targets pages: when a target row is selected,
 * its right-hand detail panel lists the investigations scoped to that target
 * (server-side `?target_id=` filter). Clicking an investigation opens the
 * module's X-Ray window bound to that investigation -- same scene to X-Ray,
 * no intermediate list hops.
 */
import type { JSX } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";

import { apiFetch } from "../../api/client";
import type { Investigation } from "../../api/types";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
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
  const invs = q.data ?? [];

  if (q.isLoading && !q.data) {
    return (
      <div className="target-investigations__state flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <Spinner aria-label="Loading investigations" />
        <span>loading investigations…</span>
      </div>
    );
  }
  if (q.isError && invs.length === 0) {
    return (
      <Alert variant="destructive" className="target-investigations__state target-investigations__state--error col-span-full">
        <AlertTitle>could not load investigations</AlertTitle>
        <AlertDescription>{q.error instanceof Error ? q.error.message : "request failed"}</AlertDescription>
        <AlertAction>
          <Button type="button" variant="outline" size="sm" disabled={q.isFetching} onClick={() => void q.refetch()}>
            Retry investigations
          </Button>
        </AlertAction>
      </Alert>
    );
  }
  if (invs.length === 0) {
    return (
      <Empty className="target-investigations__state col-span-full gap-0 border-0 p-3 text-left">
        <EmptyDescription>no investigation is running for this target.</EmptyDescription>
      </Empty>
    );
  }

  return (
    <div className="target-investigations" role="region" aria-label="Target investigations" aria-live="polite">
      {q.isError ? (
        <Alert variant="destructive" className="target-investigations__state--error">
          <AlertTitle>Showing the last loaded investigations</AlertTitle>
          <AlertDescription>{q.error instanceof Error ? q.error.message : "The latest refresh failed."}</AlertDescription>
          <AlertAction><Button type="button" variant="outline" size="sm" disabled={q.isFetching} onClick={() => void q.refetch()}>Retry investigations</Button></AlertAction>
        </Alert>
      ) : null}
      <div className="target-investigations__heading text-xs uppercase tracking-widest text-muted-foreground">
        investigations ({invs.length})
      </div>
      {invs.map((inv) => (
        <Button
          key={inv.id}
          type="button"
          variant="ghost"
          className="target-investigations__row h-auto w-full min-w-0 max-w-full justify-start rounded-none border-b border-border px-2 py-1.5 text-left font-mono text-[13px] font-normal"
          title={`open x-ray for ${inv.title}`}
          aria-label={`Open X-Ray for ${inv.title}`}
          onClick={() => onOpenXray(inv)}
        >
          <StatusBadge value={inv.status} />
          <span className="target-investigations__title min-w-0 flex-1 truncate">{inv.title}</span>
          <span className="target-investigations__metadata shrink-0 text-xs uppercase tracking-wider text-muted-foreground">{inv.kind ?? "—"}</span>
          {typeof inv.branch_count === "number" ? (
            <span className="target-investigations__branches shrink-0 text-xs text-muted-foreground">{inv.branch_count} br</span>
          ) : null}
          <span className="target-investigations__open shrink-0 text-muted-foreground">Open X-Ray</span>
          <ChevronRight className="shrink-0 text-muted-foreground" aria-hidden="true" />
        </Button>
      ))}
    </div>
  );
}
