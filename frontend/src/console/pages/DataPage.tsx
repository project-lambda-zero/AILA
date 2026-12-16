/** The declarative backend-backed list window. Thin composition over the
 * data/ split: useDataRows (fetch/filter/page), FilterBar, RowTable,
 * DetailPanel, the typed create/edit FieldForm modal, the action modals, and
 * the per-row floater viewer. Configs are declared in configs.ts as focused
 * parts (see data/types.ts). */

import { useEffect, useRef, useState } from "react";
import type { ChangeEvent, JSX, ReactNode } from "react";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, DataTableSkeleton, InlineLoading, InlineNotification, Tile } from "@carbon/react";

import { useAuth } from "../../api/auth";
import { apiFetch, API_BASE } from "../../api/client";
import { withOptionalIcuHubGrant } from "../../api/icuhubGrant";
import { apiErrDetail, asRecord } from "../../api/parse";
import type { EntityBindingProps, WindowChromeProps, PageOpenerProps } from "../contract";
import { errorText } from "../toast";
import { useDialogFocus } from "../useDialogFocus";
import { ConsoleWindow } from "../window";
import { ActionModals } from "./data/ActionModals";
import type { ActionFormState, RevealState } from "./data/ActionModals";
import { BulkBar } from "./data/BulkBar";
import { DataPagination } from "./data/DataPagination";
import { DetailPanel } from "./data/DetailPanel";
import { FilterBar } from "./data/FilterBar";
import { RowTable } from "./data/RowTable";
import { RowViewerWindow } from "./data/RowViewerWindow";
import { fillTemplate, visibleFields, visibleRowActions } from "./data/rows";
import type { ActionBody, DataRow, PageAction, PageConfig } from "./data/types";
import { PAGE_SIZE, useDataRows } from "./data/useDataRows";
import FieldForm from "./FieldForm";
import type { FormSpec } from "./FieldForm";
import { CREATE_FORMS, EDIT_FORMS } from "./formSpecs";

export type { ActionField, PageAction, PageColumn, PageConfig, PageFilter } from "./data/types";

