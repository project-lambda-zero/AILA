/** McpHealthWidget -- live MCP server probe status.
 *
 * GET /platform/mcp/servers live-probes every declared server per request.
 * We use the default 20s stale window (no aggressive refetchInterval, since
 * each read costs one probe per server). */

import type { JSX } from "react";
import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "../../api/client";
import { QueryState } from "../ui";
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
  const hasData = q.data !== undefined;
  const rows = q.data ?? [];

  return (
    <div className="widget-body" role="region" aria-label="MCP health content" tabIndex={0}>
      {q.isError && hasData ? (
        <div className="widget-body__notice" role="alert">
          <p>Probe refresh failed. Showing the last loaded server status.</p>
          <button type="button" className="widget-button" onClick={() => void q.refetch()}>Retry probes</button>
        </div>
      ) : null}
      <QueryState
        loading={q.isLoading && !hasData}
        error={q.isError && !hasData ? "Could not probe MCP servers. Check the connection and retry." : null}
        empty={hasData && rows.length === 0}
        emptyTitle="No MCP servers declared"
        emptyText="Declared servers and their live probe results will appear here."
        onRetry={() => void q.refetch()}
      >
        <p className="widget-body__meta">{rows.length} declared {rows.length === 1 ? "server" : "servers"}</p>
        <ul className="widget-record-list">
          {rows.map((row) => {
            const reachable = row.status === "reachable";
            const probeTime = fmtWhen(row.last_probed_at);
            return (
              <li key={row.id} className="widget-record widget-record--static">
                <div className="widget-record__line">
                  <strong>{row.name}</strong>
                  <span className={`widget-status ${reachable ? "widget-status--ok" : "widget-status--warn"}`}>
                    {row.status}
                  </span>
                </div>
                <div className="widget-body__meta">
                  {row.tool_count} tools · Scope: {row.module_scope}
                  {row.latency_ms !== null ? ` · Latency: ${row.latency_ms} ms` : ""}
                </div>
                <div className="widget-body__meta">Last probed: {probeTime || "Not available"}</div>
                {!reachable && row.error ? <p className="widget-body__notice">{row.error}</p> : null}
              </li>
            );
          })}
        </ul>
      </QueryState>
    </div>
  );
}
