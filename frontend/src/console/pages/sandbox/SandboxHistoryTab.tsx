/** The sandbox Recent Runs tab: the recent execution history table. */

import {
  Button,
  InlineLoading,
  InlineNotification,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@carbon/react";
import type { JSX } from "react";

import { useSandboxHistory } from "../../../api/sandbox";
import type { SandboxHistoryRow } from "../../../api/sandbox";
import { css } from "../../css";
import { fmtDuration } from "./helpers";
import { chipOk, chipWarn } from "./styles";

export function SandboxHistoryTab(): JSX.Element {
  const q = useSandboxHistory();
  const rows: SandboxHistoryRow[] = q.data ?? [];

  return (
    <div style={css("flex:1;min-height:0;overflow:auto;padding:var(--space-4) var(--space-5);display:flex;flex-direction:column;gap:var(--space-3);")}>
      <div style={css("display:flex;align-items:center;justify-content:space-between;gap:var(--space-2);")}>
        <span style={css("font-family:var(--font-mono);font-size:13px;color:var(--text-muted);")}>
          Recent executions dispatched across the platform{q.data === undefined ? "" : ` (${rows.length} records)`}:
        </span>
        <Button kind="ghost" size="sm" onClick={() => void q.refetch()} disabled={q.isFetching}>
          {q.isFetching ? "Refreshing…" : "Refresh"}
        </Button>
      </div>

      {q.isPending ? (
        <InlineLoading status="active" description="Loading recent executions…" />
      ) : q.isError ? (
        <div style={css("display:flex;flex-direction:column;align-items:flex-start;gap:var(--space-2);")}>
          <InlineNotification
            kind="error"
            role="alert"
            lowContrast
            hideCloseButton
            title="Could not load recent executions"
            subtitle={q.error instanceof Error ? q.error.message : "Request failed"}
          />
          <Button kind="ghost" size="sm" onClick={() => void q.refetch()}>Retry</Button>
        </div>
      ) : rows.length === 0 ? (
        <InlineNotification
          kind="info"
          lowContrast
          hideCloseButton
          title="No recent execution records found."
        />
      ) : (
        <TableContainer
          title="Recent sandbox executions"
          role="region"
          aria-label="Recent sandbox executions"
          tabIndex={0}
          style={{ maxWidth: "100%", minWidth: 0, overflowX: "auto" }}
        >
          <Table size="sm">
            <TableHead>
              <TableRow>
                <TableHeader scope="col">Time</TableHeader>
                <TableHeader scope="col">Command (argv)</TableHeader>
                <TableHeader scope="col" style={{ textAlign: "right" }}>Exit</TableHeader>
                <TableHeader scope="col" style={{ textAlign: "right" }}>Duration</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>{new Date(r.created_at).toLocaleTimeString()}</TableCell>
                  <TableCell style={{ overflowWrap: "anywhere" }}><code>{r.argv.join(" ")}</code></TableCell>
                  <TableCell style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                    <span style={r.exit_code === 0 ? chipOk : chipWarn}>
                      exit {r.exit_code ?? "\u2014"}
                    </span>
                  </TableCell>
                  <TableCell style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                    {fmtDuration(r.duration_s)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </div>
  );
}
