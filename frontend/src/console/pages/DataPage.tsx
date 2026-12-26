/** The declarative backend-backed list window. Thin composition over the
 * data/ split: useDataRows (fetch/filter/page), FilterBar, RowTable,
 * DetailPanel, the typed create/edit FieldForm modal, the action modals, and
 * the per-row floater viewer. Configs are declared in configs.ts as focused
 * parts (see data/types.ts). */

import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, JSX, ReactNode } from "react";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useAuth } from "../../api/auth";
import { apiFetch, API_BASE } from "../../api/client";
import type { WindowChromeProps, PageOpenerProps } from "../contract";
import { css } from "../css";
import { Dialog } from "../ui/Dialog";
import { Panel } from "../ui/Panel";
import { QueryState } from "../ui/QueryState";
import { ConsoleWindow } from "../window";
import { ActionModals } from "./data/ActionModals";
import type { ActionFormState, RevealState } from "./data/ActionModals";
import { BulkBar } from "./data/BulkBar";
import { DetailPanel } from "./data/DetailPanel";
import { FilterBar } from "./data/FilterBar";
import { RowTable } from "./data/RowTable";
import { RowViewerWindow } from "./data/RowViewerWindow";
import { fillTemplate, filterHasValue, recordName, rowIdentifier, visibleFields, visibleRowActions } from "./data/rows";
import type { ActionBody, DataRow, PageAction, PageConfig } from "./data/types";
import { useDataRows } from "./data/useDataRows";
import "./data/DataPage.css";
import FieldForm from "./FieldForm";
import type { FormSpec } from "./FieldForm";
import { CREATE_FORMS, EDIT_FORMS } from "./formSpecs";

export type { ActionField, PageAction, PageColumn, PageConfig, PageFilter } from "./data/types";

export interface DataPageProps extends WindowChromeProps, PageOpenerProps {
  config: PageConfig;
  /** Registry key (`${moduleId}:${pageId}`) used to look up the matching
   * typed create/edit form. Every registry entry passes this explicitly;
   * without it, DataPage has no way to reach the correct form. */
  configKey: string;
  /** When set, the "New record" button opens this instead of the typed form
   * modal (targets create is a multipart upload wizard, not a field form). */
  onNewClick?: () => void;
  /** When set, a row's visible Inspect/Open action opens a dedicated window
   * (e.g. a forensics project detail) instead of the in-window detail panel. */
  onRowActivate?: (row: DataRow) => void;
  /** When set, the in-window detail panel's body is this renderer instead
   * of the generic field grid. Receives the selected row. Used for
   * drill-down panels (e.g. a target row's investigations). */
  detailBody?: (row: DataRow) => ReactNode;
  /** Node rendered in the filter/toolbar bar (right group, next to
   * pageActions). Lets a bespoke wrapper add a page-level control that
   * carries local React state -- e.g. a "preview applicable" button that
   * opens a query overlay -- without inventing a config-level capability. */
  toolbarExtra?: ReactNode;
}

interface ConfirmState {
  title: string;
  message: string;
  confirmLabel: string;
  destructive?: boolean;
  run: () => void;
}

