/** The sandbox Recent Runs tab: the recent execution history table. */

import { useMemo, useRef, useState } from "react";
import type { JSX } from "react";

import { useSandboxHistory } from "../../../api/sandbox";
import type { SandboxHistoryRow } from "../../../api/sandbox";
import { Panel, QueryState } from "../../ui";
import { RowTable } from "../data/RowTable";
import type { DataRow, PageColumn, SortState } from "../data/types";
import { fmtDuration } from "./helpers";

const EMPTY_SELECTION = new Set<string>();
const NUMERIC_FIELDS = new Set(["exit_code", "duration_s"]);
const COLUMNS: PageColumn[] = [
  {
    field: "command",
    label: "Command",
    essential: true,
    minWidth: 280,
    render: (value) => <code>{String(value)}</code>,
  },
  {
    field: "created_at",
    label: "Time",
    kind: "time",
    minWidth: 180,
    render: (value) => new Date(String(value)).toLocaleString(),
  },
  {
    field: "exit_code",
    label: "Exit code",
    numeric: true,
    minWidth: 100,
    render: (value) => value == null ? "No exit code" : Number(value) === 0 ? "0 (success)" : `${String(value)} (failed)`,
  },
  {
    field: "duration_s",
    label: "Duration",
    numeric: true,
    minWidth: 100,
    render: (value) => fmtDuration(Number(value)),
  },
];

function sortedRows(rows: DataRow[], sort: SortState): DataRow[] {
  const direction = sort.direction === "ascending" ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const av = a.row[sort.field];
      const bv = b.row[sort.field];
      const nullA = av == null || av === "";
      const nullB = bv == null || bv === "";
      if (nullA !== nullB) return nullA ? 1 : -1;
      const compared = typeof av === "number" && typeof bv === "number"
        ? av - bv
        : String(av ?? "").localeCompare(String(bv ?? ""), undefined, { numeric: true });
      return compared === 0 ? a.index - b.index : compared * direction;
    })
    .map(({ row }) => row);
}

export function SandboxHistoryTab(): JSX.Element {
  const q = useSandboxHistory();
  const rows: SandboxHistoryRow[] = q.data ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sort, setSort] = useState<SortState>({ field: "created_at", direction: "descending" });
  const tableRegionRef = useRef<HTMLDivElement>(null);
  const tableRows = useMemo<DataRow[]>(
    () => sortedRows(rows.map((row) => ({ ...row, command: row.argv.join(" ") })), sort),
    [rows, sort],
  );
  const selectedRow = tableRows.find((row) => String(row["id"]) === selectedId) ?? null;
  const selected = rows.find((row) => row.id === selectedId) ?? null;

  const toggleSort = (field: string): void => {
    setSort((current) => ({
      field,
      direction: current.field === field && current.direction === "ascending" ? "descending" : "ascending",
    }));
  };

  return (
    <div className="sandbox-stack">
      <Panel
        className="sandbox-panel"
        title="Recent runs"
        status={`${rows.length} records`}
        padding="none"
        actions={<button type="button" className="sandbox-button" onClick={() => void q.refetch()}>Refresh</button>}
      >
        <QueryState
          loading={q.isLoading}
          error={q.isError ? q.error : null}
          empty={!q.isLoading && !q.isError && rows.length === 0}
          emptyTitle="No recent executions"
          emptyText="Commands run in the terminal will appear here with their outcome and duration."
          onRetry={() => void q.refetch()}
        >
          <RowTable
            rows={tableRows}
            columns={COLUMNS}
            numericFields={NUMERIC_FIELDS}
            idField="id"
            caption="Recent sandbox executions"
            preferenceKey="sandbox-history"
            sort={sort}
            onSort={toggleSort}
            orderNeedsRefresh={false}
            onReapplySort={() => setSort((current) => ({ ...current }))}
            regionRef={tableRegionRef}
            sel={selectedRow}
            setSel={(row) => setSelectedId(row ? String(row["id"]) : null)}
            selected={EMPTY_SELECTION}
            toggleRow={(row) => setSelectedId(String(row["id"]))}
            toggleAll={() => setSelectedId(null)}
            bulkEnabled={false}
          />
        </QueryState>
      </Panel>
      {selected ? <HistoryDetail row={selected} onClose={() => {
        setSelectedId(null);
        tableRegionRef.current?.focus();
      }} /> : null}
    </div>
  );
}

function HistoryDetail({ row, onClose }: { row: SandboxHistoryRow; onClose: () => void }): JSX.Element {
  const flags = [
    row.timed_out ? "Timed out" : null,
    row.oom ? "Out of memory" : null,
    row.truncated ? "Output truncated" : null,
  ].filter(Boolean);
  return (
    <Panel
      title="Execution detail"
      eyebrow={<code>{row.id}</code>}
      actions={<button type="button" className="sandbox-button" onClick={onClose}>Close</button>}
    >
      <dl className="sandbox-detail-grid">
        <dt className="sandbox-detail-wide">Command</dt>
        <dd className="sandbox-detail-wide"><pre className="sandbox-detail-command">{row.argv.join(" ")}</pre></dd>
        <dt>Executed</dt><dd>{new Date(row.created_at).toLocaleString()}</dd>
        <dt>Actor user ID</dt><dd>{row.actor_user_id ?? "—"}</dd>
        <dt>Exit code</dt><dd>{row.exit_code ?? "No exit code"}</dd>
        <dt>Duration</dt><dd>{fmtDuration(row.duration_s)}</dd>
        <dt>Execution flags</dt><dd>{flags.length ? flags.join(", ") : "None"}</dd>
      </dl>
    </Panel>
  );
}
