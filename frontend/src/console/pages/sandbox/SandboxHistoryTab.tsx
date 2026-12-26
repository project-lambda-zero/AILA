/** The sandbox Recent Runs tab: the recent execution history table. */

import { useRef, useState } from "react";
import type { JSX, KeyboardEvent } from "react";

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

function activateHistoryRow(event: KeyboardEvent<HTMLTableRowElement>, activate: () => void): void {
  if (event.target !== event.currentTarget) return;
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    activate();
  }
}

export function SandboxHistoryTab(): JSX.Element {
  const q = useSandboxHistory();
  const rows: SandboxHistoryRow[] = q.data ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const tableRegionRef = useRef<HTMLDivElement>(null);
  const selected = rows.find((row) => row.id === selectedId) ?? null;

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
        <Empty><EmptyHeader><EmptyTitle>No recent executions. Commands run in the terminal will appear here.</EmptyTitle></EmptyHeader></Empty>
      ) : (
        <div ref={tableRegionRef} role="region" aria-label="Recent sandbox executions" tabIndex={0} className="max-w-full min-w-0 overflow-x-auto rounded-md border border-border">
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
              {rows.map((row) => {
                const active = selectedId === row.id;
                const activate = () => setSelectedId((current) => current === row.id ? null : row.id);
                return (
                  <TableRow
                    key={row.id}
                    data-state={active ? "selected" : undefined}
                    aria-selected={active}
                    tabIndex={0}
                    onClick={activate}
                    onKeyDown={(event) => activateHistoryRow(event, activate)}
                    className="cursor-pointer"
                  >
                    <TableCell>{new Date(row.created_at).toLocaleTimeString()}</TableCell>
                    <TableCell className="break-anywhere whitespace-normal"><code>{row.argv.join(" ")}</code></TableCell>
                    <TableCell className="text-right tabular-nums">
                      <Badge variant={row.exit_code === 0 ? "secondary" : "destructive"}>
                        exit {row.exit_code ?? "—"}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap tabular-nums">{fmtDuration(row.duration_s)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      {selected ? (
        <HistoryDetail
          row={selected}
          onClose={() => {
            setSelectedId(null);
            tableRegionRef.current?.focus();
          }}
        />
      ) : null}
    </section>
  );
}

function HistoryDetail({ row, onClose }: { row: SandboxHistoryRow; onClose: () => void }): JSX.Element {
  const flags = [
    row.timed_out ? "Timed out" : null,
    row.oom ? "Out of memory" : null,
    row.truncated ? "Output truncated" : null,
  ].filter(Boolean);
  return (
    <section aria-labelledby={`sandbox-history-${row.id}`} className="rounded-md border border-border bg-card">
      <header className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/50 px-3 py-2">
        <h2 id={`sandbox-history-${row.id}`} className="m-0 flex-1 text-sm font-medium">Execution detail <code className="text-muted-foreground">{row.id}</code></h2>
        <Button type="button" variant="outline" size="sm" onClick={onClose}>Close</Button>
      </header>
      <dl className="m-0 grid grid-cols-[minmax(110px,160px)_minmax(0,1fr)] gap-x-3 gap-y-2 p-3 text-sm">
        <dt className="col-span-full text-muted-foreground">Command</dt>
        <dd className="col-span-full m-0"><pre className="m-0 whitespace-pre-wrap break-words rounded-md bg-muted/30 p-2 font-mono text-[13px]">{row.argv.join(" ")}</pre></dd>
        <dt className="text-muted-foreground">Executed</dt><dd className="m-0">{new Date(row.created_at).toLocaleString()}</dd>
        <dt className="text-muted-foreground">Actor user ID</dt><dd className="m-0">{row.actor_user_id ?? "Not recorded"}</dd>
        <dt className="text-muted-foreground">Exit code</dt><dd className="m-0">{row.exit_code ?? "No exit code"}</dd>
        <dt className="text-muted-foreground">Duration</dt><dd className="m-0">{fmtDuration(row.duration_s)}</dd>
        <dt className="text-muted-foreground">Execution flags</dt><dd className="m-0">{flags.length ? flags.join(", ") : "None"}</dd>
      </dl>
    </section>
  );
}
