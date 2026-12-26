/** The knowledge ENTRIES BROWSER panel: GET /platform/knowledge/entries
 * (paged) with namespace/source/content filters, operator-note quick chips,
 * and the in-panel entry detail. */

import { useMemo, useRef, useState } from "react";
import type { ChangeEvent, FormEvent, JSX } from "react";

import { useKnowledgeEntries } from "../../../api/knowledge";
import type { KnowledgeEntry } from "../../../api/knowledge";
import { Panel, QueryState } from "../../ui";
import StructuredValue from "../StructuredValue";
import { RowTable } from "../data/RowTable";
import type { DataRow, PageColumn, SortState } from "../data/types";
import { ContentBody, ellipsize, fmtInt } from "./helpers";

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
const EMPTY_SELECTION = new Set<string>();
const NUMERIC_FIELDS = new Set<string>();
const COLUMNS: PageColumn[] = [
  { field: "namespace", label: "Namespace", essential: true, minWidth: 180, render: (value) => String(value || "Unscoped") },
  { field: "source_type", label: "Source", minWidth: 120, render: (value) => String(value ?? "Unavailable") },
  { field: "model_id", label: "Model", minWidth: 140, render: (value) => String(value ?? "Unavailable") },
  {
    field: "content",
    label: "Content preview",
    minWidth: 260,
    render: (value) => {
      const full = String(value ?? "");
      const truncated = full.replace(/\s+/g, " ").trim().length > 140;
      return (
        <>
          <span>{ellipsize(full, 140)}</span>
          {truncated ? <span className="knowledge-preview-note">Preview only. Select Inspect to read the full entry.</span> : null}
        </>
      );
    },
  },
  {
    field: "created_at",
    label: "Created",
    kind: "time",
    minWidth: 170,
    render: (value) => value ? new Date(String(value)).toLocaleString() : "Unavailable",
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
      const compared = String(av ?? "").localeCompare(String(bv ?? ""), undefined, { numeric: true });
      return compared === 0 ? a.index - b.index : compared * direction;
    })
    .map(({ row }) => row);
}

interface EntriesFilters {
  namespace: string;
  source_type: string;
  q: string;
}

