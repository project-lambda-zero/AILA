import { useQuery } from "@tanstack/react-query";
import type { JSX } from "react";

import { apiFetch } from "../../api/client";
import { asRecord } from "../../api/parse";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { KvGrid } from "./admin/kit";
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
    <div className="col-span-full flex min-w-0 flex-col gap-3">
      <KvGrid rows={[
        ["instance", instanceId],
        ["approval", approvalState],
        ["schema hash", body?.schema_hash ?? "—"],
        ["approved hash", body?.approved_hash ?? "—"],
        ["drift", <StatusBadge value={driftLabel} tone={driftTone} />],
      ]} />
      {q.isLoading ? (
        <div className="flex items-center gap-2 font-mono text-sm text-muted-foreground" aria-busy="true">
          <Spinner /><span>loading live tool schema...</span>
        </div>
      ) : null}
      {q.error ? (
        <Alert variant="destructive">
          <AlertTitle>failed to load tools</AlertTitle>
          <AlertDescription>{(q.error as Error).message}</AlertDescription>
        </Alert>
      ) : null}
      {body ? (
        <div className="flex flex-col gap-1.5">
          <div className="font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground">tools ({tools.length})</div>
          <div className="flex flex-col gap-1">
            {tools.length === 0 ? (
              <Empty className="min-h-20 p-3"><EmptyHeader><EmptyTitle>the bridge returned no tools</EmptyTitle></EmptyHeader></Empty>
            ) : (
              tools.map((t, i) => {
                const name = String(t["name"] ?? `tool-${i}`);
                const desc = String(t["description"] ?? "");
                const details = Object.fromEntries(
                  Object.entries(t).filter(([key]) => key !== "name" && key !== "description"),
                );
                return (
                  <Card key={name + ":" + i} size="sm" className="gap-1 rounded-md py-2">
                    <CardHeader className="px-2"><CardTitle className="font-mono text-sm font-normal">{name}</CardTitle></CardHeader>
                    {desc ? <CardContent className="px-2 text-sm leading-relaxed text-muted-foreground">{desc}</CardContent> : null}
                    {Object.keys(details).length > 0 ? (
                      <CardContent className="min-w-0 overflow-auto px-2 pb-2">
                        <StructuredValue value={details} />
                      </CardContent>
                    ) : null}
                  </Card>
                );
              })
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
