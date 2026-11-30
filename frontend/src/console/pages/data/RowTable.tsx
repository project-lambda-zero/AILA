/** The DataPage row table: header row, bulk-selection column, semantic cell
 * rendering, status rail, and optional groupBy sectioning. */

import { useState } from "react";
import type { CSSProperties, JSX, KeyboardEvent } from "react";

import { semanticCell, statusRailColor } from "../badges";
import { cellText, groupRows } from "./rows";
import type { DataRow, PageColumn } from "./types";

export interface RowTableProps {
  rows: DataRow[];
  columns: PageColumn[];
  numericFields: Set<string>;
  idField: string;
  sel: DataRow | null;
  setSel: (row: DataRow | null) => void;
  selected: Set<string>;
  toggleRow: (row: DataRow) => void;
  toggleAll: () => void;
  bulkEnabled: boolean;
  groupBy?: string;
  onRowActivate?: (row: DataRow) => void;
}

type SortDirection = "ascending" | "descending";
type SortState = { field: string; direction: SortDirection } | null;

function stableRowId(row: DataRow | null, idField: string): string {
  return row ? String(row[idField] ?? "") : "";
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function dateLike(value: unknown): boolean {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}(?:[T ].*)?$/.test(value.trim());
}

function timestampValue(value: unknown): number | null {
  if (typeof value === "number") {
    const millis = value * 1000;
    return Number.isFinite(millis) ? millis : null;
  }
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Compare actual row values, never their rendered React nodes. Numeric-looking
 * values and ISO-like dates retain their natural ordering even when a derived
 * column omitted the optional numeric/time hint. */
function compareCells(a: unknown, b: unknown, column: PageColumn): number {
  const aNumber = finiteNumber(a);
  const bNumber = finiteNumber(b);
  if (aNumber !== null && bNumber !== null) return aNumber - bNumber;

  const compareAsDates = column.kind === "time" || (dateLike(a) && dateLike(b));
  if (compareAsDates) {
    const aTime = timestampValue(a);
    const bTime = timestampValue(b);
    if (aTime !== null && bTime !== null) return aTime - bTime;
  }

  return cellText(a).localeCompare(cellText(b), undefined, { numeric: true, sensitivity: "base" });
}

function sortLoadedRows(rows: DataRow[], column: PageColumn | undefined, sort: SortState, idField: string): DataRow[] {
  if (!column || !sort) return rows;
  const direction = sort.direction === "ascending" ? 1 : -1;
  return rows
    .map((row, index) => ({
      row,
      index,
      id: stableRowId(row, idField),
      value: column.sortValue ? column.sortValue(row) : row[column.field],
    }))
    .sort((a, b) => {
      const aMissing = a.value === null || a.value === undefined || (typeof a.value === "string" && a.value.trim() === "");
      const bMissing = b.value === null || b.value === undefined || (typeof b.value === "string" && b.value.trim() === "");
      if (aMissing || bMissing) {
        if (aMissing !== bMissing) return aMissing ? 1 : -1;
      } else {
        const compared = compareCells(a.value, b.value, column) * direction;
        if (compared !== 0) return compared;
      }
      const idOrder = a.id.localeCompare(b.id, undefined, { numeric: true, sensitivity: "base" });
      if (idOrder !== 0) return idOrder;
      if (a.id !== b.id) return a.id < b.id ? -1 : 1;
      return a.index - b.index;
    })
    .map(({ row }) => row);
}

function focusAdjacentRow(event: KeyboardEvent<HTMLTableRowElement>, offset: number): void {
  const table = event.currentTarget.closest("table");
  if (!table) return;
  const dataRows = Array.from(table.querySelectorAll<HTMLTableRowElement>("tr[data-row-id]"));
  const current = dataRows.indexOf(event.currentTarget);
  dataRows[current + offset]?.focus();
}

export function RowTable(props: RowTableProps): JSX.Element {
  const { rows, columns, numericFields, idField, sel, setSel, selected, toggleRow, toggleAll, bulkEnabled, groupBy, onRowActivate } = props;
  const [sort, setSort] = useState<SortState>(null);
  const sortColumn = sort ? columns.find((column) => column.field === sort.field) : undefined;
  const orderedRows = sortLoadedRows(rows, sortColumn, sort, idField);

  const cycleSort = (field: string): void => {
    setSort((current) => {
      if (!current || current.field !== field) return { field, direction: "ascending" };
      if (current.direction === "ascending") return { field, direction: "descending" };
      return null;
    });
  };

  const columnWidth = (column: PageColumn, title: boolean, numeric: boolean): number => {
    if (column.kind === "time") return 210;
    if (column.kind === "status" || column.kind === "severity") return 140;
    return numeric ? 120 : title ? 220 : 160;
  };

  const renderRow = (row: DataRow, i: number): JSX.Element => {
    const id = stableRowId(row, idField);
    const key = id || `row-${i}`;
    const active = id !== "" && stableRowId(sel, idField) === id;
    const rail = active ? "var(--accent)" : statusRailColor(row["status"]) ?? "transparent";
    const activate = (): void => {
      if (onRowActivate) onRowActivate(row);
      else setSel(active ? null : row);
    };
    return (
      <tr
        key={key}
        className={active ? "is-active" : undefined}
        data-row-id={id}
        tabIndex={0}
        aria-selected={active}
        onClick={(event) => {
          const target = event.target;
          if (target instanceof Element && target !== event.currentTarget && target.closest("input,button,a,select,textarea,[role='button']")) return;
          activate();
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            focusAdjacentRow(event, event.key === "ArrowUp" ? -1 : 1);
            return;
          }
          if (event.key === "Enter" || event.key === " " || event.key === "Space" || event.key === "Spacebar") {
            event.preventDefault();
            activate();
          }
        }}
        style={{ boxShadow: `inset 3px 0 0 ${rail}` }}
      >
        {bulkEnabled ? (
          <td role="gridcell">
            <input
              type="checkbox"
              className="dp-selection-checkbox"
              aria-label={`Select row ${id || i + 1}`}
              checked={selected.has(id)}
              onChange={() => toggleRow(row)}
              onClick={(event) => event.stopPropagation()}
            />
          </td>
        ) : null}
        {columns.map((column, columnIndex) => {
          const isNum = numericFields.has(column.field) || column.numeric === true || column.kind === "cost";
          const isTitle = columnIndex === 0 && !column.kind;
          const mono = isNum || column.kind === "time" || column.field === idField;
          const cellStyle: CSSProperties = {
            minWidth: columnWidth(column, isTitle, isNum),
            maxWidth: isTitle ? 460 : 320,
            textAlign: isNum ? "right" : "left",
            fontFamily: mono ? "var(--font-mono)" : undefined,
            fontVariantNumeric: isNum ? "tabular-nums" : undefined,
            fontWeight: isTitle ? 600 : undefined,
          };
          return (
            <td key={column.field} role="gridcell" data-kind={column.kind} data-numeric={isNum || undefined} style={cellStyle}>
              {column.render ? column.render(row[column.field], row) : column.kind ? semanticCell(column.kind, row[column.field]) : cellText(row[column.field])}
            </td>
          );
        })}
      </tr>
    );
  };

  // groupBy: partition the visible rows into sections keyed by row[groupBy].
  // The row key index runs across all groups (rows are siblings in one tbody).
  const groupField = groupBy;
  let idx = 0;
  const body = !groupField
    ? orderedRows.map(renderRow)
    : groupRows(rows, groupField).map(([groupKey, bucket]) => {
        const colSpan = columns.length + (bulkEnabled ? 1 : 0);
        const section = (
          <tr key={`__group_${groupKey}`} data-group-row="true" style={{ background: "var(--surface-chrome)" }}>
            <td colSpan={colSpan} role="rowheader" className="data-panel-heading">
              {groupKey || "\u2014"}
            </td>
          </tr>
        );
        const out: JSX.Element[] = [section];
        for (const row of sortLoadedRows(bucket, sortColumn, sort, idField)) {
          out.push(renderRow(row, idx));
          idx += 1;
        }
        return out;
      });

  return (
    <table className="dp-table" role="grid">
      <thead>
        <tr>
          {bulkEnabled ? (
            <th scope="col" style={{ minWidth: 44, width: 44 }}>
              <input
                type="checkbox"
                className="dp-selection-checkbox"
                aria-label="Select all rows on this page"
                checked={rows.length > 0 && rows.every((row) => selected.has(stableRowId(row, idField)))}
                onChange={toggleAll}
                title="Select all rows on this page"
              />
            </th>
          ) : null}
          {columns.map((column, columnIndex) => {
            const numeric = numericFields.has(column.field) || column.numeric === true || column.kind === "cost";
            const direction = sort?.field === column.field ? sort.direction : null;
            return (
              <th
                key={column.field}
                scope="col"
                aria-sort={direction ?? undefined}
                style={{ minWidth: columnWidth(column, columnIndex === 0 && !column.kind, numeric), textAlign: numeric ? "right" : "left" }}
              >
                <button
                  type="button"
                  className="dp-sort-button"
                  aria-label={`Sort by ${column.label}`}
                  title={direction === "ascending" ? "Sort descending" : direction === "descending" ? "Clear sort" : "Sort ascending"}
                  onClick={() => cycleSort(column.field)}
                >
                  <span>{column.label}</span>
                  <span aria-hidden="true">{direction === "ascending" ? "▲" : direction === "descending" ? "▼" : "↕"}</span>
                </button>
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>{body}</tbody>
    </table>
  );
}