export default function DataPage(props: DataPageProps): JSX.Element {
  const { config, configKey, onNewClick, onRowActivate, detailBody, toolbarExtra, onBack, onMinimize, isFullscreen, onToggleFullscreen, onOpenPage, windowId, title: windowTitle, isFocused, onFocus } = props;
  // SAFETY: every CREATE_FORMS/EDIT_FORMS literal is FormSpec-shaped; the cast
  // narrows the literal map to the shared contract for a dynamic registry key.
  const createSpec: FormSpec | undefined = (CREATE_FORMS as Record<string, FormSpec>)[configKey];
  const editSpec: FormSpec | undefined = (EDIT_FORMS as Record<string, FormSpec>)[configKey];
  const idField = config.idField ?? "id";
  const isGodTier = useAuth((s) => s.user?.role === "admin" && !s.user?.team_id);
  const data = useDataRows(config, configKey);
  const {
    endpoint, activeScope, scopeParents, setScope, isLoading, isFetching, isError, error,
    dataUpdatedAt, rows, allRows, total, columns, numericFields, page, pageCount,
    pageSize, setPageSize, setPage, sort, toggleSort, orderNeedsRefresh, reapplySort,
    filterVals, clearFilters, setFilter, toggleFilter, setRangeFilter, optionsFor,
  } = data;
  const filters = config.filters ?? [];
  const pagination = Boolean(config.pagination);
  const bulkActions = config.bulkActions ?? [];

  const [selId, setSelId] = useState<string | null>(null);
  const sel = useMemo(
    () => selId === null ? null : allRows.find((row) => rowIdentifier(row, idField) === selId) ?? null,
    [allRows, selId, idField],
  );
  const selectRow = (row: DataRow | null): void => setSelId(row ? rowIdentifier(row, idField) || null : null);

  // A removed record must not remain as an indefinitely stale detail snapshot.
  useEffect(() => {
    if (selId !== null && !isLoading && !allRows.some((row) => rowIdentifier(row, idField) === selId)) setSelId(null);
  }, [allRows, idField, isLoading, selId]);

  // Which form is open (if any); the edit form targets the selected row.
  const [formMode, setFormMode] = useState<"create" | "edit" | null>(null);
  const [pendingSelectFirst, setPendingSelectFirst] = useState<number | null>(null);
  useEffect(() => {
    if (pendingSelectFirst === null || dataUpdatedAt <= pendingSelectFirst || allRows.length === 0) return;
    setPendingSelectFirst(null);
    selectRow(allRows[0]);
  }, [pendingSelectFirst, dataUpdatedAt, allRows]);

  const [viewerId, setViewerId] = useState<string | null>(null);
  const viewerRow = useMemo(
    () => viewerId === null ? null : allRows.find((row) => rowIdentifier(row, idField) === viewerId) ?? null,
    [allRows, viewerId, idField],
  );
  useEffect(() => {
    if (viewerId !== null && !isLoading && !allRows.some((row) => rowIdentifier(row, idField) === viewerId)) setViewerId(null);
  }, [allRows, idField, isLoading, viewerId]);
  const openViewer = (row: DataRow): void => setViewerId(rowIdentifier(row, idField));
  const closeViewer = (): void => setViewerId(null);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const tableRegionRef = useRef<HTMLDivElement>(null);
  const focusResultsAfterPage = useRef(false);

  const changePage = (nextPage: number): void => {
    focusResultsAfterPage.current = true;
    setPage(nextPage);
  };
  const changePageSize = (size: number): void => {
    focusResultsAfterPage.current = true;
    setPageSize(size);
  };
  useEffect(() => {
    if (!focusResultsAfterPage.current || isLoading) return;
    focusResultsAfterPage.current = false;
    tableRegionRef.current?.focus();
  }, [isLoading, page, pageSize, rows]);

  const qc = useQueryClient();
  const invalidateList = (): void => {
    void qc.invalidateQueries({ queryKey: ["datapage", endpoint] });
  };

  // ---- delete only (create/update belong in real typed wizards) --------
  const del = useMutation({
    mutationFn: (path: string) => apiFetch<unknown>(path, { method: "DELETE" }),
    onSuccess: () => {
      invalidateList();
      setSelId(null);
    },
  });
  const doDelete = (row: DataRow): void => {
    if (!config.delete) return;
    const name = recordName(row, columns, idField);
    setConfirmState({
      title: `Delete ${name}`,
      message: `Delete ${name}? This cannot be undone.`,
      confirmLabel: `Delete ${name}`,
      destructive: true,
      run: () => del.mutate(fillTemplate(config.delete ?? "", activeScope, rowIdentifier(row, idField))),
    });
  };

  // ---- row + page + bulk actions (PageAction) ---------------------------

  const action = useMutation({
    mutationFn: ({ path, method, body }: { path: string; method: string; body?: ActionBody }) =>
      apiFetch<unknown>(path, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      }),
    onSuccess: invalidateList,
  });
  // Action-body collection + one-shot reveal state. `actionForm` holds the
  // action awaiting operator input (with its target row); `actionVals` are the
  // in-progress field values; `reveal` holds a completed action's response to
  // show once.
  const [actionForm, setActionForm] = useState<ActionFormState | null>(null);
  const [actionVals, setActionVals] = useState<Record<string, string>>({});
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [reveal, setReveal] = useState<RevealState | null>(null);

  // Fire one action call: path + static body substituted, collected `extra`
  // merged over the body, response captured when the action declares a reveal.
  const fireAction = (a: PageAction, row: DataRow | null, extra?: ActionBody): void => {
    const sub = (s: string): string => fillTemplate(s, activeScope, String(row?.[idField] ?? ""));
    const base: ActionBody = a.body
      ? Object.fromEntries(Object.entries(a.body).map(([k, v]): [string, ActionBody[string]] => [k, typeof v === "string" ? sub(v) : v]))
      : {};
    const merged: ActionBody = { ...base, ...extra };
    const body = Object.keys(merged).length > 0 ? merged : undefined;
    action.mutate(
      { path: sub(a.endpoint), method: a.method, body },
      a.reveal
        ? {
            onSuccess: (data: unknown) => {
              setReveal({ action: a, payload: data });
            },
          }
        : undefined,
    );
  };

  const doAction = (a: PageAction, row: DataRow | null): void => {
    if (a.download) {
      const url = fillTemplate(a.endpoint, activeScope, String(row?.[idField] ?? ""));
      window.open(`${API_BASE}${url.startsWith("/") ? url : `/${url}`}`, "_blank", "noopener");
      return;
    }
    const shown = visibleFields(a, isGodTier);
    if (shown.length > 0) {
      // Prefill declared fields from the row, then collect the rest in a modal
      // whose submit is the explicit confirm.
      const init: Record<string, string> = {};
      for (const f of shown) {
        if (f.fromRow && row && row[f.fromRow] != null) init[f.name] = String(row[f.fromRow]);
      }
      setActionVals(init);
      setActionErr(null);
      setActionForm({ action: a, row });
      return;
    }
    if (a.confirm) {
      setConfirmState({
        title: a.label,
        message: a.confirm,
        confirmLabel: a.label,
        destructive: a.destructive,
        run: () => fireAction(a, row),
      });
      return;
    }
    fireAction(a, row);
  };

  // Serialize the collected action fields (number/tags/string) and fire.
  const submitActionForm = (): void => {
    if (!actionForm) return;
    const { action: a, row } = actionForm;
    const out: ActionBody = {};
    for (const f of visibleFields(a, isGodTier)) {
      const s = (actionVals[f.name] ?? "").trim();
      if (s === "") {
        if (f.required) {
          setActionErr(`${f.label} is required`);
          return;
        }
        continue;
      }
      if (f.type === "number") {
        const n = Number(s);
        if (Number.isNaN(n)) {
          setActionErr(`${f.label} must be a number`);
          return;
        }
        out[f.name] = n;
      } else if (f.type === "tags") {
        out[f.name] = s.split(/[\s,]+/).filter(Boolean);
      } else {
        out[f.name] = s;
      }
    }
    setActionForm(null);
    fireAction(a, row, out);
  };

  // ---- bulk selection ----------------------------------------------------
  // One set of selected row identities (idField values). Checkboxes in the
  // first column toggle membership; the bulk bar fires each bulk action once
  // per selected row via the action mutation, reporting per-row errors.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkResults, setBulkResults] = useState<string | null>(null);
  const toggleRow = (row: DataRow): void => {
    const id = rowIdentifier(row, idField);
    if (!id) return;
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleAll = (): void => {
    setSelected((cur) => {
      const next = new Set(cur);
      const ids = rows.map((row) => rowIdentifier(row, idField)).filter(Boolean);
      const allSelected = ids.length > 0 && ids.every((id) => next.has(id));
      for (const id of ids) {
        if (allSelected) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  };
  const runBulk = async (a: PageAction): Promise<void> => {
    if (selected.size === 0) return;
    setBulkResults(null);
    const ids = Array.from(selected);
    const failures: string[] = [];
    for (const id of ids) {
      try {
        await action.mutateAsync({ path: a.endpoint.replace("{id}", encodeURIComponent(id)), method: a.method, body: a.body });
      } catch {
        failures.push(id);
      }
    }
    setBulkResults(failures.length === 0 ? `Completed for ${ids.length} records.` : `${ids.length - failures.length}/${ids.length} completed. Failed: ${failures.join(", ")}`);
    setSelected(new Set());
  };
  const doBulk = (a: PageAction): void => {
    if (selected.size === 0) return;
    if (a.confirm) {
      setConfirmState({
        title: a.label,
        message: `${a.confirm} (${selected.size} records)`,
        confirmLabel: `${a.label} (${selected.size} records)`,
        destructive: a.destructive,
        run: () => void runBulk(a),
      });
      return;
    }
    void runBulk(a);
  };

  const hasActiveFilters = filters.some((filter) => filterHasValue(filter, filterVals[filter.name]));
  const listInner: JSX.Element = (
    <QueryState
      loading={isLoading}
      error={isError && allRows.length === 0 ? error : undefined}
      empty={!isLoading && rows.length === 0}
      emptyTitle={hasActiveFilters ? "No matching records" : "No records yet"}
      emptyText={hasActiveFilters ? "The active filters produced no matches. Remove a filter or choose Clear all." : config.empty ?? "New records will appear here after they are created."}
      onRetry={() => void data.refetch()}
    >
      <RowTable
        rows={rows}
        columns={columns}
        numericFields={numericFields}
        idField={idField}
        caption={config.title}
        preferenceKey={configKey}
        sort={sort}
        onSort={toggleSort}
        orderNeedsRefresh={orderNeedsRefresh}
        onReapplySort={reapplySort}
        regionRef={tableRegionRef}
        sel={sel}
        setSel={selectRow}
        selected={selected}
        toggleRow={toggleRow}
        toggleAll={toggleAll}
        bulkEnabled={bulkActions.length > 0}
        groupBy={config.groupBy}
        onRowActivate={onRowActivate}
      />
    </QueryState>
  );

  const scopeIdField = config.scopeFrom?.idField ?? "id";
  const listActions = (
    <>
      {config.scopeFrom && scopeParents.length ? (
        <label style={css("display:flex;align-items:center;gap:var(--space-2,8px);font-family:var(--font-sans);font-size:var(--text-body,14px);color:var(--text-muted);")}>
          <span>Scope</span>
          <select
            className="dp-data-scope"
            value={activeScope}
            onChange={(event: ChangeEvent<HTMLSelectElement>) => {
              setSelId(null);
              setViewerId(null);
              setScope(event.target.value);
            }}
          >
            {scopeParents.map((parent, index) => {
              const id = rowIdentifier(parent, scopeIdField);
              const label = String(parent[config.scopeFrom?.labelField ?? scopeIdField] ?? id);
              return <option key={id || index} value={id}>{label}</option>;
            })}
          </select>
        </label>
      ) : null}
      {onNewClick || createSpec ? (
        <button type="button" className="dp-data-new" onClick={() => (onNewClick ? onNewClick() : setFormMode("create"))}>
          New record
        </button>
      ) : null}
    </>
  );
  const detailError = action.error ?? del.error;
  const body: JSX.Element = (
    <div className="dp-data-layout" data-detail={sel ? "true" : "false"}>
      <Panel
        title={config.title}
        eyebrow={config.blurb}
        status={<span style={css(`font-size:${isFetching && !isLoading ? "var(--text-body,14px)" : "var(--text-meta,12px)"};color:var(--text-muted);font-variant-numeric:tabular-nums;`)}>{isFetching && !isLoading ? "Updating\u2026" : `${total} results`}</span>}
        actions={listActions}
        padding="none"
        className="dp-data-panel dp-data-list"
      >
        <FilterBar
          filters={filters}
          filterVals={filterVals}
          setFilter={setFilter}
          toggleFilter={toggleFilter}
          setRangeFilter={setRangeFilter}
          clearFilters={clearFilters}
          optionsFor={optionsFor}
          toolbarExtra={toolbarExtra}
          pageActions={config.pageActions ?? []}
          onPageAction={(pageAction) => doAction(pageAction, null)}
          actionPending={action.isPending}
          pagination={pagination}
          paginationLabel={`${config.title} pagination`}
          page={page}
          pageCount={pageCount}
          pageSize={pageSize}
          setPageSize={changePageSize}
          total={total}
          visibleCount={rows.length}
          setPage={changePage}
        />
        <BulkBar
          selectedCount={selected.size}
          bulkActions={bulkActions}
          actionPending={action.isPending}
          onBulk={doBulk}
          onClear={() => setSelected(new Set())}
          results={bulkResults}
        />
        {isError && allRows.length > 0 ? (
          <div className="dp-stale-notice" role="alert">
            <span>
              Refresh failed. Showing the last successful update{dataUpdatedAt ? ` from ${new Date(dataUpdatedAt).toLocaleString()}` : ""}.
            </span>
            <button type="button" className="dp-detail-action" onClick={() => void data.refetch()}>Retry refresh</button>
          </div>
        ) : null}
        <div className="dp-data-query" aria-busy={!isLoading && isFetching}>{listInner}</div>
      </Panel>
      {sel ? (
        <DetailPanel
          row={sel}
          name={recordName(sel, columns, idField)}
          detail={config}
          detailBody={detailBody}
          rowActions={visibleRowActions(config.actions, sel)}
          onAction={doAction}
          actionPending={action.isPending}
          actionError={detailError instanceof Error ? detailError : detailError ? new Error("The action failed. Try again.") : null}
          canEdit={Boolean(editSpec)}
          onEdit={() => setFormMode("edit")}
          canDelete={Boolean(config.delete)}
          onDelete={doDelete}
          onOpenViewer={openViewer}
          onOpenPage={onOpenPage}
          onClose={() => setSelId(null)}
        />
      ) : null}
    </div>
  );

  const activeSpec: FormSpec | null =
    formMode === "create" ? createSpec ?? null : formMode === "edit" ? editSpec ?? null : null;

  const statusStrip = (
    <>
      <span style={{ display: "flex", alignItems: "center", padding: "0 var(--space-3, 12px)", background: "var(--status-ok)", color: "var(--text-on-accent)", fontWeight: 600, fontSize: "var(--text-body,14px)" }}>{config.title}</span>
      <span style={{ flex: 1 }} />
      <span style={{ display: "flex", alignItems: "center", padding: "0 var(--space-3, 12px)", fontSize: "var(--text-body,14px)" }}>{total} records</span>
    </>
  );

  return (
    <ConsoleWindow
      id={windowId}
      kind="page"
      title={windowTitle}
      isFullscreen={isFullscreen}
      isFocused={isFocused}
      onFocus={onFocus}
      onClose={onBack}
      onMinimize={onMinimize}
      onToggleFullscreen={onToggleFullscreen}
      footerExtras={statusStrip}
    >
      <main className="dp-data-page">{body}</main>
      {activeSpec ? (
        <Dialog title={activeSpec.title} onClose={() => setFormMode(null)} wide className="dp-form-dialog">
          <FieldForm
            spec={activeSpec}
            initial={formMode === "edit" ? sel : null}
            onDone={() => {
              if (formMode === "create" && config.selectCreatedRow) setPendingSelectFirst(dataUpdatedAt);
              setFormMode(null);
            }}
            onCancel={() => setFormMode(null)}
            invalidateKey={["datapage", endpoint]}
          />
        </Dialog>
      ) : null}
      <ActionModals
        actionForm={actionForm}
        actionVals={actionVals}
        setActionVals={setActionVals}
        actionErr={actionErr}
        visibleFields={(pageAction) => visibleFields(pageAction, isGodTier)}
        onSubmit={submitActionForm}
        onCancel={() => setActionForm(null)}
        actionPending={action.isPending}
        reveal={reveal}
        onRevealClose={() => setReveal(null)}
      />
      {confirmState ? (
        <Dialog
          title={confirmState.title}
          onClose={() => setConfirmState(null)}
          footer={
            <>
              <button type="button" className="dp-detail-close" onClick={() => setConfirmState(null)}>Cancel</button>
              <button
                type="button"
                className="dp-detail-action"
                style={confirmState.destructive ? css("border-color:var(--status-err);color:var(--status-err);") : undefined}
                onClick={() => {
                  const run = confirmState.run;
                  setConfirmState(null);
                  run();
                }}
              >
                {confirmState.confirmLabel}
              </button>
            </>
          }
        >
          <p style={css("margin:0;font-family:var(--font-sans);font-size:var(--text-body,14px);line-height:var(--line-height-body,1.5);color:var(--text-primary);overflow-wrap:anywhere;")}>
            {confirmState.message}
          </p>
        </Dialog>
      ) : null}
      {config.rowViewer && viewerRow ? (
        <RowViewerWindow viewer={config.rowViewer} row={viewerRow} windowId={windowId} onClose={closeViewer} />
      ) : null}
    </ConsoleWindow>
  );
}
