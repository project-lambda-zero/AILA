/** McpHealthWidget -- live MCP server probe status.
 *
 * GET /platform/mcp/servers live-probes every declared server per request.
 * We use the default 20s stale window (no aggressive refetchInterval, since
 * each read costs one probe per server). */

import type { JSX } from "react";
import { useQuery } from "@tanstack/react-query";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch } from "../../api/client";
import type { WidgetProps } from "./types";

interface McpServerRow {
  id: string;
  name: string;
  status: "reachable" | "unreachable" | string;
  latency_ms: number | null;
  last_probed_at: string | null;
  tool_count: number;
  error: string | null;
  module_scope: string;
}

function fmtWhen(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export default function McpHealthWidget(_props: WidgetProps): JSX.Element {
  const q = useQuery({
    queryKey: ["platform", "mcp", "servers"],
    queryFn: () => apiFetch<McpServerRow[]>("/platform/mcp/servers"),
    staleTime: 20000,
  });

  if (q.isLoading) {
    return (
      <Card className="min-h-0 flex-1 gap-1.5 overflow-auto rounded-none p-2.5 font-mono ring-0">
        <div className="mb-1 text-xs uppercase tracking-[0.12em] text-muted-foreground">mcp servers</div>
        <div className="flex flex-col gap-2" role="status">
          <span className="sr-only">probing...</span>
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      </Card>
    );
  }
  if (q.isError) {
    return (
      <Card className="min-h-0 flex-1 gap-1.5 overflow-auto rounded-none p-2.5 font-mono ring-0">
        <div className="mb-1 text-xs uppercase tracking-[0.12em] text-muted-foreground">mcp servers</div>
        <Alert variant="destructive" className="border-destructive/30 bg-transparent px-2 py-1.5">
          <AlertDescription className="text-xs">failed to load</AlertDescription>
        </Alert>
      </Card>
    );
  }

  const rows = q.data ?? [];
  if (rows.length === 0) {
    return (
      <Card className="min-h-0 flex-1 gap-1.5 overflow-auto rounded-none p-2.5 font-mono ring-0">
        <div className="mb-1 text-xs uppercase tracking-[0.12em] text-muted-foreground">mcp servers</div>
        <Empty className="min-h-0 items-start justify-center gap-0 rounded-none p-1.5 text-left">
          <EmptyHeader className="max-w-none items-start">
            <EmptyTitle className="font-mono text-xs font-normal text-muted-foreground">no servers declared</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </Card>
    );
  }

  return (
    <Card className="min-h-0 flex-1 gap-1.5 overflow-auto rounded-none p-2.5 font-mono ring-0">
      <div className="mb-1 text-xs uppercase tracking-[0.12em] text-muted-foreground">mcp servers</div>
      {rows.map((row) => {
        const ok = row.status === "reachable";
        return (
          <div key={row.id} className="flex flex-col gap-0.5 border-t border-border py-1 text-[13px]">
            <div className="flex items-center gap-2">
              <Badge
                variant="outline"
                className={`font-mono text-[11px] font-normal uppercase ${ok ? "border-chart-3/40 text-chart-3" : "border-chart-4/40 text-chart-4"}`}
              >
                {row.status}
              </Badge>
              <span className="min-w-0 flex-1 truncate text-foreground">{row.name}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">{`${row.tool_count} tools`}</span>
            </div>
            <div className="flex justify-between gap-2 text-xs text-muted-foreground">
              <span>{row.module_scope}</span>
              <span className="tabular-nums">{fmtWhen(row.last_probed_at)}</span>
            </div>
            {!ok && row.error ? (
              <div className="truncate text-[13px] text-muted-foreground">
                {row.error.length > 120 ? `${row.error.slice(0, 117)}...` : row.error}
              </div>
            ) : null}
          </div>
        );
      })}
    </Card>
  );
}
