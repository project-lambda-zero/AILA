import type { JSX } from "react";

import { Badge } from "@/components/ui/badge";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import type { Branch, DispatchState, LedgerRow, McpCall } from "../../../../api/types";
import { css } from "../../../css";
import { DispatchHubState, type NodeState } from "../dispatch";
import { grid2, type PaneView } from "../layout";
import { Panel } from "../Panel";
import { personaTone } from "../persona";
import { H, kLabel, kVal, kv } from "../theme";
import { buildMcpDisplay, type ToolCallRow } from "./derive";
import { OraclePanel, type DetailItem } from "./OraclePanel";

// 4 ORACLE: ORACLE requests + DISPATCH HUB gate + MCP CALLS + DETAIL.
export function OracleView({
  pv,
  invId,
  requestRows,
  decisionRows,
  branchMap,
  dispatchState,
  nodeState,
  mcpData,
  toolCalls,
  detail,
  setDetail,
}: {
  pv: PaneView;
  invId: string | null;
  requestRows: readonly LedgerRow[];
  decisionRows: readonly LedgerRow[];
  branchMap: ReadonlyMap<string, Branch>;
  dispatchState: DispatchState | undefined;
  nodeState: (id: string) => NodeState;
  mcpData: readonly McpCall[];
  toolCalls: readonly ToolCallRow[];
  detail: DetailItem | null;
  setDetail: (item: DetailItem) => void;
}): JSX.Element {
  const mcpDisplay = buildMcpDisplay(mcpData, toolCalls, branchMap);
  return (
    <div className={grid2}>
      <OraclePanel pane={pv("oracle")} invId={invId} requestRows={requestRows} decisionRows={decisionRows} branchMap={branchMap} onDetail={setDetail} />
      <Panel {...pv("dispatch")} title="dispatch hub" tag="D" signature="gate + hub state">
        <DispatchHubState dispatchState={dispatchState} nodeState={nodeState} />
      </Panel>
      <Panel {...pv("mcp")} title="mcp calls" tag="M" signature="provider · persona" right={<span className="type-compact" style={css("color:var(--text-faint);")}>{mcpDisplay.length}</span>}>
        {mcpDisplay.length === 0 ? (
          <Empty className="gap-0 border-0 p-4"><EmptyDescription>no mcp calls yet.</EmptyDescription></Empty>
        ) : (
          mcpDisplay.map((c) => {
            const stCol = c.status === "ok" ? H.mint : c.status === "pending" ? H.amber : H.err;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setDetail({ title: c.label, rows: c.rows, body: c.body })}
                className="xray-record-button"
                style={css("display:flex;align-items:center;gap:var(--space-2);")}
              >
                <Badge variant="outline" className="type-label h-5 flex-none rounded-sm px-1 font-mono font-normal uppercase" style={{ color: stCol, borderColor: `color-mix(in srgb, ${stCol} 40%, transparent)` }}>{c.status}</Badge>
                <span className="type-body" style={css("flex:1;min-width:0;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;")}>{c.label}</span>
                {c.latency !== null ? <span className="xray-numeric type-metric" style={css("flex:0 0 auto;color:var(--text-faint);")}>{c.latency}ms</span> : null}
                {c.server ? <span className="type-compact" style={css("flex:0 0 auto;letter-spacing:0.04em;color:var(--text-faint);")}>{c.server}</span> : null}
                {c.persona ? <span className="type-compact" style={css(`flex:0 0 auto;color:${personaTone(c.persona)};`)}>{c.persona}</span> : null}
              </button>
            );
          })
        )}
      </Panel>
      <Panel {...pv("detail")} title="detail" tag="D" signature="click any row">
        {detail ? (
          <div style={kv}>
            <span style={kLabel}>item</span><span style={kVal}>{detail.title}</span>
            {(detail.rows ?? []).map(([k, v]) => (
              <span key={k} style={{ display: "contents" }}><span style={kLabel}>{k}</span><span style={kVal}>{v}</span></span>
            ))}
            {detail.body ? (<><span style={kLabel}>detail</span><span style={kVal}>{detail.body}</span></>) : null}
          </div>
        ) : (
          <Empty className="gap-2 border-0 p-3">
            <EmptyDescription>Nothing selected.</EmptyDescription>
            <EmptyDescription>Click any ledger row, hypothesis or MCP call. The record opens here — a pane, never a modal.</EmptyDescription>
          </Empty>
        )}
      </Panel>
    </div>
  );
}
