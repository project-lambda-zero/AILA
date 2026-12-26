/**
 * In-window drill-down for the VR workspaces page: selecting a workspace row
 * lists the targets scoped to that workspace (server-side `?workspace_id=`
 * filter), and expanding a target reveals its investigations (reusing
 * TargetInvestigations), each of which raises the module's X-Ray. The whole
 * Workspace -> Target -> Investigation drill happens inside the detail panel,
 * so the operator never hops out through the top-level targets list
 * (req 4 / vr-navigation-ia AC3).
 */
import { useId, useState } from "react";
import type { JSX } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight } from "lucide-react";

import { apiFetch } from "../../api/client";
import type { Investigation } from "../../api/types";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { StatusBadge } from "./badges";
import TargetInvestigations from "./TargetInvestigations";

interface WorkspaceTarget {
  id: string;
  display_name?: string | null;
  kind?: string | null;
  status?: string | null;
  analysis_state?: string | null;
}

export interface WorkspaceTargetsProps {
  workspaceId: string;
  /** Targets list endpoint carrying the `workspace_id` filter (e.g. "/vr/targets"). */
  targetsEndpoint: string;
  /** Investigations list endpoint carrying the `target_id` filter (e.g. "/vr/investigations"). */
  investigationsEndpoint: string;
  /** Opens the X-Ray for one investigation. Caller wires the module key. */
  onOpenXray: (inv: Investigation) => void;
}

export default function WorkspaceTargets({ workspaceId, targetsEndpoint, investigationsEndpoint, onOpenXray }: WorkspaceTargetsProps): JSX.Element {
  const [openTarget, setOpenTarget] = useState<string | null>(null);
  const idPrefix = useId();
  const q = useQuery({
    queryKey: ["workspace-targets", targetsEndpoint, workspaceId],
    queryFn: () => apiFetch<WorkspaceTarget[]>(`${targetsEndpoint}?workspace_id=${encodeURIComponent(workspaceId)}&limit=100`),
    enabled: Boolean(workspaceId),
    retry: false,
    refetchInterval: 15000,
  });
  const targets = q.data ?? [];

  if (q.isLoading && !q.data) {
    return (
      <div className="col-span-full flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <Spinner aria-label="Loading targets" />
        <span>loading targets…</span>
      </div>
    );
  }
  if (q.isError && targets.length === 0) {
    return (
      <Alert variant="destructive" className="col-span-full">
        <AlertTitle>could not load targets</AlertTitle>
        <AlertDescription>{q.error instanceof Error ? q.error.message : "request failed"}</AlertDescription>
        <AlertAction><Button type="button" variant="outline" size="sm" disabled={q.isFetching} onClick={() => void q.refetch()}>Retry targets</Button></AlertAction>
      </Alert>
    );
  }
  if (targets.length === 0) {
    return (
      <Empty className="col-span-full gap-0 border-0 p-3">
        <EmptyDescription>no targets in this workspace.</EmptyDescription>
      </Empty>
    );
  }

  return (
    <div className="col-span-full flex min-w-0 flex-col gap-1">
      {q.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Showing the last loaded targets</AlertTitle>
          <AlertDescription>{q.error instanceof Error ? q.error.message : "The latest refresh failed."}</AlertDescription>
          <AlertAction><Button type="button" variant="outline" size="sm" disabled={q.isFetching} onClick={() => void q.refetch()}>Retry targets</Button></AlertAction>
        </Alert>
      ) : null}
      <div className="mb-1 text-xs uppercase tracking-widest text-muted-foreground">
        targets ({targets.length})
      </div>
      {targets.map((t, index) => {
        const active = openTarget === t.id;
        const label = t.display_name || t.id;
        const regionId = `${idPrefix}-target-${index}`;
        return (
          <div key={t.id} className="flex min-w-0 flex-col">
            <Button
              type="button"
              variant={active ? "secondary" : "ghost"}
              className="h-auto w-full min-w-0 justify-start gap-2 rounded-none border-b border-border px-2 py-2 text-left font-mono text-[13px] font-normal"
              aria-expanded={active}
              aria-controls={active ? regionId : undefined}
              aria-label={`${active ? "Hide" : "Show"} investigations for ${label}`}
              title={`${active ? "hide" : "show"} investigations for ${label}`}
              onClick={() => setOpenTarget((cur) => (cur === t.id ? null : t.id))}
            >
              <span className="min-w-0 flex-1 break-words">{label}</span>
              <StatusBadge value={t.kind ?? "—"} tone="muted" />
              {t.status ? <StatusBadge value={t.status} /> : null}
              {t.analysis_state ? <StatusBadge value={t.analysis_state} /> : null}
              {active ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
            </Button>
            {active ? (
              <div id={regionId} role="region" aria-label={`Investigations for ${label}`} className="grid pb-2 pl-4 pt-1">
                <TargetInvestigations targetId={t.id} endpoint={investigationsEndpoint} onOpenXray={onOpenXray} />
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
