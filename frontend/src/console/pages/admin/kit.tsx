/** Shared window, form, and detail helpers for independent admin pages.
 * Panels and query states come from console/ui; tables delegate to RowTable. */
import { isValidElement, useState } from "react";
import type { CSSProperties, JSX, ReactNode } from "react";

import type { ModulePageProps } from "../../contract";
import { css } from "../../css";
import { Panel } from "../../ui";
import { ConsoleWindow } from "../../window";
import StructuredValue from "../StructuredValue";
import { RowTable } from "../data/RowTable";
import type { DataRow, PageColumn, SortState } from "../data/types";
import { fieldStyle } from "../xray/actions";
import type { ActTone } from "../xray/actions";

export const MONO = "font-family:var(--font-mono);";
export const FAINT = "color:var(--text-faint);";

export const controlStyle: CSSProperties = {
  ...fieldStyle,
  width: "100%",
  height: "auto",
  minHeight: "max(40px, var(--control-h))",
  padding: "8px 12px",
  fontFamily: "var(--font-sans)",
  fontSize: "0.875rem",
  lineHeight: 1.4,
};

export const actionRow: CSSProperties = css("display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;");

export function AdminWindow({ page, children }: { page: ModulePageProps; children: ReactNode }): JSX.Element {
  return (
    <ConsoleWindow
      id={page.windowId}
      kind="page"
      title={page.title}
      isFocused={page.isFocused ?? true}
      onFocus={page.onFocus}
      onClose={page.onBack}
      onMinimize={page.onMinimize}
      isFullscreen={page.isFullscreen}
      onToggleFullscreen={page.onToggleFullscreen}
    >
      <div style={css("position:absolute;inset:0;min-width:0;overflow:auto;padding:clamp(12px,2vw,24px);display:flex;flex-direction:column;gap:16px;font-size:0.875rem;line-height:1.5;color:var(--text-primary);")}>
        {children}
      </div>
    </ConsoleWindow>
  );
}

