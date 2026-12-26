import { useQuery } from "@tanstack/react-query";
import type { JSX } from "react";

import { apiFetch } from "../../api/client";
import { asRecord } from "../../api/parse";
import { css } from "../css";
import { Panel, QueryState } from "../ui";
import { StatusBadge } from "./badges";
import StructuredValue from "./StructuredValue";

/** Shape of GET /platform/mcp/instances/{id}/tools (apiFetch unwraps the
 * envelope so the returned body is the McpInstanceToolsResponse itself). */
interface ToolsBody {
  tools: unknown[];
  schema_hash: string;
  approved_hash: string | null;
  drift: boolean;
}

/** Row-detail body for `admin:mcp-instances`: fetches the live tool schema
 * from the bridge and renders it against the pinned `approved_hash` so the
 * operator can see drift without hitting the bridge by hand. Mirrors the
 * bespoke-detail pattern used by admin:automation-actions. */
export function McpInstanceToolsDetail({
  row,
}: {
  row: Record<string, unknown>;
}): JSX.Element {
  const instanceId = String(row["id"] ?? "");
  const approvalState = String(row["approval_state"] ?? "");
  const q = useQuery<ToolsBody>({
    queryKey: ["mcp-instance-tools", instanceId],
    queryFn: () => apiFetch<ToolsBody>(`/platform/mcp/instances/${encodeURIComponent(instanceId)}/tools`),
    enabled: instanceId !== "",
    retry: false,
    refetchOnWindowFocus: false,
  });
  const body = q.data;
  const tools: Record<string, unknown>[] = body && Array.isArray(body.tools)
    ? body.tools.map((t) => asRecord(t) ?? {})
    : [];
  const driftTone: "warn" | "ok" | "muted" = body?.drift
    ? "warn"
    : body?.approved_hash
      ? "ok"
      : "muted";
  const driftLabel = body?.drift
    ? "drift"
    : body?.approved_hash
      ? "in sync"
      : "unapproved";
  return (
    <div style={css("display:flex;flex-direction:column;gap:16px;min-width:0;font-size:0.875rem;")}>
      <Panel title="MCP instance schema" status={<StatusBadge value={driftLabel} tone={driftTone} />}>
        <StructuredValue
          value={{
            instance_id: instanceId,
            approval_state: approvalState,
            schema_hash: body?.schema_hash ?? null,
            approved_hash: body?.approved_hash ?? null,
          }}
        />
      </Panel>
      <Panel title={`Tools (${tools.length})`}>
        <QueryState
          loading={q.isLoading}
          error={q.error}
          empty={!body || tools.length === 0}
          emptyTitle="No tools returned"
          emptyText="The bridge returned no tools for this instance."
          onRetry={() => void q.refetch()}
        >
          <ul style={css("list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:12px;")}>
            {tools.map((tool, index) => {
              const name = String(tool["name"] ?? `tool-${index}`);
              const description = String(tool["description"] ?? "");
              const details = Object.fromEntries(Object.entries(tool).filter(([key]) => key !== "name" && key !== "description"));
              return (
                <li key={`${name}:${index}`} style={css("border:1px solid var(--border-soft);border-radius:2px;padding:12px;display:flex;flex-direction:column;gap:8px;min-width:0;")}>
                  <strong style={css("font-family:var(--font-mono);font-size:0.875rem;color:var(--text-primary);overflow-wrap:anywhere;")}>{name}</strong>
                  {description ? <p style={css("margin:0;font-size:1rem;line-height:1.5;color:var(--text-muted);overflow-wrap:anywhere;")}>{description}</p> : null}
                  {Object.keys(details).length > 0 ? <StructuredValue value={details} /> : null}
                </li>
              );
            })}
          </ul>
        </QueryState>
      </Panel>
    </div>
  );
}