export function EntriesPanel(): JSX.Element {
  const [filters, setFilters] = useState<EntriesFilters>({ namespace: "", source_type: "", q: "" });
  const [applied, setApplied] = useState<EntriesFilters>({ namespace: "", source_type: "", q: "" });
  const [offset, setOffset] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sort, setSort] = useState<SortState>({ field: "created_at", direction: "descending" });
  const tableRegionRef = useRef<HTMLDivElement>(null);

  const q = useKnowledgeEntries({
    namespace: applied.namespace || undefined,
    source_type: applied.source_type || undefined,
    q: applied.q || undefined,
    limit: pageSize,
    offset,
  });

  const applyFilters = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    setApplied({ ...filters });
    setOffset(0);
    setSelectedId(null);
  };

  const clearFilters = (): void => {
    setFilters({ namespace: "", source_type: "", q: "" });
    setApplied({ namespace: "", source_type: "", q: "" });
    setOffset(0);
    setSelectedId(null);
  };

  const items = q.data?.items ?? [];
  const tableRows = useMemo<DataRow[]>(
    () => sortedRows(items.map((item) => ({ ...item })), sort),
    [items, sort],
  );
  const selectedRow = tableRows.find((row) => String(row["id"]) === selectedId) ?? null;
  const sel = items.find((item) => item.id === selectedId) ?? null;
  const total = q.data?.total ?? 0;
  const canPrev = offset > 0;
  const canNext = offset + items.length < total;
  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = offset + items.length;
  const hasFilters = Boolean(applied.namespace || applied.source_type || applied.q);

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

  const closeDetail = (): void => {
    setSelectedId(null);
    tableRegionRef.current?.focus();
  };

  return (
    <div className={`knowledge-entry-layout${sel ? " has-detail" : ""}`}>
      <Panel
        title="Entries"
        status={q.isLoading && !q.data ? "Loading" : total === 0 ? "0 entries" : `${pageStart} to ${pageEnd} of ${fmtInt(total)}`}
        padding="none"
      >
        <div className="knowledge-entries-controls">
          <div className="knowledge-actions" role="group" aria-label="Operator note filters">
            <span className="knowledge-note">Operator notes</span>
            {[
              { label: "VR", ns: "vr.operator_note." },
              { label: "Malware", ns: "malware.operator_note." },
            ].map((quickFilter) => {
              const active = applied.namespace === `${quickFilter.ns}*`;
              return (
                <button
                  key={quickFilter.ns}
                  type="button"
                  className="knowledge-button"
                  aria-pressed={active}
                  onClick={() => {
                    const next = { namespace: `${quickFilter.ns}*`, source_type: "", q: "" };
                    setFilters(next);
                    setApplied(next);
                    setOffset(0);
                    setSelectedId(null);
                  }}
                >
                  {quickFilter.label}
                </button>
              );
            })}
          </div>
          <form onSubmit={applyFilters} className="knowledge-filter-grid">
            <label className="knowledge-field">
              <span>Namespace</span>
              <input
                className="knowledge-input"
                type="text"
                value={filters.namespace}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setFilters((current) => ({ ...current, namespace: event.target.value }))}
                placeholder="Exact value or prefix"
                autoComplete="off"
              />
            </label>
            <label className="knowledge-field">
              <span>Source type</span>
              <input
                className="knowledge-input"
                type="text"
                value={filters.source_type}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setFilters((current) => ({ ...current, source_type: event.target.value }))}
                autoComplete="off"
              />
            </label>
            <label className="knowledge-field">
              <span>Content search</span>
              <input
                className="knowledge-input"
                type="text"
                value={filters.q}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setFilters((current) => ({ ...current, q: event.target.value }))}
                placeholder="Substring or text query"
                autoComplete="off"
              />
            </label>
            <div className="knowledge-actions">
              <button type="submit" className="knowledge-button knowledge-button--primary">Apply filters</button>
              <button type="button" className="knowledge-button" onClick={clearFilters}>Clear all</button>
            </div>
          </form>
        </div>

        <QueryState
          loading={q.isLoading && !q.data}
          error={q.isError && !q.data ? q.error : null}
          empty={!q.isLoading && !q.isError && items.length === 0}
          emptyTitle={hasFilters ? "No matching entries" : "No knowledge entries yet"}
          emptyText={hasFilters ? "Adjust or clear the filters to widen the result set." : "Add an operator note or ingest knowledge to populate the corpus."}
          onRetry={() => void q.refetch()}
        >
          {q.isError && q.data ? (
            <div className="knowledge-entries-controls" role="alert">
              <p className="knowledge-error">Refresh failed. Showing the last successful entries.</p>
              <button type="button" className="knowledge-button" onClick={() => void q.refetch()}>Retry</button>
            </div>
          ) : null}
          <RowTable
            rows={tableRows}
            columns={COLUMNS}
            numericFields={NUMERIC_FIELDS}
            idField="id"
            caption="Knowledge entries on the current result page"
            preferenceKey="knowledge-entries"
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
          <div className="knowledge-pager">
            <span>{pageStart} to {pageEnd} of {fmtInt(total)}</span>
            <span className="knowledge-note">Sorting applies to this page.</span>
            <label className="knowledge-field">
              <span>Rows</span>
              <select
                className="knowledge-select"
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
            <div className="knowledge-actions">
              <button type="button" className="knowledge-button" disabled={!canPrev} onClick={() => changePage(Math.max(0, offset - pageSize))}>Previous</button>
              <button type="button" className="knowledge-button" disabled={!canNext} onClick={() => changePage(offset + pageSize)}>Next</button>
            </div>
          </div>
        </QueryState>
      </Panel>
      {sel ? <EntryDetail entry={sel} onClose={closeDetail} /> : null}
    </div>
  );
}

function EntryDetail({ entry, onClose }: { entry: KnowledgeEntry; onClose: () => void }): JSX.Element {
  return (
    <Panel
      title={entry.namespace || "Unscoped entry"}
      status={<code>Entry {entry.id}</code>}
      actions={<button type="button" className="knowledge-button" onClick={onClose}>Close</button>}
    >
      <dl className="knowledge-detail">
        <dt>Namespace</dt>
        <dd><span className="knowledge-chip">{entry.namespace || "Unscoped"}</span></dd>
        <dt>Source type</dt>
        <dd>{entry.source_type ? <span className="knowledge-chip knowledge-chip--accent">{entry.source_type}</span> : "Unavailable"}</dd>
        <dt>Model</dt>
        <dd>{entry.model_id ? <code>{entry.model_id}</code> : "Unavailable"}</dd>
        <dt>Created</dt>
        <dd>{entry.created_at ?? "Unavailable"}</dd>
        <dt className="knowledge-detail__wide">Content</dt>
        <dd className="knowledge-detail__wide"><ContentBody text={entry.content ?? ""} /></dd>
        <dt className="knowledge-detail__wide">Metadata</dt>
        <dd className="knowledge-detail__wide">
          {entry.entry_metadata == null ? "None" : <StructuredValue value={entry.entry_metadata} />}
        </dd>
      </dl>
    </Panel>
  );
}
