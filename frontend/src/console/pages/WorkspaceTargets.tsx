/**
 * In-window drill-down for the VR workspaces page: selecting a workspace row
 * lists the targets scoped to that workspace (server-side `?workspace_id=`
 * filter), and expanding a target reveals its investigations (reusing
 * TargetInvestigations), each of which raises the module's X-Ray. The whole
 * Workspace -> Target -> Investigation drill happens inside the detail panel,
 * so the operator never hops out through the top-level targets list
 * (req 4 / vr-navigation-ia AC3).
 */
import { useState } from "react";
import type { JSX } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight } from "lucide-react";

import { apiFetch } from "../../api/client";
import { parseTargetRows } from "../../api/intake";
import type { Investigation } from "../../api/types";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { StatusBadge } from "./badges";
import TargetInvestigations from "./TargetInvestigations";

export interface WorkspaceTargetsProps {
  workspaceId: string;
  /** Targets list endpoint carrying the `workspace_id` filter (e.g. "/vr/targets"). */
  targetsEndpoint: string;
  /** Investigations list endpoint carrying the `target_id` filter (e.g. "/vr/investigations"). */
  investigationsEndpoint: string;
  /** Opens the X-Ray for one investigation. Caller wires the module key. */
  onOpenXray: (inv: Investigation) => void;
  /** Opens target-prefilled investigation intake. */
  onNewInvestigation?: (targetId: string) => void;
}

export default function WorkspaceTargets({ workspaceId, targetsEndpoint, investigationsEndpoint, onOpenXray, onNewInvestigation }: WorkspaceTargetsProps): JSX.Element {
  const [openTarget, setOpenTarget] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["workspace-targets", targetsEndpoint, workspaceId],
    queryFn: async () => parseTargetRows(await apiFetch<unknown>(
      `${targetsEndpoint}?workspace_id=${encodeURIComponent(workspaceId)}&limit=100`,
    )),
    enabled: Boolean(workspaceId),
    retry: false,
    refetchInterval: 15000,
  });

  if (q.isLoading) {
    return (
      <div className="col-span-full flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <Spinner aria-label="Loading targets" />
        <span>loading targets…</span>
      </div>
    );
  }
  if (q.isError) {
    return (
      <Alert variant="destructive" className="col-span-full">
        <AlertTitle>Could not load workspace targets</AlertTitle>
        <AlertDescription>{q.error instanceof Error ? q.error.message : "request failed"}</AlertDescription>
        <AlertAction><Button type="button" variant="outline" size="sm" disabled={q.isFetching} onClick={() => void q.refetch()}>Retry targets</Button></AlertAction>
      </Alert>
    );
  }
  const targets = q.data ?? [];
  if (targets.length === 0) {
    return (
      <Empty className="col-span-full gap-0 border-0 p-3">
        <EmptyDescription>No targets in this workspace yet. Use VR · Targets → + new to register one; its workspace provenance will follow every investigation and finding.</EmptyDescription>
      </Empty>
    );
  }

  return (
    <div className="col-span-full flex min-w-0 flex-col gap-1">
      <div className="mb-1 text-xs uppercase tracking-widest text-muted-foreground">
        targets ({targets.length})
      </div>
      {targets.map((t) => {
        const active = openTarget === t.id;
        const label = t.display_name ?? t.id;
        return (
          <div key={t.id} className="flex min-w-0 flex-col">
            <Button
              type="button"
              variant={active ? "secondary" : "ghost"}
              className="h-auto w-full min-w-0 justify-start gap-2 rounded-none border-b border-border px-2 py-2 text-left font-mono text-[13px] font-normal"
              aria-expanded={active}
              title={`${active ? "hide" : "show"} investigations for ${label}`}
              onClick={() => setOpenTarget((cur) => (cur === t.id ? null : t.id))}
            >
              <span className="min-w-0 flex-1 truncate">{label}</span>
              <StatusBadge value={t.kind ?? "—"} tone="muted" />
              <StatusBadge value={t.analysis_state ?? t.status ?? "—"} />
              {active ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
            </Button>
            {active ? (
              <div className="grid pb-2 pl-4 pt-1">
                <TargetInvestigations targetId={t.id} endpoint={investigationsEndpoint} onOpenXray={onOpenXray} onNewInvestigation={onNewInvestigation ? () => onNewInvestigation(t.id) : undefined} />
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
