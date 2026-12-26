/**
 * Forensics adapters over the canonical console primitives. Panels, tabs,
 * dialogs, query states, badges, structured values, and code output are owned
 * by shared UI; this module retains only the family's button, KV/disclosure,
 * verdict, and RowTable column-shape adapters.
 *
 * Structured payloads always render through StructuredValue, never raw JSON.
 */
import type { JSX, ReactNode } from "react";
import { isValidElement, useEffect, useId, useMemo, useRef, useState } from "react";

import { css } from "../../css";
import "../../ui/ui.css";
import "./forensics.css";
import { QueryState } from "../../ui/QueryState";
import { StatusBadge as SharedStatusBadge } from "../badges";
import { RowTable } from "../data/RowTable";
import type { DataRow, PageColumn, SortState } from "../data/types";
import StructuredValue from "../StructuredValue";

/* Semantic colors stay on the global theme rather than a local palette. */
export const H = {
  acc: "var(--accent)",
  mint: "var(--status-ok)",
  amber: "var(--status-warn)",
  lav: "var(--status-info)",
  sig: "var(--status-info)",
  cream: "var(--text-primary)",
  warn: "var(--status-warn)",
  danger: "var(--status-err)",
} as const;

/* --- buttons ----------------------------------------------------------- */

export function CtlBtn({
  label,
  title,
  onClick,
  tone,
  disabled,
  type = "button",
  form,
  ariaLabel,
}: {
  label: string;
  title?: string;
  onClick?: () => void;
  tone?: "accent" | "danger" | "warn" | "muted";
  disabled?: boolean;
  type?: "button" | "submit";
  form?: string;
  ariaLabel?: string;
}): JSX.Element {
  const c =
    tone === "danger"
      ? H.danger
      : tone === "warn"
        ? H.warn
        : tone === "accent"
          ? "var(--accent)"
          : "var(--text-muted)";
  return (
    <button
      className="forensics-control"
      type={type}
      form={form}
      title={title}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={disabled ? undefined : onClick}
      style={css(
        `flex:0 0 auto;min-height:32px;max-width:100%;font-family:var(--font-sans,system-ui);font-size:var(--text-body,0.875rem);line-height:1.3;padding:4px 12px;border:1px solid color-mix(in srgb,${c} 45%,transparent);border-radius:var(--radius-md,3px);background:transparent;color:${c};cursor:${disabled ? "default" : "pointer"};white-space:normal;${disabled ? "opacity:0.55;" : ""}`,
      )}
    >
      {label}
    </button>
  );
}

/* --- verdicts ---------------------------------------------------------- */

export function VerdictBadge({ verdict }: { verdict: string | null | undefined }): JSX.Element {
  const value = (verdict ?? "").toLowerCase();
  return (
    <SharedStatusBadge
      value={verdict ?? "Unrated"}
      tone={value === "true" ? "ok" : value === "false" ? "err" : "muted"}
    />
  );
}

/* --- KV + structured-value adapters ------------------------------------ */

const kvStyle = css(
  "display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr));gap:12px 20px;padding:12px;min-width:0;font-size:var(--text-body,0.875rem);line-height:1.5;",
);
const kLabel = css("display:block;color:var(--text-muted);font-weight:600;overflow-wrap:anywhere;");
const kVal = css(
  "margin:4px 0 0;color:var(--text-primary);overflow-wrap:anywhere;white-space:pre-wrap;min-width:0;",
);

