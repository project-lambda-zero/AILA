import { Suspense, type JSX } from "react";

import type { Branch, DispatchState, LedgerRow, McpCall } from "../../../../api/types";
import { css } from "../../../css";
import { Panel } from "../../../ui/Panel";
import { QueryState } from "../../../ui/QueryState";
import { StructuredValue } from "../../StructuredValue";
import { DispatchHubState, type NodeState } from "../dispatch";
import { LazyCodeBlock } from "../LazyCode";
import { grid2, type PaneView } from "../layout";
import { personaTone } from "../persona";
import { H } from "../theme";
import { buildMcpDisplay, type ToolCallRow } from "./derive";
import { OraclePanel, type DetailItem } from "./OraclePanel";

const mcpList = css("list-style:none;margin:0;padding:0;");
const mcpButton = css("width:100%;display:flex;align-items:flex-start;gap:10px;flex-wrap:wrap;padding:10px 12px;border:0;background:transparent;color:var(--text-primary);text-align:left;cursor:pointer;font-family:var(--font-sans,system-ui);");
const mcpMeta = css("flex:0 0 auto;font-size:12px;line-height:1.5;color:var(--text-faint);overflow-wrap:anywhere;");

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
      <Panel {...pv("dispatch")} title="Dispatch hub" eyebrow="Gate and hub state" padding="none">
        <DispatchHubState dispatchState={dispatchState} nodeState={nodeState} />
      </Panel>
      <Panel {...pv("mcp")} title="MCP calls" eyebrow="Provider and persona activity" status={`${mcpDisplay.length} calls`} padding="none">
        <QueryState empty={mcpDisplay.length === 0} emptyTitle="No MCP calls yet" emptyText="Provider calls and message-derived tool activity will appear here after a branch invokes a tool.">
          <ul style={mcpList}>
            {mcpDisplay.map((c) => {
              const stCol = c.status === "ok" ? H.mint : c.status === "pending" ? H.amber : H.acc;
              return (
                <li key={c.id} style={css("border-bottom:1px solid var(--border-faint);")}>
                  <button type="button" onClick={() => setDetail({ title: c.label, rows: c.rows, body: c.body, bodyFormat: c.bodyFormat })} style={mcpButton}>
                    <span style={{ ...mcpMeta, color: stCol, fontWeight: 600, fontSize: 14 }}>{c.status.replace(/-/g, " ")}</span>
                    <span style={css("flex:1 1 12rem;min-width:0;font-size:14px;line-height:1.5;color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;")}>{c.label}</span>
                    {c.latency !== null ? <span style={mcpMeta}>{c.latency} ms</span> : null}
                    {c.server ? <span style={mcpMeta}>{c.server}</span> : null}
                    {c.persona ? <span style={{ ...mcpMeta, color: personaTone(c.persona) }}>{c.persona}</span> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </QueryState>
      </Panel>
      <Panel {...pv("detail")} title="Detail" eyebrow="Selected evidence" status={detail ? "Record selected" : undefined}>
        <QueryState empty={!detail} emptyTitle="No record selected" emptyText="Choose a governance request or MCP call to inspect its complete details without opening a modal.">
          {detail ? (
            <div style={css("display:flex;flex-direction:column;gap:14px;min-width:0;")}>
              <h3 style={css("margin:0;font-family:var(--font-sans,system-ui);font-size:16px;line-height:1.5;color:var(--text-primary);overflow-wrap:anywhere;")}>{detail.title}</h3>
              {(detail.rows?.length ?? 0) > 0 ? <StructuredValue value={Object.fromEntries(detail.rows ?? [])} /> : null}
              {detail.body && detail.bodyFormat === "log" ? (
                <Suspense fallback={<pre style={css("margin:0;font-family:var(--font-mono);font-size:14px;line-height:1.5;color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;")}>{detail.body}</pre>}>
                  <LazyCodeBlock code={detail.body} language="plaintext" />
                </Suspense>
              ) : detail.body ? (
                <p style={css("margin:0;font-family:var(--font-sans,system-ui);font-size:16px;line-height:1.6;color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;")}>{detail.body}</p>
              ) : null}
            </div>
          ) : null}
        </QueryState>
      </Panel>
    </div>
  );
}
