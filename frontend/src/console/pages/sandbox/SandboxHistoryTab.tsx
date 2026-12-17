/** The sandbox Recent Runs tab: the recent execution history table. */

import type { JSX } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useSandboxHistory } from "../../../api/sandbox";
import type { SandboxHistoryRow } from "../../../api/sandbox";
import { fmtDuration } from "./helpers";

export function SandboxHistoryTab(): JSX.Element {
  const q = useSandboxHistory();
  const rows: SandboxHistoryRow[] = q.data ?? [];

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[13px] text-muted-foreground">
          Recent executions dispatched across the platform{q.data === undefined ? "" : ` (${rows.length} records)`}:
        </p>
        <Button variant="outline" size="sm" onClick={() => void q.refetch()} disabled={q.isFetching}>
          {q.isFetching ? "Refreshing…" : "Refresh"}
        </Button>
      </div>

      {q.isPending ? (
        <div className="flex items-center gap-2 text-muted-foreground" role="status">
          <Spinner aria-hidden="true" /> <span>Loading recent executions…</span>
        </div>
      ) : q.isError ? (
        <div className="flex flex-col items-start gap-2">
          <Alert variant="destructive">
            <AlertTitle>Could not load recent executions</AlertTitle>
            <AlertDescription>{q.error instanceof Error ? q.error.message : "Request failed"}</AlertDescription>
          </Alert>
          <Button variant="outline" size="sm" onClick={() => void q.refetch()}>Retry</Button>
        </div>
      ) : rows.length === 0 ? (
        <Empty><EmptyHeader><EmptyTitle>No recent execution records found.</EmptyTitle></EmptyHeader></Empty>
      ) : (
        <div role="region" aria-label="Recent sandbox executions" tabIndex={0} className="max-w-full min-w-0 overflow-x-auto rounded-md border border-border">
          <Table aria-label="Recent sandbox executions">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Time</TableHead>
                <TableHead scope="col">Command (argv)</TableHead>
                <TableHead scope="col" className="text-right">Exit</TableHead>
                <TableHead scope="col" className="text-right">Duration</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>{new Date(row.created_at).toLocaleTimeString()}</TableCell>
                  <TableCell className="break-anywhere whitespace-normal"><code>{row.argv.join(" ")}</code></TableCell>
                  <TableCell className="text-right tabular-nums">
                    <Badge variant={row.exit_code === 0 ? "secondary" : "destructive"}>
                      exit {row.exit_code ?? "—"}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap tabular-nums">{fmtDuration(row.duration_s)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
