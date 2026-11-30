/**
 * Shared primitives for the forensics project-detail UI: WindowPanel chrome
 * (mirrors XRayPage's Panel), the generic Table + KV + DictPanel renderers,
 * status/verdict badges, and action buttons. Form controls live in
 * ./formControls.
 *
 * Every dict-valued field surfaces through DictPanel (recursive expandable
 * key/value); NEVER as a raw JSON blob.
 */
import type { CSSProperties, JSX, KeyboardEvent, ReactNode, RefObject } from "react";
import { isValidElement, useMemo, useState } from "react";

import StructuredValue from "../StructuredValue";
import { StatusBadge as SharedStatusBadge } from "../badges";
import "./forensics.css";

/* --- WindowPanel primitive --------------------------------------------- */

export function Panel({
  title,
  tag,
  right,
  children,
  style,
  focused,
}: {
  title: ReactNode;
  tag?: string;
  right?: ReactNode;
  children: ReactNode;
  style?: CSSProperties;
  focused?: boolean;
}): JSX.Element {
  return (
    <section className={`forensics-panel${focused ? " is-focused" : ""}`} style={style}>
      <header className="forensics-panel-title">
        <span className="forensics-panel-dot" aria-hidden="true" />
        <span className="forensics-panel-title-text">{title}</span>
        {tag ? <span className="forensics-panel-tag">{tag}</span> : null}
        <span className="forensics-panel-spacer" />
        {right}
      </header>
      <div className="forensics-panel-hatch" aria-hidden="true" />
      <div className="forensics-panel-body">{children}</div>
    </section>
  );
}

/* --- button primitives ------------------------------------------------- */

export function CtlBtn({
  label,
  title,
  ariaLabel,
  buttonRef,
  onClick,
  tone,
  disabled,
}: {
  label: string;
  title?: string;
  ariaLabel?: string;
  buttonRef?: RefObject<HTMLButtonElement | null>;
  onClick: () => void;
  tone?: "accent" | "danger" | "warn" | "muted";
  disabled?: boolean;
}): JSX.Element {
  return (
    <button
      ref={buttonRef}
      type="button"
      className={`forensics-control forensics-control-${tone ?? "muted"}`}
      title={title}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={disabled ? undefined : onClick}
    >
      {label}
    </button>
  );
}

/** Small square icon-button for footer/window controls (matches DataPage). */
export function IconBtn({ label, title, onClick }: { label: string; title: string; onClick: () => void }): JSX.Element {
  return (
    <button type="button" className="forensics-icon-button" title={title} aria-label={title} onClick={onClick}>
      {label}
    </button>
  );
}

/* --- badges ------------------------------------------------------------ */

export type ForensicsTone = "ok" | "live" | "warn" | "err" | "muted" | "info";

const FORENSICS_STATUS_TONE: Record<string, ForensicsTone> = {
  ready: "ok",
  analyzing: "info",
  running: "info",
  exhausted: "warn",
  installed: "ok",
  installed_online: "ok",
  installed_offline: "ok",
  missing: "err",
  install_failed: "err",
  skipped: "muted",
};

export function StatusBadge({ value, tone }: { value: string | null | undefined; tone?: ForensicsTone }): JSX.Element {
  const label = value?.trim() ? value : "Not recorded";
  const key = value?.trim().toLowerCase() ?? "";
  const mappedTone = Object.hasOwn(FORENSICS_STATUS_TONE, key) ? FORENSICS_STATUS_TONE[key] : undefined;
  const resolvedTone = tone ?? mappedTone;
  return <SharedStatusBadge value={label} tone={resolvedTone} />;
}

export function VerdictBadge({ verdict }: { verdict: string | null | undefined }): JSX.Element {
  const value = verdict?.trim().toLowerCase() ?? "";
  const tone = value === "true" ? "ok" : value === "false" ? "err" : "muted";
  return <SharedStatusBadge value={verdict} tone={tone} label={verdict?.trim() ? verdict : "Not recorded"} />;
}