export function KvGrid({ rows }: { rows: readonly (readonly [label: string, value: ReactNode])[] }): JSX.Element {
  return (
    <dl style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:12px 24px;margin:0;font-size:0.875rem;")}>
      {rows.map(([label, value]) => (
        <div key={label} style={css("display:flex;flex-direction:column;gap:4px;min-width:0;")}>
          <dt style={css("color:var(--text-muted);font-weight:600;overflow-wrap:anywhere;")}>{label.charAt(0).toUpperCase() + label.slice(1)}</dt>
          <dd style={css("color:var(--text-primary);overflow-wrap:anywhere;margin:0;min-width:0;")}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export interface Column<T> {
  label: string;
  cell: (row: T) => ReactNode;
  numeric?: boolean;
  sortValue?: (row: T) => unknown;
}

function sortableText(value: ReactNode): string {
  if (value === null || value === undefined || typeof value === "boolean") return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") return String(value);
  if (Array.isArray(value)) return value.map(sortableText).filter(Boolean).join(" ");
  if (isValidElement<{ children?: ReactNode; value?: unknown }>(value)) {
    if (value.props.children !== undefined) return sortableText(value.props.children);
    if (value.props.value !== null && value.props.value !== undefined) {
      return typeof value.props.value === "object" ? (JSON.stringify(value.props.value) ?? "") : String(value.props.value);
    }
  }
  return "";
}

/** Translate the established admin column shape into the canonical RowTable.
 * Bulk selection stays disabled; row inspection/activation is owned by the
 * caller and inherits RowTable's pointer and keyboard behavior. */
export function Table<T extends object>({ rows, columns, rowKey, onRowClick, selectedKey, caption }: {
  rows: readonly T[];
  columns: readonly Column<T>[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  selectedKey?: string | null;
  caption: string;
}): JSX.Element {
  const [inspectedKey, setInspectedKey] = useState<string | null>(null);
  const tableRows = rows.map((row, index) => ({
    ...row,
    __adminTableIndex: index,
    __adminTableKey: rowKey(row),
    __adminTableColumn0: rowKey(row),
  })) as DataRow[];
  const tableColumns: PageColumn[] = columns.map((column, index) => ({
    field: `__adminTableColumn${index}`,
    label: column.label,
    numeric: column.numeric,
    essential: index === 0,
    render: (_value, row) => column.cell(rows[Number(row["__adminTableIndex"])]),
  }));
  const sortRows = (nextSort: SortState): DataRow[] => {
    const columnIndex = Number(nextSort.field.replace("__adminTableColumn", ""));
    const column = columns[columnIndex];
    if (!column) return tableRows;
    const direction = nextSort.direction === "ascending" ? 1 : -1;
    const decorated = tableRows.map((row) => {
      const source = rows[Number(row["__adminTableIndex"])];
      const value = column.sortValue?.(source);
      const text = (value === undefined ? sortableText(column.cell(source)) : value === null ? "" : String(value)).trim();
      return { row, text };
    });
    decorated.sort((a, b) => {
      if (!a.text && b.text) return 1;
      if (a.text && !b.text) return -1;
      const compared = a.text.localeCompare(b.text, undefined, { numeric: true, sensitivity: "base" });
      if (compared !== 0) return compared * direction;
      return String(a.row["__adminTableKey"]).localeCompare(String(b.row["__adminTableKey"]), undefined, { numeric: true });
    });
    return decorated.map((entry) => entry.row);
  };
  const [sort, setSort] = useState<SortState>({ field: "__adminTableColumn0", direction: "ascending" });
  const [appliedOrder, setAppliedOrder] = useState<string[]>(() => sortRows({ field: "__adminTableColumn0", direction: "ascending" }).map((row) => String(row["__adminTableKey"])));
  const freshSortedRows = sortRows(sort);
  const rowsByKey = new Map(tableRows.map((row) => [String(row["__adminTableKey"]), row]));
  const appliedKeys = new Set(appliedOrder);
  const orderedRows = [
    ...appliedOrder.map((key) => rowsByKey.get(key)).filter((row): row is DataRow => row !== undefined),
    ...freshSortedRows.filter((row) => !appliedKeys.has(String(row["__adminTableKey"]))),
  ];
  const orderNeedsRefresh = orderedRows.length !== freshSortedRows.length || orderedRows.some((row, index) => row["__adminTableKey"] !== freshSortedRows[index]?.["__adminTableKey"]);
  const activeKey = selectedKey === undefined ? inspectedKey : selectedKey;
  const activeRow = orderedRows.find((row) => row["__adminTableKey"] === activeKey) ?? null;
  const numericFields = new Set(tableColumns.filter((column) => column.numeric).map((column) => column.field));

  return (
    <>
      <div style={css("max-width:100%;min-width:0;border:1px solid var(--border-soft);border-radius:2px;")}>
        <RowTable
          rows={orderedRows}
          columns={tableColumns}
          numericFields={numericFields}
          idField="__adminTableKey"
          caption={caption}
          preferenceKey={`admin:${caption}`}
          sort={sort}
          onSort={(field) => {
            const nextSort: SortState = {
              field,
              direction: sort.field === field && sort.direction === "ascending" ? "descending" : "ascending",
            };
            setSort(nextSort);
            setAppliedOrder(sortRows(nextSort).map((row) => String(row["__adminTableKey"])));
          }}
          orderNeedsRefresh={orderNeedsRefresh}
          onReapplySort={() => setAppliedOrder(freshSortedRows.map((row) => String(row["__adminTableKey"])))}
          sel={activeRow}
          setSel={(row) => setInspectedKey(row ? String(row["__adminTableKey"]) : null)}
          selected={new Set<string>()}
          toggleRow={(row) => setInspectedKey(String(row["__adminTableKey"]))}
          toggleAll={() => setInspectedKey(null)}
          bulkEnabled={false}
          onRowActivate={onRowClick ? (row) => onRowClick(rows[Number(row["__adminTableIndex"])]) : undefined}
        />
      </div>
      {activeRow && !onRowClick ? (
        <Panel title={`Inspected record: ${String(activeRow["__adminTableKey"])}`}>
          <StructuredValue value={rows[Number(activeRow["__adminTableIndex"])]} />
        </Panel>
      ) : null}
    </>
  );
}

/** Labelled form control: caption above the field. */
export function Field({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <label style={css("display:flex;flex-direction:column;gap:4px;min-width:0;width:100%;font-size:0.875rem;color:var(--text-muted);")}>
      <span style={css("font-weight:600;")}>{label.charAt(0).toUpperCase() + label.slice(1)}</span>
      {children}
    </label>
  );
}

const ACTION_TONE_COLOR = {
  neutral: "var(--text-muted)",
  accent: "var(--accent)",
  ok: "var(--status-ok)",
  warn: "var(--status-warn)",
} as const satisfies Record<ActTone, string>;

export function ActionButton({ label, pendingLabel, onClick, disabled = false, pending = false, tone = "neutral", title, type = "button" }: {
  label: string;
  pendingLabel?: string;
  onClick?: () => void;
  disabled?: boolean;
  pending?: boolean;
  tone?: ActTone;
  title?: string;
  type?: "button" | "submit";
}): JSX.Element {
  const enabled = !disabled && !pending;
  const color = ACTION_TONE_COLOR[tone];
  const labelText = pending ? (pendingLabel ?? `${label}…`) : label;
  const displayLabel = labelText.charAt(0).toUpperCase() + labelText.slice(1);
  return (
    <button
      type={type}
      title={title}
      disabled={!enabled}
      aria-busy={pending}
      onClick={(event) => {
        event.stopPropagation();
        if (enabled) onClick?.();
      }}
      style={css(`min-height:max(32px,var(--control-h));min-width:max(32px,var(--control-h));padding:8px 12px;border:1px solid ${tone === "neutral" ? "var(--border-soft)" : `color-mix(in srgb,${color} 55%,var(--border))`};border-radius:2px;background:transparent;color:${color};font-family:var(--font-sans);font-size:0.875rem;line-height:1.3;cursor:${enabled ? "pointer" : "default"};${enabled ? "" : "opacity:0.55;"}`)}
    >
      {displayLabel}
    </button>
  );
}

/** Two-step action preserves the existing destructive-operation contract. */
export function ConfirmActionButton({ label, confirmLabel, onConfirm, disabled = false, pending = false, tone = "warn" }: {
  label: string;
  confirmLabel: string;
  onConfirm: () => void;
  disabled?: boolean;
  pending?: boolean;
  tone?: ActTone;
}): JSX.Element {
  const [armed, setArmed] = useState(false);
  if (!armed || pending) {
    return <ActionButton label={label} onClick={() => setArmed(true)} disabled={disabled} pending={pending} tone={tone} />;
  }
  return (
    <span style={css("display:inline-flex;gap:4px;flex-wrap:wrap;")}>
      <ActionButton label={confirmLabel} tone={tone} disabled={disabled} onClick={() => { setArmed(false); onConfirm(); }} />
      <ActionButton label="Cancel" onClick={() => setArmed(false)} />
    </span>
  );
}

export function SubmitButton({ label, disabled, pending = false }: { label: string; disabled: boolean; pending?: boolean }): JSX.Element {
  return <ActionButton type="submit" label={label} disabled={disabled} pending={pending} tone="accent" />;
}

export function fmtTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}
