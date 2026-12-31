/** McpHealthWidget -- live MCP server probe status.
 *
 * GET /platform/mcp/servers live-probes every declared server per request.
 * We use the default 20s stale window (no aggressive refetchInterval, since
 * each read costs one probe per server). */

import type { JSX } from "react";
import { useQuery } from "@tanstack/react-query";

import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch } from "../../api/client";
import { apiErrDetail } from "../../api/parse";
import { DateTime } from "../pages/badges";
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

const MCP_DIAGNOSTIC_LIMIT = 4000;

interface SanitizedDiagnostic {
  text: string;
  sourceLength: number;
  truncated: boolean;
}

function sanitizedTransportError(error: string): SanitizedDiagnostic {
  const redacted = error
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[redacted]@")
    .replace(/\b(bearer|token|api[-_]?key|secret|password)(\s*[=:]\s*)\S+/gi, "$1$2[redacted]")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim();
  return {
    text: redacted.slice(0, MCP_DIAGNOSTIC_LIMIT),
    sourceLength: redacted.length,
    truncated: redacted.length > MCP_DIAGNOSTIC_LIMIT,
  };
}

export default function McpHealthWidget(props: WidgetProps): JSX.Element {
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
          <AlertDescription className="text-xs">MCP health could not be loaded: {apiErrDetail(q.error)}</AlertDescription>
          <AlertAction>
            <Button type="button" variant="outline" size="sm" disabled={q.isFetching} onClick={() => void q.refetch()}>
              {q.isFetching ? "Retrying…" : "Retry"}
            </Button>
          </AlertAction>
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
        const diagnostic = row.error ? sanitizedTransportError(row.error) : null;
        return (
          <div key={row.id} className="flex flex-col gap-0.5 border-t border-border py-1 text-[13px]">
            <div className="flex items-center gap-2">
              <Badge
                variant="outline"
                className={`font-mono text-[11px] font-normal uppercase ${ok ? "border-chart-3/40 text-chart-3" : "border-chart-4/40 text-chart-4"}`}
              >
                {row.status}
              </Badge>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="h-auto min-w-0 flex-1 justify-start truncate px-1 text-left font-mono text-xs font-normal"
                title={`Open MCP server ${row.name}`}
                onClick={() => props.onOpenPage("admin", "mcp-servers", "MCP servers")}
              >
                {row.name}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="h-auto shrink-0 px-1 font-mono text-xs font-normal text-muted-foreground tabular-nums"
                onClick={() => props.onOpenPage("admin", "mcp-instances", "MCP instances")}
              >
                {`${row.tool_count} tools`}
              </Button>
            </div>
            <div className="flex justify-between gap-2 text-xs text-muted-foreground">
              <span>{row.module_scope}</span>
              {row.last_probed_at ? <DateTime value={row.last_probed_at} className="tabular-nums" /> : <span>never probed</span>}
            </div>
            {!ok && diagnostic ? (
              <details className="text-[13px] text-muted-foreground">
                <summary className="cursor-pointer">error details ({diagnostic.sourceLength} sanitized characters)</summary>
                <p className="mt-1 mb-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                  {diagnostic.text}
                </p>
                <p className="mt-1 mb-0 text-xs" role="note">
                  {diagnostic.truncated
                    ? `Diagnostic truncated: showing the first ${MCP_DIAGNOSTIC_LIMIT} of ${diagnostic.sourceLength} sanitized characters; ${diagnostic.sourceLength - MCP_DIAGNOSTIC_LIMIT} omitted.`
                    : `Complete sanitized diagnostic shown; ${MCP_DIAGNOSTIC_LIMIT}-character display limit not reached.`}
                  {" "}Check network reachability, server configuration, and credentials in MCP server settings. Secrets are redacted.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-1"
                  aria-label={`Open MCP server settings for ${row.name}`}
                  onClick={() => props.onOpenPage("admin", "mcp-servers", "MCP servers")}
                >
                  Open MCP server settings
                </Button>
              </details>
            ) : null}
          </div>
        );
      })}
    </Card>
  );
}