/** Semantic key/value pairs backed by the canonical structured renderer. */
export function KV({ entries }: { entries: [string, unknown][] }): JSX.Element {
  return (
    <dl style={kvStyle}>
      {entries.map(([key, value]) => (
        <div key={key} style={css("min-width:0;")}>
          <dt style={kLabel}>{key}</dt>
          <dd style={kVal}>{renderValue(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

export function renderValue(value: unknown): ReactNode {
  if (isValidElement(value)) return value;
  if (value === null || value === undefined || value === "") {
    return <span style={css("color:var(--text-muted);")}>{"Unavailable"}</span>;
  }
  if (typeof value === "string") return value;
  return <StructuredValue value={value} />;
}

function primText(value: unknown): string {
  if (value === null || value === undefined || value === "") return "Unavailable";
  if (Array.isArray(value)) return value.length === 0 ? "Unavailable" : `${value.length} items`;
  if (typeof value === "object") {
    const count = Object.keys(value as Record<string, unknown>).length;
    return count === 0 ? "Unavailable" : `${count} fields`;
  }
  return String(value);
}

/** Accessible progressive disclosure around StructuredValue. */
export function DictPanel({ data, initialOpen }: { data: Record<string, unknown>; initialOpen?: boolean }): JSX.Element {
  const [open, setOpen] = useState<boolean>(initialOpen ?? false);
  const contentId = useId();
  const keys = Object.keys(data);
  if (keys.length === 0) return <span style={css("color:var(--text-muted);")}>No fields</span>;
  return (
    <div style={css("max-width:100%;border:1px solid var(--border-soft);border-radius:var(--radius-md,3px);background:var(--surface-sunk);")}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={contentId}
        onClick={() => setOpen((current) => !current)}
        style={css(
          "width:100%;min-height:32px;text-align:left;display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:6px 10px;background:var(--surface-chrome);border:0;color:var(--text-primary);cursor:pointer;font-size:var(--text-body,0.875rem);",
        )}
      >
        <span aria-hidden="true">{open ? "\u25be" : "\u25b8"}</span>
        <span>{keys.length} field{keys.length === 1 ? "" : "s"}</span>
        <span style={css("color:var(--text-muted);overflow-wrap:anywhere;")}>
          {keys.slice(0, 5).join(", ")}{keys.length > 5 ? "\u2026" : ""}
        </span>
      </button>
      {open ? (
        <div id={contentId} style={css("padding:10px 12px;border-top:1px solid var(--border-soft);min-width:0;overflow-wrap:anywhere;")}>
          <StructuredValue value={data} />
        </div>
      ) : null}
    </div>
  );
}

/* --- Canonical RowTable adapter --------------------------------------- */

export interface TableColumn<R> {
  field: Extract<keyof R, string>;
  label: string;
  width?: number;
  numeric?: boolean;
  render?: (row: R) => ReactNode;
}

const ROW_ID = "__forensics_row_id";

/** Thin adapter from the forensics column shape to the canonical RowTable.
 * Explicit action cells keep inspection available without a row click; row
 * activation, row headers, wrapping, and keyboard behavior remain owned by
 * RowTable. */
export function DataTable<R extends object>({
  rows,
  columns,
  onSelect,
  selected,
  rowActions,
  idOf,
  empty,
  caption = "Forensics records",
}: {
  rows: R[];
  columns: TableColumn<R>[];
  onSelect?: (row: R) => void;
  selected?: R | null;
  rowActions?: (row: R) => ReactNode;
  idOf?: (row: R) => string;
  empty?: string;
  caption?: string;
}): JSX.Element {
  const preferenceKey = `forensics-${useId()}`;
  const [sort, setSort] = useState<SortState>(() => ({
    field: columns[0]?.field ?? ROW_ID,
    direction: columns[0]?.numeric ? "descending" : "ascending",
  }));
  const [internalSelection, setInternalSelection] = useState<DataRow | null>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const inspectionRef = useRef<HTMLElement>(null);
  const hadInternalSelection = useRef(false);

  useEffect(() => {
    if (internalSelection && !hadInternalSelection.current) inspectionRef.current?.focus();
    if (!internalSelection && hadInternalSelection.current) tableRef.current?.focus();
    hadInternalSelection.current = internalSelection !== null;
  }, [internalSelection]);
  const mapped = useMemo(() => {
    const byId = new Map<string, R>();
    const dataRows: DataRow[] = rows.map((row, index): DataRow => {
      const id = `${idOf?.(row) ?? String(index)}:${index}`;
      byId.set(id, row);
      const actionSortValue = rowActions && columns[0] ? primText(row[columns[0].field]) : null;
      return { ...(row as DataRow), [ROW_ID]: id, __forensics_row_actions: actionSortValue };
    });
    return { byId, dataRows };
  }, [columns, idOf, rowActions, rows]);

  const sourceRow = (row: DataRow): R | undefined => mapped.byId.get(String(row[ROW_ID] ?? ""));
  useEffect(() => {
    if (internalSelection && !mapped.byId.has(String(internalSelection[ROW_ID] ?? ""))) setInternalSelection(null);
  }, [internalSelection, mapped]);

  const pageColumns = useMemo<PageColumn[]>(() => {
    const result: PageColumn[] = columns.map((column, index) => ({
      field: column.field,
      label: column.label,
      width: column.width,
      numeric: column.numeric,
      essential: index === 0,
      render: (_value, dataRow) => {
        const row = sourceRow(dataRow);
        if (!row) return "Unavailable";
        return column.render ? column.render(row) : primText(row[column.field]);
      },
    }));
    if (rowActions) {
      result.push({
        field: "__forensics_row_actions",
        label: "Record actions",
        minWidth: 120,
        essential: true,
        render: (_value, dataRow) => {
          const row = sourceRow(dataRow);
          if (!row) return null;
          return (
            <span
              role="presentation"
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
              style={css("display:inline-flex;flex-wrap:wrap;gap:4px;max-width:100%;")}
            >
              {rowActions(row)}
            </span>
          );
        },
      });
    }
    return result;
  }, [columns, mapped, rowActions]);

  const sortedRows = useMemo(() => {
    const direction = sort.direction === "ascending" ? 1 : -1;
    const numeric = columns.some((column) => column.field === sort.field && column.numeric);
    return [...mapped.dataRows].sort((left, right) => {
      const a = left[sort.field];
      const b = right[sort.field];
      const aNull = a === null || a === undefined || a === "";
      const bNull = b === null || b === undefined || b === "";
      if (aNull || bNull) {
        if (aNull !== bNull) return aNull ? 1 : -1;
        return String(left[ROW_ID]).localeCompare(String(right[ROW_ID]));
      }
      let comparison: number;
      if (numeric || (typeof a === "number" && typeof b === "number")) {
        comparison = Number(a) - Number(b);
        if (Number.isNaN(comparison)) comparison = 0;
      } else {
        comparison = primText(a).localeCompare(primText(b), undefined, { numeric: true, sensitivity: "base" });
      }
      if (comparison !== 0) return comparison * direction;
      return String(left[ROW_ID]).localeCompare(String(right[ROW_ID]));
    });
  }, [columns, mapped, sort]);

  if (rows.length === 0) {
    return <QueryState empty emptyTitle={empty ?? "No records"} emptyText="Adjust the filters or check back after collection completes." />;
  }

  const selectedIndex = selected ? rows.indexOf(selected) : -1;
  const internalSource = internalSelection ? sourceRow(internalSelection) : undefined;

  if (!onSelect && internalSelection && internalSource) {
    const titleId = `${preferenceKey}-inspection-title`;
    return (
      <section
        ref={inspectionRef}
        className="forensics-record-inspection"
        tabIndex={-1}
        aria-labelledby={titleId}
        style={css("min-width:0;padding:16px;background:var(--surface-card);border:1px solid var(--border-soft);border-radius:var(--radius-md,3px);")}
      >
        <div style={css("display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px;")}>
          <h2 id={titleId} style={css("margin:0;font-size:var(--text-section,1rem);color:var(--text-primary);")}>Record details</h2>
          <CtlBtn label="Back to table" onClick={() => setInternalSelection(null)} />
        </div>
        <StructuredValue value={internalSource} />
      </section>
    );
  }

  return (
    <div ref={tableRef} className="forensics-table" tabIndex={-1} style={css("max-width:100%;min-width:0;min-height:0;")}>
      <RowTable
        rows={sortedRows}
        columns={pageColumns}
        numericFields={new Set(columns.filter((column) => column.numeric).map((column) => column.field))}
        idField={ROW_ID}
        caption={caption}
        preferenceKey={preferenceKey}
        sort={sort}
        onSort={(field) => setSort((current) => ({
          field,
          direction: current.field === field && current.direction === "ascending" ? "descending" : "ascending",
        }))}
        orderNeedsRefresh={false}
        onReapplySort={() => undefined}
        sel={onSelect ? (selectedIndex >= 0 ? mapped.dataRows[selectedIndex] : null) : internalSelection}
        setSel={(dataRow) => {
          if (!onSelect) {
            setInternalSelection(dataRow);
            return;
          }
          const row = dataRow ? sourceRow(dataRow) : selected ?? undefined;
          if (row) onSelect(row);
        }}
        selected={new Set<string>()}
        toggleRow={() => undefined}
        toggleAll={() => undefined}
        bulkEnabled={false}
      />
    </div>
  );
}
