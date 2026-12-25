/** The declarative backend-backed list window. Thin composition over the
 * data/ split: useDataRows (fetch/filter/page), FilterBar, RowTable,
 * DetailPanel, the typed create/edit FieldForm modal, the action modals, and
 * the per-row floater viewer. Configs are declared in configs.ts as focused
 * parts (see data/types.ts). */

import { useEffect, useRef, useState } from "react";
import type { JSX, ReactNode } from "react";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";

import { useAuth } from "../../api/auth";
import { apiFetch, API_BASE } from "../../api/client";
import { withOptionalIcuHubGrant } from "../../api/icuhubGrant";
import { apiErrDetail, asRecord } from "../../api/parse";
import type { EntityBindingProps, WindowChromeProps, PageOpenerProps } from "../contract";
import { errorText } from "../toast";
import { ConsoleWindow } from "../window";
import { inertOutside } from "../useDialogFocus";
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

interface ConfirmationState {
  title: string;
  description: string;
  confirmLabel: string;
  destructive: boolean;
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
  useEffect(() => {
    if (formMode === null || !formDialogRef.current) return;
    return inertOutside(formDialogRef.current);
  }, [formMode]);
  const openForm = (mode: "create" | "edit"): void => setFormMode(mode);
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
  const [confirmation, setConfirmation] = useState<ConfirmationState | null>(null);
  const confirmationDialogRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!confirmation || !confirmationDialogRef.current) return;
    return inertOutside(confirmationDialogRef.current);
  }, [confirmation]);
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
    const path = fillTemplate(config.delete, activeScope, id ?? "");
    setConfirmation({
      title: `Delete ${label}?`,
      description: `Record ID: ${id ?? "Not recorded"}. The configured DELETE operation may permanently remove or archive this record and affect dependent data. On success, this detail closes and the list refreshes. This console provides no undo action.`,
      confirmLabel: "delete",
      destructive: true,
      run: () => {
        action.reset();
        del.mutate(path);
      },
    });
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
    if (a.confirm) {
      setConfirmation({
        title: a.label,
        description: a.confirm,
        confirmLabel: a.label,
        destructive: Boolean(a.destructive),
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

  const executeBulk = async (a: PageAction, eligible: string[], skippedIds: string[]): Promise<void> => {
    bulkRunning.current = true;
    setBulkPending(true);
    setBulkResults(null);
    const succeededIds: string[] = [];
    const failedIds: string[] = [];
    try {
      for (const id of eligible) {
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

  const doBulk = (a: PageAction): void => {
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
      setConfirmation({
        title: a.label,
        description: message,
        confirmLabel: a.label,
        destructive: Boolean(a.destructive),
        run: () => executeBulk(a, plan.eligible, skippedIds),
      });
      return;
    }
    void executeBulk(a, plan.eligible, skippedIds);
  };

  // Keep retained rows visible during page/filter requests. The status and
  // aria-busy indicator announce the update without replacing live data.
  const retainingRows = rows.length > 0 && isFetching && isPlaceholderData;
  const loadError = (
    <Alert className="data-query-error" variant="destructive">
      <AlertTitle>Could not load {config.title}.</AlertTitle>
      <AlertDescription>{apiErrDetail(error)}</AlertDescription>
      <AlertAction>
        <Button type="button" variant="ghost" size="sm" onClick={invalidateList}>Retry</Button>
      </AlertAction>
    </Alert>
  );
  const listInner: JSX.Element = isLoading && rows.length === 0 ? (
    <div className="data-state" role="status" aria-live="polite">
      <span>Loading {config.title.replace(/\s*·\s*/g, " ")}…</span>
      <div aria-hidden="true" className="mt-3">
        <Table>
          <TableBody>
            {Array.from({ length: 8 }, (_, rowIndex) => (
              <TableRow key={rowIndex}>
                {Array.from({ length: Math.max(1, columns.length) }, (_, columnIndex) => (
                  <TableCell key={columnIndex}><Skeleton className="h-4 w-full" /></TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  ) : isError && rows.length === 0 ? (
    loadError
  ) : rows.length === 0 ? (
    <Empty className="data-state border-0" role="status" aria-live="polite">
      <EmptyHeader>
        <EmptyTitle>{config.empty ?? "No records."}</EmptyTitle>
        {config.blurb ? <EmptyDescription>{config.blurb}</EmptyDescription> : null}
      </EmptyHeader>
      {onNewClick || createSpec ? (
        <EmptyContent>
          <Button
            type="button"
            aria-label={`Create ${config.title}`}
            onClick={() => (onNewClick ? onNewClick() : openForm("create"))}
          >
            <Plus aria-hidden="true" />
            New record
          </Button>
        </EmptyContent>
      ) : null}
      {configKey === "malware:investigations" && onOpenPage ? (
        <EmptyContent>
          <Button type="button" variant="outline" onClick={() => onOpenPage("malware", "targets", "malware · targets")}>Open targets to create an investigation</Button>
        </EmptyContent>
      ) : null}
      {configKey === "malware:targets" && onOpenPage ? (
        <EmptyContent><Button type="button" variant="outline" onClick={() => onOpenPage("malware", "workspaces", "malware · workspaces")}>Manage workspace prerequisites</Button></EmptyContent>
      ) : null}
    </Empty>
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
  const scopeOptions = scopeParents.map((parent, index) => {
    const id = String(parent[scopeIdField] ?? "");
    return {
      key: id + index,
      value: id,
      label: String(parent[config.scopeFrom?.labelField ?? scopeIdField] ?? id),
    };
  });
  const mutationError = action.error ?? del.error;
  const mutationErrorLabel = action.error ? "Action failed" : "Delete failed";
  const body: JSX.Element = (
    <div className={`data-page-body${sel ? " has-detail" : ""}`}>
      <section className="data-list-panel" tabIndex={-1} aria-label={`${config.title} records`}>
        <div className="data-panel-title">
          <span className="status-icon tone-live" aria-hidden="true" />
          <h1 id={`${windowId}-title`} className="data-panel-heading">{config.title}</h1>
          {config.scopeFrom && scopeParents.length ? (
            <div className="data-filter-label flex items-center gap-2">
              <Label htmlFor={`${windowId}-scope`}>Scope</Label>
              <Select items={scopeOptions} value={activeScope} onValueChange={(value: string | null) => setScope(value ?? "")}>
                <SelectTrigger id={`${windowId}-scope`} aria-label="Scope" className="data-filter-control min-w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {scopeOptions.map((option) => (
                    <SelectItem key={option.key} value={option.value}>{option.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {onNewClick || createSpec ? (
            <Button
              type="button"
              aria-label="+ new"
              onClick={() => (onNewClick ? onNewClick() : openForm("create"))}
              title="create a new record"
            >
              <Plus aria-hidden="true" />
              new
            </Button>
          ) : null}
          {config.showRecordCount !== false ? (
            <span className="data-panel-count">{total} {total === 1 ? "record" : "records"}</span>
          ) : null}
          {retainingRows ? (
            <span className="data-updating-indicator inline-flex items-center gap-2 text-sm text-muted-foreground" role="status">
              <Spinner aria-hidden="true" />
              Updating…
            </span>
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
          onBulk={doBulk}
          onClear={() => {
            setSelected(new Set());
            setBulkResults(null);
          }}
          results={bulkResults ?? bulkPreview}
        />
        <div className="data-table-scroll" aria-busy={retainingRows}>{listInner}</div>
        {pagination && total > 0 ? (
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

  const closeFormIfNotPending = (): void => {
    // Required-field validation also disables submit. Only an actual pending
    // mutation keeps the dialog mounted on dismissal.
    const form = formDialogRef.current?.querySelector<HTMLFormElement>("form");
    if (form?.dataset.pending !== "true") closeForm();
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
      <article ref={pageRef} aria-labelledby={`${windowId}-title`} className="data-page">
        {mutationError ? (
          <Alert className="data-mutation-error" variant="destructive" aria-atomic="true">
            <AlertTitle>{mutationErrorLabel}</AlertTitle>
            <AlertDescription>{errorText(mutationError)}</AlertDescription>
          </Alert>
        ) : null}
        {body}
      </article>
      <Dialog
        open={activeSpec !== null}
        onOpenChange={(open) => {
          if (!open) closeFormIfNotPending();
        }}
      >
        <DialogContent
          ref={formDialogRef}
          showCloseButton={false}
          aria-modal="true"
          aria-label={activeSpec?.title}
          initialFocus={() => {
            const controls = Array.from(formDialogRef.current?.querySelectorAll<HTMLElement>(
              "input:not([type='hidden']), textarea, select, [role='combobox'], [role='checkbox']",
            ) ?? []);
            return controls.find((element) => element.tabIndex >= 0 && element.closest("[hidden], [aria-hidden='true']") === null) ?? null;
          }}
          className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"
        >
          {activeSpec ? (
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
              onOpenPage={onOpenPage ? (moduleKey, section, label, entityId) => {
                closeForm();
                onOpenPage(moduleKey, section, label, entityId);
              } : undefined}
            />
          ) : null}
        </DialogContent>
      </Dialog>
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
      <AlertDialog
        open={confirmation !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmation(null);
        }}
      >
        <AlertDialogContent ref={confirmationDialogRef} aria-modal="true">
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmation?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirmation?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>cancel</AlertDialogCancel>
            <AlertDialogAction
              variant={confirmation?.destructive ? "destructive" : "default"}
              onClick={() => {
                const pending = confirmation;
                setConfirmation(null);
                pending?.run();
              }}
            >
              {confirmation?.confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {config.rowViewer && viewerRow ? (
        <RowViewerWindow viewer={config.rowViewer} row={viewerRow} windowId={windowId} onClose={closeViewer} />
      ) : null}
    </ConsoleWindow>
  );
}
