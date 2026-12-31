/** The DataPage row table: header row, bulk-selection column, semantic cell
 * rendering, status rail, and optional groupBy sectioning. */

import { useState } from "react";
import type { CSSProperties, JSX, KeyboardEvent } from "react";

import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

import { semanticCell, statusRailColor } from "../badges";
import { cellText, groupRows } from "./rows";
import type { DataRow, PageColumn, SortState } from "./types";

export interface RowTableProps {
  rows: DataRow[];
  columns: PageColumn[];
  numericFields: Set<string>;
  idField: string;
  caption?: string;
  description?: string;
  sel: DataRow | null;
  setSel: (row: DataRow | null) => void;
  selected: Set<string>;
  toggleRow: (row: DataRow) => void;
  toggleAll: () => void;
  bulkEnabled: boolean;
  groupBy?: string;
  onRowActivate?: (row: DataRow) => void;
  /** Controlled collection sort for DataPage. Other consumers may use the
   * component's existing local client-sort behavior. */
  sort?: SortState | null;
  onSort?: (field: string) => void;
  sortScope?: "server" | "client" | "disabled";
  sortableFields?: Set<string>;
}

type LocalSortState = SortState | null;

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

function sortLoadedRows(rows: DataRow[], column: PageColumn | undefined, sort: SortState | null, idField: string): DataRow[] {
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
  const {
    rows,
    columns,
    numericFields,
    idField,
    caption = "Records",
    description,
    sel,
    setSel,
    selected,
    toggleRow,
    toggleAll,
    bulkEnabled,
    groupBy,
    onRowActivate,
    sort: controlledSort,
    onSort,
    sortScope = "client",
    sortableFields,
  } = props;
  const [localSort, setLocalSort] = useState<LocalSortState>(null);
  const sort = controlledSort === undefined ? localSort : controlledSort;
  const sortColumn = sort ? columns.find((column) => column.field === sort.field) : undefined;
  const orderedRows = sortScope === "client" ? sortLoadedRows(rows, sortColumn, sort, idField) : rows;
  const pageIds = rows.map((row) => stableRowId(row, idField)).filter(Boolean);
  const selectedOnPage = pageIds.filter((id) => selected.has(id)).length;
  const allSelected = pageIds.length > 0 && selectedOnPage === pageIds.length;

  const cycleSort = (field: string): void => {
    if (sortScope === "disabled" || sortableFields?.has(field) === false) return;
    if (onSort) {
      onSort(field);
      return;
    }
    setLocalSort((current) => {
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
    const rail = active ? "var(--ring)" : statusRailColor(row["status"]) ?? "transparent";
    const activate = (): void => {
      if (onRowActivate) onRowActivate(row);
      else setSel(active ? null : row);
    };
    return (
      <TableRow
        key={key}
        className="cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        data-row-id={id}
        data-state={active ? "selected" : undefined}
        tabIndex={0}
        aria-selected={active}
        onClick={(event) => {
          const target = event.target;
          if (target instanceof Element && target !== event.currentTarget && target.closest("input,button,a,select,textarea,[role='button'],[role='checkbox']")) return;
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
          <TableCell className="w-10 px-2" onClick={(event) => event.stopPropagation()}>
            <Checkbox
              aria-label={`Select row ${id || i + 1}`}
              checked={selected.has(id)}
              onCheckedChange={() => toggleRow(row)}
            />
          </TableCell>
        ) : null}
        {columns.map((column, columnIndex) => {
          const isNum = numericFields.has(column.field) || column.numeric === true || column.kind === "cost";
          const isTitle = columnIndex === 0 && !column.kind;
          const mono = isNum || column.kind === "time" || column.field === idField;
          const value = row[column.field];
          const content = column.render ? column.render(value, row) : column.kind ? semanticCell(column.kind, value) : cellText(value);
          const fullText = cellText(value);
          const cellStyle: CSSProperties = {
            minWidth: columnWidth(column, isTitle, isNum),
            maxWidth: isTitle ? 460 : 320,
            textAlign: isNum ? "right" : "left",
            fontFamily: mono ? "var(--font-mono)" : undefined,
            fontVariantNumeric: isNum ? "tabular-nums" : undefined,
            fontWeight: isTitle ? 600 : undefined,
          };
          return (
            <TableCell
              key={column.field}
              role="gridcell"
              className={`max-w-80 align-top whitespace-normal break-words [overflow-wrap:anywhere] data-[numeric=true]:whitespace-nowrap data-[numeric=true]:break-normal data-[numeric=true]:[overflow-wrap:normal]${column.priority === "low" ? " data-table-column-low" : ""}`}
              data-column-priority={column.priority}
              data-kind={column.kind}
              data-numeric={isNum || undefined}
              style={cellStyle}
              title={!column.render && fullText !== "—" ? fullText : undefined}
            >
              {content}
            </TableCell>
          );
        })}
      </TableRow>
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
          <TableRow key={`__group_${groupKey}`} data-group-row="true" className="bg-muted/60 hover:bg-muted/60">
            <TableCell colSpan={colSpan} role="rowheader" className="font-semibold break-words [overflow-wrap:anywhere]">
              {groupKey || "—"}
            </TableCell>
          </TableRow>
        );
        const out: JSX.Element[] = [section];
        for (const row of sortScope === "client" ? sortLoadedRows(bucket, sortColumn, sort, idField) : bucket) {
          out.push(renderRow(row, idx));
          idx += 1;
        }
        return out;
      });

  return (
    <div className="w-full min-w-0 bg-card">
      {description ? <p className="max-w-[70ch] px-4 pt-3 text-sm break-words text-muted-foreground [overflow-wrap:anywhere]">{description}</p> : null}
      <Table role="grid" aria-label={caption} className="w-full" containerClassName="overflow-visible">
        <TableCaption className="sr-only">{caption}</TableCaption>
        <TableHeader className="[&_th]:sticky [&_th]:top-0 [&_th]:z-10 [&_th]:bg-card [&_th]:shadow-[inset_0_-1px_0_var(--border)]">
          <TableRow className="hover:bg-transparent">
            {bulkEnabled ? (
              <TableHead scope="col" className="w-10 px-2">
                <Checkbox
                  aria-label="Select all rows on this page"
                  checked={allSelected}
                  indeterminate={selectedOnPage > 0 && !allSelected}
                  onCheckedChange={toggleAll}
                />
              </TableHead>
            ) : null}
            {columns.map((column, columnIndex) => {
              const numeric = numericFields.has(column.field) || column.numeric === true || column.kind === "cost";
              const direction = sort?.field === column.field ? sort.direction : null;
              const headerLabel = column.label
                ? column.label.charAt(0).toUpperCase() + column.label.slice(1)
                : column.label;
              const SortIcon = direction === "ascending" ? ArrowUp : direction === "descending" ? ArrowDown : ArrowUpDown;
              const sortDisabled = sortScope === "disabled" || sortableFields?.has(column.field) === false;
              const sortVerb = sortScope === "server" ? "Sort collection by" : onSort ? "Sort loaded records by" : "Sort by";
              return (
                <TableHead
                  key={column.field}
                  scope="col"
                  aria-sort={direction ?? "none"}
                  className={`p-0${column.priority === "low" ? " data-table-column-low" : ""}`}
                  data-column-priority={column.priority}
                  style={{ minWidth: columnWidth(column, columnIndex === 0 && !column.kind, numeric), textAlign: numeric ? "right" : "left" }}
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className={`h-auto min-h-8 w-full whitespace-normal py-1.5 ${numeric ? "justify-end text-right" : "justify-between text-left"}`}
                    aria-label={sortDisabled ? `Collection sorting unavailable for ${column.label}` : `${sortVerb} ${column.label}`}
                    title={sortDisabled ? "This endpoint does not support collection-wide sorting" : direction === "ascending" ? "Sort descending" : direction === "descending" ? "Clear sort" : "Sort ascending"}
                    disabled={sortDisabled}
                    onClick={() => cycleSort(column.field)}
                    style={{ textAlign: numeric ? "right" : "left" }}
                  >
                    <span>{headerLabel}</span>
                    <SortIcon aria-hidden="true" className="text-muted-foreground" />
                  </Button>
                </TableHead>
              );
            })}
          </TableRow>
        </TableHeader>
        <TableBody>{body}</TableBody>
      </Table>
    </div>
  );
}