export interface DataPageProps extends WindowChromeProps, PageOpenerProps, EntityBindingProps {
  config: PageConfig;
  /** Registry key (`${moduleId}:${pageId}`) used to look up the matching
   * typed create/edit form. Every registry entry passes this explicitly;
   * without it, DataPage has no way to reach the correct form. */
  configKey: string;
  /** When set, the "+ new" button opens this instead of the typed form
   * modal (targets create is a multipart upload wizard, not a field form). */
  onNewClick?: () => void;
  /** When set, a row click opens a dedicated window (e.g. a forensics
   * project detail) instead of toggling the in-window detail panel. */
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

function stableRowId(row: DataRow, idField: string): string | null {
  const value = row[idField];
  if (value === null || value === undefined || value === "") return null;
  return String(value);
}

function existingRecordName(row: DataRow): string | null {
  for (const field of ["display_name", "name", "title"]) {
    const value = row[field];
    if (typeof value === "string" && value.trim() !== "") return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return null;
}

const FORM_FOCUSABLE = [
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "a[href]",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function formFocusableElements(dialog: HTMLElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(FORM_FOCUSABLE)).filter(
    (element) => element.tabIndex >= 0 && element.closest("[hidden], [aria-hidden='true']") === null,
  );
}

export default function DataPage(props: DataPageProps): JSX.Element {
  const { config, configKey, onNewClick, onRowActivate, detailBody, toolbarExtra, onBack, onMinimize, isFullscreen, onToggleFullscreen, onOpenPage, windowId, title: windowTitle, isFocused, onFocus } = props;
  // SAFETY: every CREATE_FORMS/EDIT_FORMS literal is FormSpec-shaped; the cast
  // narrows the literal map to the shared contract for a dynamic registry key.
  const createSpec: FormSpec | undefined = (CREATE_FORMS as Record<string, FormSpec>)[configKey];
  const editSpec: FormSpec | undefined = (EDIT_FORMS as Record<string, FormSpec>)[configKey];
  const idField = config.idField ?? "id";
  const isGodTier = useAuth((s) => s.user?.role === "admin" && !s.user?.team_id);
  const data = useDataRows(config);
  const {
    endpoint, activeScope, scopeParents, setScope, isLoading, isFetching, isPlaceholderData,
    isError, error, rows, total, columns, numericFields, page, pageCount, setPage,
    filterVals, setFilter, toggleFilter, setRangeFilter, optionsFor,
  } = data;
  const filters = config.filters ?? [];
  const pagination = Boolean(config.pagination);
  const bulkActions = config.bulkActions ?? [];

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const setSel = (row: DataRow | null): void => {
    setSelectedId(row ? stableRowId(row, idField) : null);
  };
  // Which form is open (if any); the edit form targets the selected row.
  const [formMode, setFormMode] = useState<"create" | "edit" | null>(null);
  const formDialogRef = useRef<HTMLDivElement | null>(null);
  const formInitialFocusRef = useRef<HTMLElement | null>(null);
  const formInvokerRef = useRef<HTMLElement | null>(null);
  const openForm = (mode: "create" | "edit", invoker?: HTMLElement): void => {
    const active = document.activeElement;
    formInvokerRef.current = invoker ?? (active instanceof HTMLElement ? active : null);
    setFormMode(mode);
  };
  const closeForm = (): void => setFormMode(null);
  // config.selectCreatedRow: flag set on create-success; the effect below
  // consumes it once the next fetched dataset lands and auto-selects the
  // newest row (rows come back created_at DESC, so index 0 of the fetched
  // set is the just-created record).
  const [pendingSelectFirst, setPendingSelectFirst] = useState(false);
  // Consume the create-success flag once the next fetched set lands. Clearing
  // the flag before setSel avoids re-firing on the 15s poll.
  useEffect(() => {
    if (!pendingSelectFirst) return;
    if (data.allRows.length === 0) return;
    setPendingSelectFirst(false);
    setSelectedId(stableRowId(data.allRows[0], idField));
  }, [pendingSelectFirst, data.allRows, idField]);

  // Deep link: a window opened with an entity id selects that row. The row is
  // fetched by id (config.rowEndpoint) because it may sit outside the loaded
  // list page. The query never refetches, so the operator's later row choice
  // is not overridden.
  const { rowEndpoint } = config;
  const deepLinkId = props.investigationId ?? "";
  const deepLinkQ = useQuery({
    queryKey: ["datapage-row", rowEndpoint ?? "", deepLinkId],
    queryFn: () => apiFetch<unknown>(fillTemplate(rowEndpoint ?? "", "", deepLinkId)),
    enabled: Boolean(rowEndpoint) && deepLinkId !== "",
    staleTime: Infinity,
    retry: false,
  });
  const deepLinkRow = asRecord(deepLinkQ.data);
  useEffect(() => {
    if (deepLinkRow && deepLinkId !== "") setSelectedId(deepLinkId);
  }, [deepLinkRow, deepLinkId]);

  const selectedListRow = selectedId
    ? rows.find((row) => stableRowId(row, idField) === selectedId) ?? null
    : null;
  const selectedDeepLinkRow = selectedId && selectedId === deepLinkId ? deepLinkRow : null;
  // Always render the newest object for this stable ID. The fetched deep-link
  // row remains available when its record is outside the current list page.
  const sel = selectedListRow ?? selectedDeepLinkRow;

  // A normal list selection is meaningful only in the loaded, filtered page.
  // Keep it through loading/error retention, then reconcile once fresh rows
  // arrive. Explicit deep links are the exception: their row has its own query.
  useEffect(() => {
    if (!selectedId || isLoading || isError || deepLinkQ.isLoading || selectedListRow || selectedDeepLinkRow) return;
    setSelectedId(null);
    setFormMode((mode) => (mode === "edit" ? null : mode));
  }, [selectedId, isLoading, isError, deepLinkQ.isLoading, selectedListRow, selectedDeepLinkRow]);

  const pageRef = useRef<HTMLElement | null>(null);
  const restoreFocusId = useRef<string | null>(null);
  const closeDetail = (): void => {
    restoreFocusId.current = selectedId;
    setSelectedId(null);
  };
  useEffect(() => {
    if (selectedId !== null || !restoreFocusId.current) return;
    const id = restoreFocusId.current;
    restoreFocusId.current = null;
    const timer = window.setTimeout(() => {
      const candidates = pageRef.current?.querySelectorAll<HTMLElement>("[data-row-id]") ?? [];
      const originatingRow = Array.from(candidates).find((element) => element.dataset.rowId === id);
      const fallback = pageRef.current?.querySelector<HTMLElement>(".data-list-panel");
      (originatingRow ?? fallback)?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [selectedId]);

  // Optional page-local floater viewer (config.rowViewer). Holds the row
  // whose content is being shown; the window state lives in RowViewerWindow.
  const [viewerRow, setViewerRow] = useState<DataRow | null>(null);
  const openViewer = (row: DataRow): void => setViewerRow(row);
  const closeViewer = (): void => setViewerRow(null);

  const qc = useQueryClient();
  const invalidateList = (): void => {
    void qc.invalidateQueries({ queryKey: ["datapage", endpoint] });
  };

  // ---- delete only (create/update belong in real typed wizards) --------
  const del = useMutation({
    mutationFn: (path: string) => apiFetch<unknown>(path, { method: "DELETE" }),
    onSuccess: () => {
      invalidateList();
      setSelectedId(null);
    },
  });
  const doDelete = (row: DataRow): void => {
    if (!config.delete || del.isPending) return;
    const id = stableRowId(row, idField);
    const name = existingRecordName(row);
    const label = name ? (id ? `${name} (${id})` : name) : (id ?? "this record");
    if (!window.confirm(
      `Delete ${label}? Record ID: ${id ?? "Not recorded"}. The configured DELETE operation may permanently remove or archive this record and affect dependent data. On success, this detail closes and the list refreshes. This console provides no undo action.`,
    )) return;
    action.reset();
    del.mutate(fillTemplate(config.delete, activeScope, id ?? ""));
  };

  // ---- row + page + bulk actions (PageAction) ---------------------------

  const action = useMutation({
    mutationFn: async ({ path, method, body, includeIcuHubGrant }: { path: string; method: string; body?: ActionBody; includeIcuHubGrant?: boolean }) => {
      let requestBody = body;
      if (includeIcuHubGrant) {
        const granted = await withOptionalIcuHubGrant(body ?? {});
        requestBody = Object.keys(granted).length > 0 ? granted : undefined;
      }
      return apiFetch<unknown>(path, {
        method,
        headers: requestBody ? { "Content-Type": "application/json" } : undefined,
        body: requestBody ? JSON.stringify(requestBody) : undefined,
      });
    },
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

  useEffect(() => {
    setActionForm((current) => {
      if (!current?.row) return current;
      if (!sel || stableRowId(current.row, idField) !== selectedId) return null;
      if (visibleRowActions([current.action], sel).length === 0) return null;
      return current.row === sel ? current : { ...current, row: sel };
    });
  }, [selectedId, sel, idField]);

  // Fire one action call: path + static body substituted, collected `extra`
  // merged over the body, response captured when the action declares a reveal.
  const fireAction = (a: PageAction, row: DataRow | null, extra?: ActionBody): void => {
    del.reset();
    const sub = (s: string): string => fillTemplate(s, activeScope, String(row?.[idField] ?? ""));
    const base: ActionBody = a.body
      ? Object.fromEntries(Object.entries(a.body).map(([k, v]): [string, ActionBody[string]] => [k, typeof v === "string" ? sub(v) : v]))
      : {};
    const merged: ActionBody = { ...base, ...extra };
    const body = Object.keys(merged).length > 0 ? merged : undefined;
    action.mutate(
      { path: sub(a.endpoint), method: a.method, body, includeIcuHubGrant: a.includeIcuHubGrant },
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
    if (a.confirm && !window.confirm(a.confirm)) return;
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
  // Selection is ID-based so refreshes and page changes never bind an action
  // to an obsolete row object. Only loaded rows passing the action's own
  // visibleRowActions gate are eligible for submission.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkResults, setBulkResults] = useState<string | null>(null);
  const [bulkPending, setBulkPending] = useState(false);
  const bulkRunning = useRef(false);
  const toggleRow = (row: DataRow): void => {
    const id = stableRowId(row, idField);
    if (!id) return;
    setBulkResults(null);
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleAll = (): void => {
    setBulkResults(null);
    setSelected((cur) => {
      const pageIds = rows
        .map((row) => stableRowId(row, idField))
        .filter((id): id is string => id !== null);
      const allPageRowsSelected = pageIds.length > 0 && pageIds.every((id) => cur.has(id));
      const next = new Set(cur);
      // This control is explicitly page-scoped. Merge or remove only these
      // stable IDs; selections made on other pages remain intact.
      for (const id of pageIds) {
        if (allPageRowsSelected) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  };
  const bulkPlan = (a: PageAction): {
    eligible: string[];
    ineligible: string[];
    skipped: string[];
  } => {
    const eligible: string[] = [];
    const ineligible: string[] = [];
    const skipped: string[] = [];
    for (const id of selected) {
      const row = rows.find((candidate) => stableRowId(candidate, idField) === id);
      if (!row) {
        skipped.push(id);
      } else if (visibleRowActions([a], row).length === 1) {
        eligible.push(id);
      } else {
        ineligible.push(id);
      }
    }
    return { eligible, ineligible, skipped };
  };
  const bulkPreviews: string[] = [];
  if (selected.size > 0) {
    for (const a of bulkActions) {
      const plan = bulkPlan(a);
      bulkPreviews.push(
        `${a.label}: ${plan.eligible.length} eligible, ${plan.ineligible.length} ineligible, ${plan.skipped.length} skipped`,
      );
    }
  }
  const bulkPreview = bulkPreviews.length > 0 ? bulkPreviews.join(" · ") : null;

  const doBulk = async (a: PageAction): Promise<void> => {
    if (selected.size === 0 || bulkRunning.current) return;
    del.reset();
    action.reset();
    const plan = bulkPlan(a);
    const skippedIds = [...plan.ineligible, ...plan.skipped];
    if (plan.eligible.length === 0) {
      setBulkResults(`0 succeeded, 0 failed, ${skippedIds.length} skipped`);
      return;
    }
    if (a.confirm) {
      const message = `${a.confirm} (${plan.eligible.length} eligible, ${plan.ineligible.length} ineligible, ${plan.skipped.length} skipped)`;
      if (!window.confirm(message)) return;
    }

    bulkRunning.current = true;
    setBulkPending(true);
    setBulkResults(null);
    const succeededIds: string[] = [];
    const failedIds: string[] = [];
    try {
      for (const id of plan.eligible) {
        try {
          await action.mutateAsync({ path: a.endpoint.replace("{id}", encodeURIComponent(id)), method: a.method, body: a.body, includeIcuHubGrant: a.includeIcuHubGrant });
          succeededIds.push(id);
        } catch {
          failedIds.push(id);
        }
      }
    } finally {
      bulkRunning.current = false;
      setBulkPending(false);
      action.reset();
    }

    // Successful IDs leave the selection. Failed, ineligible, and currently
    // unavailable IDs remain selected so the operator can correct and retry.
    setSelected((cur) => {
      const next = new Set(cur);
      for (const id of succeededIds) next.delete(id);
      for (const id of [...failedIds, ...skippedIds]) next.add(id);
      return next;
    });
    setBulkResults(`${succeededIds.length} succeeded, ${failedIds.length} failed, ${skippedIds.length} skipped`);
  };

  // Keep retained rows visible during page/filter requests. Carbon's inline
  // indicator and aria-busy announce the update without replacing live data.
  const retainingRows = rows.length > 0 && isFetching && isPlaceholderData;
  const loadError = (
    <div className="data-query-error">
      <InlineNotification
        kind="error"
        lowContrast
        hideCloseButton
        role="alert"
        title={`Could not load ${config.title}.`}
        subtitle={apiErrDetail(error)}
      />
      <Button type="button" kind="ghost" size="sm" onClick={invalidateList}>
        Retry
      </Button>
    </div>
  );
  const listInner: JSX.Element = isLoading && rows.length === 0 ? (
    <div className="data-state" role="status" aria-live="polite">
      <span>Loading {config.title.replace(/\s*\u00b7\s*/g, " ")}…</span>
      <div aria-hidden="true">
        <DataTableSkeleton
          rowCount={8}
          columnCount={Math.max(1, columns.length)}
          showHeader={false}
          showToolbar={false}
          size="md"
        />
      </div>
    </div>
  ) : isError && rows.length === 0 ? (
    loadError
  ) : rows.length === 0 ? (
    <Tile className="data-state" role="status" aria-live="polite">
      {config.empty ?? "No records."}
    </Tile>
  ) : (
    <>
      {isError ? loadError : null}
      <RowTable
        rows={rows}
        columns={columns}
        numericFields={numericFields}
        idField={idField}
        caption={`${config.title} records`}
        description={config.blurb}
        sel={sel}
        setSel={setSel}
        selected={selected}
        toggleRow={toggleRow}
        toggleAll={toggleAll}
        bulkEnabled={bulkActions.length > 0}
        groupBy={config.groupBy}
        onRowActivate={onRowActivate}
      />
    </>
  );

  const scopeIdField = config.scopeFrom?.idField ?? "id";
  const mutationError = action.error ?? del.error;
  const mutationErrorLabel = action.error ? "Action failed" : "Delete failed";
  const body: JSX.Element = (
    <div className={`data-page-body${sel ? " has-detail" : ""}`}>
      <section className="data-list-panel" tabIndex={-1} aria-label={`${config.title} records`}>
        <div className="data-panel-title">
          <span className="status-icon tone-live" aria-hidden="true" />
          <h2 className="data-panel-heading">{config.title}</h2>
          {config.scopeFrom && scopeParents.length ? (
            <label className="data-filter-label">
              Scope
              <select
                className="data-filter-control"
                value={activeScope}
                onChange={(e: ChangeEvent<HTMLSelectElement>) => setScope(e.target.value)}
              >
                {scopeParents.map((p, i) => {
                  const id = String(p[scopeIdField] ?? "");
                  const label = String(p[config.scopeFrom?.labelField ?? scopeIdField] ?? id);
                  return (
                    <option key={id + i} value={id}>
                      {label}
                    </option>
                  );
                })}
              </select>
            </label>
          ) : null}
          {onNewClick || createSpec ? (
            <button
              type="button"
              className="button-primary"
              onClick={(event) => (onNewClick ? onNewClick() : openForm("create", event.currentTarget))}
              title="create a new record"
            >
              + new
            </button>
          ) : null}
          {config.showRecordCount !== false ? (
            <span className="data-panel-count">{total} {total === 1 ? "record" : "records"}</span>
          ) : null}
          {retainingRows ? (
            <InlineLoading className="data-updating-indicator" status="active" description="Updating…" />
          ) : null}
        </div>
        <FilterBar
          filters={filters}
          filterVals={filterVals}
          setFilter={setFilter}
          toggleFilter={toggleFilter}
          setRangeFilter={setRangeFilter}
          optionsFor={optionsFor}
          toolbarExtra={toolbarExtra}
          pageActions={config.pageActions ?? []}
          onPageAction={(a) => doAction(a, null)}
          actionPending={action.isPending || bulkPending}
        />
        <BulkBar
          selectedCount={selected.size}
          bulkActions={bulkActions}
          actionPending={action.isPending || bulkPending}
          onBulk={(a) => void doBulk(a)}
          onClear={() => {
            setSelected(new Set());
            setBulkResults(null);
          }}
          results={bulkResults ?? bulkPreview}
        />
        <div className="data-table-scroll" aria-busy={retainingRows}>{listInner}</div>
        {pagination ? (
          <DataPagination
            label={`${config.title} pagination`}
            page={page}
            pageCount={pageCount}
            pageSize={PAGE_SIZE}
            total={total}
            setPage={setPage}
          />
        ) : null}
      </section>
      {sel ? (
        <DetailPanel
          row={sel}
          detail={config}
          detailBody={detailBody}
          rowActions={visibleRowActions(config.actions, sel)}
          onAction={doAction}
          actionPending={action.isPending || del.isPending || bulkPending}
          canEdit={Boolean(editSpec)}
          onEdit={() => openForm("edit")}
          canDelete={Boolean(config.delete)}
          onDelete={doDelete}
          onOpenViewer={openViewer}
          onOpenPage={onOpenPage}
          onClose={closeDetail}
        />
      ) : null}
    </div>
  );

  const activeSpec: FormSpec | null =
    formMode === "create" ? createSpec ?? null : formMode === "edit" ? editSpec ?? null : null;

  useEffect(() => {
    if (activeSpec) return;
    const invoker = formInvokerRef.current;
    if (!invoker) return;
    formInvokerRef.current = null;
    const timer = window.setTimeout(() => {
      const fallback = pageRef.current?.querySelector<HTMLElement>(".data-list-panel");
      (invoker.isConnected ? invoker : fallback)?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [activeSpec]);

  const closeFormIfNotPending = (): void => {
    // FieldForm disables its submit while a mutation is in flight. Keep both
    // dismissal paths from discarding that pending typed write.
    const submit = formDialogRef.current?.querySelector<HTMLButtonElement>("button[type='submit']");
    if (!submit?.disabled) closeForm();
  };
  const managedFormDialogRef = useDialogFocus<HTMLDivElement>({
    active: activeSpec !== null,
    onEscape: closeFormIfNotPending,
    initialFocusRef: formInitialFocusRef,
  });
  const setFormDialogRef = (dialog: HTMLDivElement | null): void => {
    formDialogRef.current = dialog;
    managedFormDialogRef.current = dialog;
    if (!dialog) {
      formInitialFocusRef.current = null;
      return;
    }
    const focusable = formFocusableElements(dialog);
    formInitialFocusRef.current =
      focusable.find((element) => element.matches("input, textarea, select")) ?? focusable[0] ?? dialog;
  };

  const statusStrip = (
    <>
      <span className="data-panel-heading">{config.title}</span>
      {config.showRecordCount !== false ? (
        <span className="data-panel-count">{total} {total === 1 ? "record" : "records"}</span>
      ) : null}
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
      <main ref={pageRef} className="data-page">
        {mutationError ? (
          <div
            className="data-mutation-error tone-err"
            role="alert"
            aria-atomic="true"
          >
            <strong>{mutationErrorLabel}: </strong>
            {errorText(mutationError)}
          </div>
        ) : null}
        {body}
      </main>
      {activeSpec ? (
        <div
          ref={setFormDialogRef}
          className="data-form-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={activeSpec.title}
          tabIndex={-1}
          onClick={(event) => {
            if (event.target === event.currentTarget) closeFormIfNotPending();
          }}
        >
          <div className="data-form-dialog-card" onClick={(e) => e.stopPropagation()}>
            <FieldForm
              spec={activeSpec}
              initial={formMode === "edit" ? sel : null}
              onDone={() => {
                if (formMode === "create" && config.selectCreatedRow) {
                  setPendingSelectFirst(true);
                }
                closeForm();
              }}
              onCancel={closeForm}
              invalidateKey={["datapage", endpoint]}
            />
          </div>
        </div>
      ) : null}
      <ActionModals
        actionForm={actionForm}
        actionVals={actionVals}
        setActionVals={setActionVals}
        actionErr={actionErr}
        visibleFields={(a) => visibleFields(a, isGodTier)}
        onSubmit={submitActionForm}
        onCancel={() => setActionForm(null)}
        actionPending={action.isPending}
        reveal={reveal}
        onRevealClose={() => setReveal(null)}
      />
      {config.rowViewer && viewerRow ? (
        <RowViewerWindow viewer={config.rowViewer} row={viewerRow} windowId={windowId} onClose={closeViewer} />
      ) : null}
    </ConsoleWindow>
  );
}