/* --- KV + Dict renderers ---------------------------------------------- */

/** Compact one-row KV strip. Values may be strings, numbers, booleans, or
 *  arrays/objects; complex values render through the shared
 *  <StructuredValue> renderer -- never a raw JSON blob. */
export function KV({ entries }: { entries: [string, unknown][] }): JSX.Element {
  return (
    <div className="forensics-kv">
      {entries.map(([k, v]) => (
        <span key={k} className="forensics-kv-entry">
          <span className="forensics-kv-label">{k}</span>
          <span className="forensics-kv-value">{renderValue(v)}</span>
        </span>
      ))}
    </div>
  );
}

/** Recursively render a value: primitives as inline text, everything
 *  structural (arrays, objects) via the shared <StructuredValue>. NEVER
 *  emits a raw JSON textarea. */
export function renderValue(v: unknown): ReactNode {
  if (v === null || v === undefined || v === "") return <span className="forensics-missing">Not recorded</span>;
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return String(v);
  if (typeof v === "string") return v;
  if (isValidElement(v)) return v;
  return <StructuredValue value={v} />;
}

/** A tucked-in table when a value is a list of objects (Network/Registry). */
export function SubTable({ rows }: { rows: unknown[] }): JSX.Element {
  const first = rows.find((r): r is Record<string, unknown> => r !== null && typeof r === "object");
  const cols = useMemo<string[]>(() => {
    if (!first) return [];
    const keys = new Set<string>();
    for (const r of rows.slice(0, 40)) {
      if (r && typeof r === "object") for (const k of Object.keys(r as Record<string, unknown>)) keys.add(k);
    }
    return Array.from(keys).slice(0, 8);
  }, [first, rows]);
  const numericColumns = useMemo(() => new Set(cols.filter((column) => {
    const values = rows.slice(0, 40).map((row) => row && typeof row === "object" ? (row as Record<string, unknown>)[column] : undefined)
      .filter((value) => value !== null && value !== undefined && value !== "");
    return values.length > 0 && values.every((value) =>
      typeof value === "number" ? Number.isFinite(value) : typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)),
    );
  })), [cols, rows]);
  if (!first) return <span className="forensics-missing">Not recorded</span>;
  return (
    <div className="data-table-scroll forensics-subtable" role="region" aria-label="Nested record table" tabIndex={0}>
      <table className="dp-table">
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c} scope="col" className={numericColumns.has(c) ? "forensics-table-numeric" : undefined}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, 250).map((r, i) => {
            const row = (r && typeof r === "object" ? (r as Record<string, unknown>) : { value: r });
            return (
              <tr key={i}>
                {cols.map((c) => {
                  const cell = row[c];
                  const complex = cell !== null && typeof cell === "object";
                  return (
                    <td key={c} className={`${complex ? "is-complex" : "is-scalar"}${numericColumns.has(c) ? " forensics-table-numeric" : ""}`}>
                      {complex ? <StructuredValue value={cell} /> : renderValue(cell)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function primText(v: unknown): string {
  if (v === null || v === undefined || v === "") return "Not recorded";
  if (Array.isArray(v)) return v.length === 0 ? "Not recorded" : `[${v.length}]`;
  if (typeof v === "object") {
    // Compact inline summary for narrow table cells; the detail view
    // renders the actual shape through <StructuredValue>. Never a raw
    // JSON blob dumped into an ellipsized cell.
    const n = Object.keys(v as Record<string, unknown>).length;
    return n === 0 ? "Not recorded" : `{${n} field${n === 1 ? "" : "s"}}`;
  }
  return String(v);
}

/** Expandable key/value panel for dict-valued fields. Collapsed shows
 *  only the top-level keys; expanded recurses. NEVER renders raw JSON. */
export function DictPanel({ data, initialOpen }: { data: Record<string, unknown>; initialOpen?: boolean }): JSX.Element {
  const [open, setOpen] = useState<boolean>(initialOpen ?? false);
  const keys = Object.keys(data);
  if (keys.length === 0) return <span className="forensics-missing">{"{}"}</span>;
  return (
    <div className="forensics-dict">
      <button
        type="button"
        className="forensics-dict-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span aria-hidden="true">{open ? "\u25be" : "\u25b8"}</span>
        <span>
          {keys.length} key{keys.length === 1 ? "" : "s"}
        </span>
        <span className="forensics-dict-keys">
          {keys.slice(0, 5).join(", ")}{keys.length > 5 ? "\u2026" : ""}
        </span>
      </button>
      {open ? (
        <div className="forensics-dict-grid">
          {keys.map((k) => (
            <span key={k} className="forensics-kv-entry">
              <span className="forensics-kv-label">{k}</span>
              <span className="forensics-kv-value">{renderValue(data[k])}</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/* --- Table primitive --------------------------------------------------- */

export interface TableColumn<R> {
  field: Extract<keyof R, string>;
  label: string;
  width?: number;
  numeric?: boolean;
  sortValue?: (row: R) => unknown;
  render?: (row: R) => ReactNode;
}

function canonicalRecordValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalRecordValue);
  if (value !== null && typeof value === "object" && !isValidElement(value)) {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map((key) => [key, canonicalRecordValue(record[key])]));
  }
  return value;
}

/** Deterministic identity for record-like rows that have no backend id. */
export function stableRecordId(row: object): string {
  return JSON.stringify(canonicalRecordValue(row)) ?? "null";
}

/** Prefer the domain's stable id, falling back to the complete canonical record
 * only when a response omits it. Selection never depends on object identity or
 * a row's current array index. */
export function rowRecordId<R extends object>(row: R, idOf?: (row: R) => string): string {
  const explicit = idOf?.(row).trim();
  return explicit ? explicit : stableRecordId(row);
}

type SortDirection = "ascending" | "descending";
type SortState<R> = { field: Extract<keyof R, string>; direction: SortDirection } | null;

function finiteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function dateLike(value: unknown): boolean {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}(?:[T ].*)?$/.test(value.trim());
}

function comparableText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object" && !isValidElement(value)) return JSON.stringify(canonicalRecordValue(value)) ?? "";
  return String(value);
}

function compareCells(a: unknown, b: unknown): number {
  const aNumber = finiteNumber(a);
  const bNumber = finiteNumber(b);
  if (aNumber !== null && bNumber !== null) return aNumber - bNumber;
  if (dateLike(a) && dateLike(b)) {
    const aTime = Date.parse(String(a));
    const bTime = Date.parse(String(b));
    if (Number.isFinite(aTime) && Number.isFinite(bTime)) return aTime - bTime;
  }
  return comparableText(a).localeCompare(comparableText(b), undefined, { numeric: true, sensitivity: "base" });
}

function focusAdjacentRow(event: KeyboardEvent<HTMLTableRowElement>, offset: number): void {
  const table = event.currentTarget.closest("table");
  if (!table) return;
  const dataRows = Array.from(table.querySelectorAll<HTMLTableRowElement>("tr[data-row-id]"));
  const current = dataRows.indexOf(event.currentTarget);
  dataRows[current + offset]?.focus();
}

export function DataTable<R extends object>({
  rows,
  columns,
  onSelect,
  selectedId,
  rowActions,
  idOf,
  empty,
}: {
  rows: R[];
  columns: TableColumn<R>[];
  onSelect?: (row: R) => void;
  selectedId?: string | null;
  rowActions?: (row: R) => ReactNode;
  idOf?: (row: R) => string;
  empty?: string;
}): JSX.Element {
  const [sort, setSort] = useState<SortState<R>>(null);
  const sortColumn = sort ? columns.find((column) => column.field === sort.field) : undefined;
  const orderedRows = useMemo(() => {
    const identified = rows.map((row, sourceIndex) => ({ row, sourceIndex, rowId: rowRecordId(row, idOf) }));
    if (!sort || !sortColumn) return identified;
    const direction = sort.direction === "ascending" ? 1 : -1;
    return identified.sort((a, b) => {
      const aValue = sortColumn.sortValue ? sortColumn.sortValue(a.row) : a.row[sortColumn.field];
      const bValue = sortColumn.sortValue ? sortColumn.sortValue(b.row) : b.row[sortColumn.field];
      const aMissing = aValue === null || aValue === undefined || (typeof aValue === "string" && aValue.trim() === "");
      const bMissing = bValue === null || bValue === undefined || (typeof bValue === "string" && bValue.trim() === "");
      if (aMissing || bMissing) {
        if (aMissing !== bMissing) return aMissing ? 1 : -1;
      } else {
        const compared = compareCells(aValue, bValue) * direction;
        if (compared !== 0) return compared;
      }
      const idOrder = a.rowId.localeCompare(b.rowId, undefined, { numeric: true, sensitivity: "base" });
      if (idOrder !== 0) return idOrder;
      if (a.rowId !== b.rowId) return a.rowId < b.rowId ? -1 : 1;
      return a.sourceIndex - b.sourceIndex;
    });
  }, [idOf, rows, sort, sortColumn]);

  if (rows.length === 0) return <div className="forensics-empty-note">{empty ?? "no records."}</div>;
  return (
    <div className="data-table-scroll" role="region" aria-label="Loaded record table" tabIndex={0}>
      <table className="dp-table" role="grid">
        <thead>
          <tr>
            {columns.map((c) => {
              const direction = sort?.field === c.field ? sort.direction : null;
              return (
                <th
                  key={c.field}
                  scope="col"
                  aria-sort={direction ?? "none"}
                  className={c.numeric ? "forensics-table-numeric" : undefined}
                  style={c.width ? { width: c.width } : undefined}
                >
                  <button
                    type="button"
                    className="dp-sort-button"
                    aria-label={`Sort by ${c.label}`}
                    title={direction === "ascending" ? "Sort descending" : direction === "descending" ? "Clear sort" : "Sort ascending"}
                    onClick={() => setSort((current) => {
                      if (!current || current.field !== c.field) return { field: c.field, direction: "ascending" };
                      return current.direction === "ascending" ? { field: c.field, direction: "descending" } : null;
                    })}
                  >
                    <span>{c.label}</span>
                    <span aria-hidden="true">{direction === "ascending" ? "▲" : direction === "descending" ? "▼" : "↕"}</span>
                  </button>
                </th>
              );
            })}
            {rowActions ? (
              <th scope="col" className="forensics-table-actions-heading">
                actions
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {orderedRows.map(({ row, rowId, sourceIndex }) => {
            const active = selectedId != null && selectedId === rowId;
            return (
              <tr
                key={`${rowId}:${sourceIndex}`}
                className={`${active ? "is-active" : ""}${onSelect ? " is-selectable" : ""}`.trim() || undefined}
                data-row-id={rowId}
                tabIndex={onSelect ? 0 : undefined}
                aria-selected={onSelect ? active : undefined}
                onClick={onSelect ? () => onSelect(row) : undefined}
                onKeyDown={onSelect ? (event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                    event.preventDefault();
                    focusAdjacentRow(event, event.key === "ArrowUp" ? -1 : 1);
                    return;
                  }
                  if (event.key === "Enter" || event.key === " " || event.key === "Space" || event.key === "Spacebar") {
                    event.preventDefault();
                    onSelect(row);
                  }
                } : undefined}
              >
                {columns.map((c) => (
                  <td
                    key={c.field}
                    role="gridcell"
                    data-numeric={c.numeric || undefined}
                    className={`forensics-table-cell${c.numeric ? " forensics-table-numeric" : ""}`}
                  >
                    {c.render ? c.render(row) : primText(row[c.field])}
                  </td>
                ))}
                {rowActions ? (
                  <td
                    role="gridcell"
                    className="forensics-table-actions"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {rowActions(row)}
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
