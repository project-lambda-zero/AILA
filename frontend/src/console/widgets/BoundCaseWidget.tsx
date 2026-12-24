/** BoundCaseWidget -- summary of the currently bound investigation.
 *
 * Reads live investigations from GET /investigations via `useInvestigations`
 * and finds the row whose id matches `props.boundId`. Renders the module,
 * short case id (`shortCaseId(moduleId, id)`), state (status || phase),
 * updated_at wall clock, and branch_count. No fabrication: when the bind
 * is null or the id is unknown the widget shows an honest empty state. */

import type { JSX } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { useInvestigations } from "../../api/hooks";
import { shortCaseId } from "../ids";
import { moduleLabel } from "../nav";
import type { WidgetProps } from "./types";

const ROW = "flex items-baseline justify-between gap-2 text-[13px] leading-snug";
const KEY = "text-muted-foreground";
const VALUE = "text-foreground tabular-nums";

function formatTime(iso: string | undefined | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export default function BoundCaseWidget(props: WidgetProps): JSX.Element {
  const { moduleId, boundId, onUnbind } = props;
  const q = useInvestigations();

  if (q.isLoading) {
    return (
      <Card className="min-h-0 flex-1 gap-2 overflow-auto rounded-none p-2.5 font-mono ring-0">
        <div className="text-xs uppercase tracking-[0.12em] text-muted-foreground">bound case</div>
        <div className="flex flex-col gap-2" role="status">
          <span className="sr-only">loading investigations...</span>
          <Skeleton className="h-3.5 w-3/4" />
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-5/6" />
        </div>
      </Card>
    );
  }
  if (q.isError) {
    return (
      <Card className="min-h-0 flex-1 gap-2 overflow-auto rounded-none p-2.5 font-mono ring-0">
        <div className="text-xs uppercase tracking-[0.12em] text-muted-foreground">bound case</div>
        <Alert variant="destructive" className="border-destructive/30 bg-transparent px-2 py-1.5">
          <AlertDescription className="text-xs">failed to load investigations</AlertDescription>
        </Alert>
      </Card>
    );
  }

  const inv = boundId ? (q.data ?? []).find((row) => row.id === boundId) : undefined;
  if (!inv) {
    return (
      <Card className="min-h-0 flex-1 gap-2 overflow-auto rounded-none p-2.5 font-mono ring-0">
        <div className="text-xs uppercase tracking-[0.12em] text-muted-foreground">bound case</div>
        <Empty className="min-h-0 items-start justify-center gap-0 rounded-none p-1.5 text-left">
          <EmptyHeader className="max-w-none items-start">
            <EmptyTitle className="font-mono text-xs font-normal text-muted-foreground">no bound investigation</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </Card>
    );
  }

  const state = inv.status ?? inv.phase ?? "?";
  const lastUpdate = formatTime(inv.updated_at);
  const branches = inv.branch_count ?? 0;

  return (
    <Card className="min-h-0 flex-1 gap-2 overflow-auto rounded-none p-2.5 font-mono ring-0">
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs uppercase tracking-[0.12em] text-muted-foreground">bound case</div>
        {onUnbind ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="font-mono text-xs font-normal uppercase"
            onClick={onUnbind}
            title="Unbind this investigation"
          >
            unbind
          </Button>
        ) : null}
      </div>
      <div className={ROW}>
        <span className={KEY}>module</span>
        <span className={VALUE}>{moduleLabel(moduleId)}</span>
      </div>
      <div className={ROW}>
        <span className={KEY}>id</span>
        <span className={VALUE}>{shortCaseId(moduleId, inv.id)}</span>
      </div>
      <div className={ROW}>
        <span className={KEY}>state</span>
        <Badge variant="outline" className="max-w-[70%] font-mono text-[11px] font-normal uppercase">
          {state}
        </Badge>
      </div>
      <div className={ROW}>
        <span className={KEY}>last update</span>
        <span className={VALUE}>{lastUpdate || "--"}</span>
      </div>
      <div className={ROW}>
        <span className={KEY}>live branches</span>
        <span className={VALUE}>{branches}</span>
      </div>
    </Card>
  );
}
