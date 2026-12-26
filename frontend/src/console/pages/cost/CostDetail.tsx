/**
 * `admin:cost` detail segment (req 47): filterable, paginated LLM interaction
 * log with a per-run drill-in side panel. The draft filter state is local so
 * an operator can compose several filter changes before applying; the applied
 * `props.filters` drives the actual `/admin/llm-log` fetch (and resets
 * pagination on identity change). A module `<select>` is populated from a
 * bounded discovery fetch (200 recent rows) and, on pick, expands to the
 * exact task_type list that module owns, so filtering stays server-side.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, FormEvent, JSX } from "react";

import type { LlmLogEntry, LlmLogQuery } from "../../../api/cost";
import { useLlmLog, useRunBreakdown } from "../../../api/cost";
import { Panel, QueryState } from "../../ui";
import { RowTable } from "../data/RowTable";
import type { DataRow, PageColumn, SortState } from "../data/types";
import { EMPTY_DETAIL_FILTERS, fmtInt, fmtUsd, moduleOf } from "./kit";
import type { CostDetailProps, DetailFilters } from "./kit";

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
const EMPTY_SELECTION = new Set<string>();
const NUMERIC_FIELDS = new Set(["cost_usd"]);
const COLUMNS: PageColumn[] = [
  {
    field: "timestamp",
    label: "When",
    kind: "time",
    minWidth: 180,
    render: (value) => new Date(String(value)).toLocaleString(),
  },
  { field: "model", label: "Model", essential: true, minWidth: 180 },
  { field: "task_type", label: "Task type", minWidth: 160 },
  { field: "cost_usd", label: "Cost", numeric: true, minWidth: 100, render: (value) => fmtUsd(Number(value)) },
  { field: "status", label: "Status", kind: "status", minWidth: 100 },
  { field: "user_id", label: "User", minWidth: 120, render: (value) => String(value || "Unavailable") },
  {
    field: "run_id",
    label: "Run ID",
    minWidth: 200,
    render: (value) => <code>{String(value)}</code>,
  },
];

function compareValues(a: unknown, b: unknown): number {
  if (a == null || a === "") return b == null || b === "" ? 0 : 1;
  if (b == null || b === "") return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

function sortedRows(rows: DataRow[], sort: SortState): DataRow[] {
  const direction = sort.direction === "ascending" ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const nullA = a.row[sort.field] == null || a.row[sort.field] === "";
      const nullB = b.row[sort.field] == null || b.row[sort.field] === "";
      if (nullA !== nullB) return nullA ? 1 : -1;
      const compared = compareValues(a.row[sort.field], b.row[sort.field]);
      return compared === 0 ? a.index - b.index : compared * direction;
    })
    .map(({ row }) => row);
}

interface ModuleDiscovery {
  modules: string[];
  taskTypesByModule: Record<string, string[]>;
}

function splitCommaOr(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function buildQuery(f: DetailFilters, offset: number, limit: number): LlmLogQuery {
  const model = splitCommaOr(f.model);
  const status = splitCommaOr(f.status);
  return {
    limit,
    offset,
    model: model.length ? model : undefined,
    task_type: f.taskType.length ? f.taskType : undefined,
    status: status.length ? status : undefined,
    user_id: f.userId || undefined,
    timestamp_since: f.since ? `${f.since}T00:00:00` : undefined,
    timestamp_until: f.until ? `${f.until}T23:59:59` : undefined,
    cost_usd_min: f.costMin || undefined,
    cost_usd_max: f.costMax || undefined,
  };
}

function activeFilters(filters: DetailFilters): { label: string; clear: () => DetailFilters }[] {
  const result: { label: string; clear: () => DetailFilters }[] = [];
  if (filters.model) result.push({ label: `Model: ${filters.model}`, clear: () => ({ ...filters, model: "" }) });
  if (filters.taskType.length) result.push({ label: `Task types: ${filters.taskType.join(", ")}`, clear: () => ({ ...filters, taskType: [] }) });
  if (filters.userId) result.push({ label: `User: ${filters.userId}`, clear: () => ({ ...filters, userId: "" }) });
  if (filters.status) result.push({ label: `Status: ${filters.status}`, clear: () => ({ ...filters, status: "" }) });
  if (filters.since) result.push({ label: `Since: ${filters.since}`, clear: () => ({ ...filters, since: "" }) });
  if (filters.until) result.push({ label: `Until: ${filters.until}`, clear: () => ({ ...filters, until: "" }) });
  if (filters.costMin) result.push({ label: `Minimum cost: ${filters.costMin}`, clear: () => ({ ...filters, costMin: "" }) });
  if (filters.costMax) result.push({ label: `Maximum cost: ${filters.costMax}`, clear: () => ({ ...filters, costMax: "" }) });
  return result;
}

export default function CostDetail(props: CostDetailProps): JSX.Element {
  const { filters, onFilters } = props;

  const [draft, setDraft] = useState<DetailFilters>(filters);
  const [offset, setOffset] = useState<number>(0);
  const [pageSize, setPageSize] = useState<number>(25);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [moduleSel, setModuleSel] = useState<string>("");
  const [sort, setSort] = useState<SortState>({ field: "timestamp", direction: "descending" });
  const tableRegionRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDraft(filters);
    setOffset(0);
    setSelectedId(null);
  }, [filters]);

  const disc = useLlmLog({ limit: 200 });
  const discovery = useMemo<ModuleDiscovery>(() => {
    const items = disc.data?.items ?? [];
    const byMod: Record<string, Set<string>> = {};
    for (const it of items) {
      const mod = moduleOf(it.task_type);
      if (!byMod[mod]) byMod[mod] = new Set();
      byMod[mod].add(it.task_type);
    }
    const modules = Object.keys(byMod).sort();
    const taskTypesByModule: Record<string, string[]> = {};
    for (const m of modules) {
      taskTypesByModule[m] = Array.from(byMod[m]).sort();
    }
    return { modules, taskTypesByModule };
  }, [disc.data]);

  const effective = useMemo(() => buildQuery(filters, offset, pageSize), [filters, offset, pageSize]);
  const log = useLlmLog(effective);
  const items: LlmLogEntry[] = log.data?.items ?? [];
  const tableRows = useMemo<DataRow[]>(
    () => sortedRows(items.map((item) => ({ ...item })), sort),
    [items, sort],
  );
  const selectedRow = tableRows.find((row) => String(row["id"]) === selectedId) ?? null;
  const selectedRun = selectedRow ? String(selectedRow["run_id"]) : null;
  const breakdown = useRunBreakdown(selectedRun);

  const total = log.data?.total ?? 0;
  const totalCost = log.data?.total_cost_usd ?? 0;
  const canPrev = offset > 0;
  const canNext = offset + items.length < total;
  const filtersActive = activeFilters(filters);

  const toggleSort = (field: string): void => {
    setSort((current) => ({
      field,
      direction: current.field === field && current.direction === "ascending" ? "descending" : "ascending",
    }));
  };

  const changePage = (nextOffset: number): void => {
    setOffset(nextOffset);
    setSelectedId(null);
    tableRegionRef.current?.focus();
  };

  const applyFilters = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    onFilters(draft);
  };

  const closeDetail = (): void => {
    setSelectedId(null);
    tableRegionRef.current?.focus();
  };

  return (
    <div className="cost-stack">
      <Panel title="Filters">
        <form onSubmit={applyFilters}>
          <div className="cost-filter-grid">
            <label className="cost-field">
              <span>Model</span>
              <input
                className="cost-input"
                type="text"
                placeholder="claude-*, gpt-4o (comma OR)"
                value={draft.model}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setDraft({ ...draft, model: event.target.value })}
              />
            </label>
            <label className="cost-field">
              <span>Task types</span>
              <input
                className="cost-input"
                type="text"
                placeholder="Task type list (comma OR)"
                value={draft.taskType.join(", ")}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setDraft({ ...draft, taskType: splitCommaOr(event.target.value) })}
              />
            </label>
            <label className="cost-field">
              <span>Module</span>
              <select
                className="cost-select"
                value={moduleSel}
                onChange={(event: ChangeEvent<HTMLSelectElement>) => {
                  const selectedModule = event.target.value;
                  setModuleSel(selectedModule);
                  if (selectedModule && discovery.taskTypesByModule[selectedModule]) {
                    setDraft({ ...draft, taskType: discovery.taskTypesByModule[selectedModule] });
                  }
                }}
              >
                <option value="">All modules</option>
                {discovery.modules.map((module) => <option key={module} value={module}>{module}</option>)}
              </select>
            </label>
            <label className="cost-field">
              <span>User ID</span>
              <input
                className="cost-input"
                type="text"
                value={draft.userId}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setDraft({ ...draft, userId: event.target.value })}
              />
            </label>
            <label className="cost-field">
              <span>Status</span>
              <input
                className="cost-input"
                type="text"
                placeholder="ok, error (comma OR)"
                value={draft.status}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setDraft({ ...draft, status: event.target.value })}
              />
            </label>
            <label className="cost-field">
              <span>Since</span>
              <input className="cost-input" type="date" value={draft.since} onChange={(event) => setDraft({ ...draft, since: event.target.value })} />
            </label>
            <label className="cost-field">
              <span>Until</span>
              <input className="cost-input" type="date" value={draft.until} onChange={(event) => setDraft({ ...draft, until: event.target.value })} />
            </label>
            <label className="cost-field">
              <span>Minimum cost (USD)</span>
              <input className="cost-input" type="number" step="0.0001" min="0" value={draft.costMin} onChange={(event) => setDraft({ ...draft, costMin: event.target.value })} />
            </label>
            <label className="cost-field">
              <span>Maximum cost (USD)</span>
              <input className="cost-input" type="number" step="0.0001" min="0" value={draft.costMax} onChange={(event) => setDraft({ ...draft, costMax: event.target.value })} />
            </label>
          </div>
          <div className="cost-filter-actions">
            <button type="submit" className="cost-button cost-button--primary">Apply filters</button>
            <button
              type="button"
              className="cost-button"
              onClick={() => {
                setModuleSel("");
                setDraft(EMPTY_DETAIL_FILTERS);
                onFilters(EMPTY_DETAIL_FILTERS);
              }}
            >
              Clear all
            </button>
            <span className="cost-note cost-note--metadata">Module options come from {fmtInt(disc.data?.items.length ?? 0)} recent calls (200-row window).</span>
          </div>
        </form>
        {filtersActive.length > 0 ? (
          <div className="cost-filter-actions" role="group" aria-label="Active filters">
            {filtersActive.map((filter) => (
              <button key={filter.label} type="button" className="cost-chip" onClick={() => onFilters(filter.clear())} aria-label={`Clear ${filter.label}`}>
                {filter.label} ×
              </button>
            ))}
          </div>
        ) : null}
      </Panel>

      <div className="cost-detail-layout">
        <Panel
          className="cost-detail-list"
          title="Interaction log"
          status={`${fmtInt(total)} calls`}
          padding="none"
        >
          <QueryState
            loading={log.isLoading && !log.data}
            error={log.isError && !log.data ? log.error : null}
            empty={!log.isLoading && !log.isError && items.length === 0}
            emptyTitle="No matching LLM calls"
            emptyText="Adjust or clear the filters to widen the result set."
            onRetry={() => void log.refetch()}
          >
            {log.isError && log.data ? (
              <div className="cost-filter-actions" role="alert">
                <span className="cost-error">Refresh failed. Showing the last successful results.</span>
                <button type="button" className="cost-button" onClick={() => void log.refetch()}>Retry</button>
              </div>
            ) : null}
            <RowTable
              rows={tableRows}
              columns={COLUMNS}
              numericFields={NUMERIC_FIELDS}
              idField="id"
              caption="LLM interactions on the current result page"
              preferenceKey="cost-interactions"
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
            <div className="cost-pager">
              <span>
                {total === 0 ? "0 of 0" : `${offset + 1} to ${offset + items.length} of ${fmtInt(total)}`}
              </span>
              <span className="cost-pager-total">Total cost {fmtUsd(totalCost)}</span>
              <span className="cost-note cost-note--metadata">Sorting applies to this page.</span>
              <label className="cost-field">
                <span>Rows</span>
                <select
                  className="cost-select"
                  value={pageSize}
                  onChange={(event) => {
                    setPageSize(Number(event.target.value));
                    setOffset(0);
                    setSelectedId(null);
                  }}
                >
                  {PAGE_SIZE_OPTIONS.map((size) => <option key={size} value={size}>{size}</option>)}
                </select>
              </label>
              <span className="cost-inline-actions">
                <button type="button" className="cost-button" disabled={!canPrev} onClick={() => changePage(Math.max(0, offset - pageSize))}>Previous</button>
                <button type="button" className="cost-button" disabled={!canNext} onClick={() => changePage(offset + pageSize)}>Next</button>
              </span>
            </div>
          </QueryState>
        </Panel>

        {selectedRun ? (
          <Panel
            className="cost-run-detail"
            title="Run breakdown"
            status={<code>{selectedRun}</code>}
            actions={<button type="button" className="cost-button" onClick={closeDetail}>Close</button>}
          >
            <QueryState
              loading={breakdown.isLoading}
              error={breakdown.isError ? breakdown.error : null}
              empty={!breakdown.isLoading && !breakdown.isError && !breakdown.data}
              emptyTitle="No run breakdown"
              emptyText="No per-model cost rows were recorded for this run."
              onRetry={() => void breakdown.refetch()}
            >
              {breakdown.data ? (
                <>
                  <dl className="cost-kv">
                    <dt>Total cost</dt><dd>{fmtUsd(breakdown.data.total_cost_usd)}</dd>
                    <dt>Total tokens</dt><dd>{fmtInt(breakdown.data.total_tokens)}</dd>
                    <dt>Cache hit rate</dt><dd>{(breakdown.data.cache_hit_rate * 100).toFixed(1)}%</dd>
                    <dt>Cache read tokens</dt><dd>{fmtInt(breakdown.data.cache_read_tokens)}</dd>
                    <dt>Cache write tokens</dt><dd>{fmtInt(breakdown.data.cache_write_tokens)}</dd>
                  </dl>
                  {breakdown.data.models.length === 0 ? (
                    <p className="cost-note">No per-model rows were recorded for this run.</p>
                  ) : (
                    <div className="cost-table-region" role="region" aria-label="Per-model run costs" tabIndex={0}>
                      <table className="cost-table">
                        <caption className="ui-sr-only">Per-model costs for the selected run</caption>
                        <thead>
                          <tr><th scope="col">Model</th><th scope="col" className="cost-numeric">Cost</th><th scope="col" className="cost-numeric">Calls</th><th scope="col" className="cost-numeric">Tokens</th></tr>
                        </thead>
                        <tbody>
                          {breakdown.data.models.map((model) => (
                            <tr key={model.model_id}>
                              <th scope="row">{model.model_id}</th>
                              <td className="cost-numeric">{fmtUsd(model.cost_usd)}</td>
                              <td className="cost-numeric">{fmtInt(model.call_count)}</td>
                              <td className="cost-numeric">{fmtInt(model.total_tokens)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              ) : null}
            </QueryState>
          </Panel>
        ) : null}
      </div>
    </div>
  );
}
