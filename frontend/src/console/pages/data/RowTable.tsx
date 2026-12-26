/** The DataPage row table: header row, bulk-selection column, semantic cell
 * rendering, status rail, and optional groupBy sectioning. */

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { CSSProperties, JSX, KeyboardEvent, Ref } from "react";

import { css } from "../../css";
import { semanticCell, statusRailColor } from "../badges";
import { cellText, groupRows, recordName, rowIdentifier, sentenceCase } from "./rows";
import type { DataRow, PageColumn, SortState } from "./types";

export interface RowTableProps {
  rows: DataRow[];
  columns: PageColumn[];
  numericFields: Set<string>;
  idField: string;
  caption: string;
  preferenceKey: string;
  sort: SortState;
  onSort: (field: string) => void;
  orderNeedsRefresh: boolean;
  onReapplySort: () => void;
  regionRef?: Ref<HTMLDivElement>;
  sel: DataRow | null;
  setSel: (row: DataRow | null) => void;
  selected: Set<string>;
  toggleRow: (row: DataRow) => void;
  toggleAll: () => void;
  bulkEnabled: boolean;
  groupBy?: string;
  onRowActivate?: (row: DataRow) => void;
}

function readHiddenColumns(key: string): Set<string> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(`aila:datapage:${key}:hidden-columns`) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : []);
  } catch {
    return new Set();
  }
}

function dimension(value: number | string | undefined): string | undefined {
  return typeof value === "number" ? `${value}px` : value;
}

export function RowTable(props: RowTableProps): JSX.Element {
  const {
    rows, columns, numericFields, idField, caption, preferenceKey, sort, onSort,
    orderNeedsRefresh, onReapplySort, regionRef, sel, setSel, selected, toggleRow,
    toggleAll, bulkEnabled, groupBy, onRowActivate,
  } = props;
  const [hidden, setHidden] = useState<Set<string>>(() => readHiddenColumns(preferenceKey));
  const menuRef = useRef<HTMLDetailsElement>(null);
  const tableInstance = useId().replace(/[^a-zA-Z0-9]/g, "");

  useEffect(() => {
    setHidden(readHiddenColumns(preferenceKey));
  }, [preferenceKey]);

  useEffect(() => {
    try {
      window.localStorage.setItem(`aila:datapage:${preferenceKey}:hidden-columns`, JSON.stringify([...hidden]));
    } catch {
      // Column visibility remains usable when storage is unavailable.
    }
  }, [preferenceKey, hidden]);

  const identityField = (columns.find((column) => column.essential) ?? columns[0])?.field;
  const essentialFields = useMemo(
    () => new Set(columns.filter((column) => column.essential || column.field === identityField).map((column) => column.field)),
    [columns, identityField],
  );
  const visibleColumns = useMemo(
    () => columns.filter((column) => essentialFields.has(column.field) || !hidden.has(column.field)),
    [columns, essentialFields, hidden],
  );
  const selectedId = sel ? rowIdentifier(sel, idField) : "";

  const closeColumnMenu = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    if (menuRef.current) {
      menuRef.current.open = false;
      menuRef.current.querySelector("summary")?.focus();
    }
  };

  const headerCell = (column: PageColumn, numeric: boolean): CSSProperties => {
    const stickyIdentity = column.field === identityField;
    return css(
      `position:sticky;top:0;${stickyIdentity ? `left:${bulkEnabled ? 42 : 0}px;z-index:5;` : "z-index:3;"}text-align:${numeric ? "right" : "left"};padding:0;background:var(--surface-chrome);border-bottom:1px solid color-mix(in srgb,var(--accent) 32%,var(--border));font-family:var(--font-sans);font-size:var(--text-body,14px);font-weight:600;color:var(--text-muted);white-space:normal;min-width:${dimension(column.minWidth) ?? (stickyIdentity ? "20ch" : "10ch")};width:${dimension(column.width) ?? "auto"};`,
    );
  };

  const renderRow = (row: DataRow, index: number): JSX.Element => {
    const id = rowIdentifier(row, idField);
    const key = id || `row-${index}`;
    const active = id && selectedId ? id === selectedId : sel === row;
    const name = recordName(row, columns, idField);
    const rail = active ? "var(--accent)" : statusRailColor(row["status"]) ?? "transparent";
    const rowBackground = active ? "color-mix(in srgb,var(--accent) 16%,var(--surface-card))" : "var(--surface-card)";
    const actionLabel = onRowActivate ? "Open" : active ? "Hide" : "Inspect";
    return (
      <tr
        key={key}
        style={css(`border-bottom:1px solid var(--border-faint);box-shadow:inset 3px 0 0 ${rail};${active ? `background:${rowBackground};` : ""}`)}
      >
        {bulkEnabled ? (
          <td style={css(`position:sticky;left:0;z-index:2;padding:6px 8px;width:42px;min-width:42px;background:${rowBackground};vertical-align:top;`)}>
            <input
              type="checkbox"
              checked={selected.has(id)}
              onChange={() => toggleRow(row)}
              aria-label={`Select ${name}`}
              style={css("width:24px;height:24px;margin:0;accent-color:var(--accent);")}
            />
          </td>
        ) : null}
        {visibleColumns.map((column) => {
          const numeric = numericFields.has(column.field);
          const isIdentity = column.field === identityField;
          const content = column.render
            ? column.render(row[column.field], row)
            : column.kind
              ? semanticCell(column.kind, row[column.field])
              : cellText(row[column.field]);
          const wrapping = numeric
            ? "white-space:nowrap;overflow-wrap:normal;word-break:normal;"
            : isIdentity
              ? "white-space:normal;overflow-wrap:anywhere;word-break:break-word;"
              : "white-space:normal;overflow-wrap:normal;word-break:normal;";
          const cellStyle = css(
            `position:${isIdentity ? "sticky" : "static"};${isIdentity ? `left:${bulkEnabled ? 42 : 0}px;z-index:2;background:${rowBackground};` : ""}padding:8px 12px;min-width:${dimension(column.minWidth) ?? (isIdentity ? "20ch" : "10ch")};width:${dimension(column.width) ?? "auto"};${column.maxWidth !== undefined ? `max-width:${dimension(column.maxWidth)};` : ""}vertical-align:top;${wrapping}text-align:${numeric ? "right" : "left"};font-size:var(--text-body,14px);line-height:var(--line-height-body,1.5);${numeric ? "font-family:var(--font-mono);font-variant-numeric:tabular-nums;" : ""}${isIdentity ? "color:var(--text-primary);font-weight:600;" : "color:var(--text-muted);"}`,
          );
          return isIdentity ? (
            <th key={column.field} scope="row" style={cellStyle}>{content}</th>
          ) : (
            <td key={column.field} style={cellStyle}>{content}</td>
          );
        })}
        <td style={css("padding:8px 12px;vertical-align:top;text-align:right;white-space:nowrap;")}>
          <button
            type="button"
            onClick={() => {
              if (onRowActivate) onRowActivate(row);
              else setSel(active ? null : row);
            }}
            aria-label={`${actionLabel} ${name}`}
            aria-expanded={onRowActivate ? undefined : active}
            style={css("min-height:32px;padding:4px 10px;border:1px solid var(--border);border-radius:2px;background:transparent;color:var(--accent);font-family:var(--font-sans);font-size:var(--text-body,14px);cursor:pointer;")}
          >
            {actionLabel}
          </button>
        </td>
      </tr>
    );
  };

  let rowIndex = 0;
  const body = !groupBy
    ? rows.map(renderRow)
    : groupRows(rows, groupBy).map(([group, bucket]) => {
        const section = (
          <tr key={`__group_${group}`} style={css("background:var(--surface-chrome);")}>
            <th
              scope="rowgroup"
              colSpan={visibleColumns.length + 1 + (bulkEnabled ? 1 : 0)}
              style={css("padding:8px 12px;border-bottom:1px solid var(--border);font-family:var(--font-sans);font-size:var(--text-body,14px);font-weight:600;text-align:left;color:var(--text-muted);")}
            >
              {group || "\u2014"}
            </th>
          </tr>
        );
        const out: JSX.Element[] = [section];
        for (const row of bucket) {
          out.push(renderRow(row, rowIndex));
          rowIndex += 1;
        }
        return out;
      });

  return (
    <div style={css("flex:1;min-width:0;width:100%;max-width:100%;min-height:0;display:flex;flex-direction:column;")}>
      <div style={css("flex:0 0 auto;display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap;padding:6px 12px;border-bottom:1px solid var(--border-soft);")}>
        {orderNeedsRefresh ? (
          <button
            type="button"
            onClick={onReapplySort}
            style={css("min-height:32px;padding:4px 10px;border:1px solid var(--accent);border-radius:2px;background:transparent;color:var(--accent);font-size:var(--text-body,14px);cursor:pointer;")}
          >
            Reapply sort
          </button>
        ) : null}
        <details
          ref={menuRef}
          onKeyDown={closeColumnMenu}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.open = false;
          }}
          style={css("position:relative;font-family:var(--font-sans);font-size:var(--text-body,14px);color:var(--text-muted);")}
        >
          <summary style={css("min-height:32px;display:inline-flex;align-items:center;padding:4px 10px;border:1px solid var(--border);border-radius:2px;cursor:pointer;list-style:none;")}>
            Columns
          </summary>
          <div style={css("position:absolute;right:0;top:40px;z-index:12;min-width:240px;max-width:min(320px,90vw);max-height:320px;overflow:auto;padding:8px;background:var(--surface-card);border:1px solid var(--border);border-radius:3px;box-shadow:var(--shadow-panel);")}>
            <div style={css("font-weight:600;padding:4px 8px 8px;")}>Visible columns</div>
            {columns.map((column) => {
              const essential = essentialFields.has(column.field);
              return (
                <label key={column.field} style={css("display:flex;align-items:center;gap:8px;min-height:32px;padding:4px 8px;cursor:pointer;")}>
                  <input
                    type="checkbox"
                    checked={essential || !hidden.has(column.field)}
                    disabled={essential}
                    onChange={() => {
                      if (!hidden.has(column.field) && sort.field === column.field && identityField && identityField !== column.field) {
                        onSort(identityField);
                      }
                      setHidden((current) => {
                        const next = new Set(current);
                        if (next.has(column.field)) next.delete(column.field);
                        else next.add(column.field);
                        return next;
                      });
                    }}
                    style={css("width:24px;height:24px;margin:0;accent-color:var(--accent);")}
                  />
                  <span>{sentenceCase(column.label)}</span>
                  {essential ? <span style={css("font-size:var(--text-meta,12px);color:var(--text-faint);")}>(identity)</span> : null}
                </label>
              );
            })}
          </div>
        </details>
      </div>
      <div
        ref={regionRef}
        role="region"
        aria-label={`${caption} table, instance ${tableInstance}`}
        tabIndex={0}
        style={css("flex:1;min-width:0;width:100%;max-width:100%;min-height:240px;overflow:auto;overscroll-behavior:contain;scroll-padding:48px;")}
      >
        <table className="dp-table" style={css("width:100%;border-collapse:separate;border-spacing:0;table-layout:auto;font-family:var(--font-sans);font-size:var(--text-body,14px);line-height:var(--line-height-body,1.5);")}>
          <caption style={css("position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;")}>
            {caption}. {rows.length} records shown. Sorted by {sentenceCase(columns.find((column) => column.field === sort.field)?.label ?? sort.field)}, {sort.direction}.
          </caption>
          <thead>
            <tr>
              {bulkEnabled ? (
                <th
                  scope="col"
                  style={css("position:sticky;top:0;left:0;z-index:5;background:var(--surface-chrome);padding:6px 8px;text-align:left;width:42px;min-width:42px;border-bottom:1px solid var(--border);")}
                >
                  <input
                    type="checkbox"
                    checked={rows.length > 0 && rows.every((row) => selected.has(rowIdentifier(row, idField)))}
                    onChange={toggleAll}
                    aria-label="Select all rows on this page"
                    style={css("width:24px;height:24px;margin:0;accent-color:var(--accent);")}
                  />
                </th>
              ) : null}
              {visibleColumns.map((column) => {
                const active = sort.field === column.field;
                const nextDirection = active && sort.direction === "ascending" ? "descending" : "ascending";
                return (
                  <th
                    key={column.field}
                    scope="col"
                    aria-sort={active ? sort.direction : "none"}
                    style={headerCell(column, numericFields.has(column.field))}
                  >
                    <button
                      type="button"
                      onClick={() => onSort(column.field)}
                      aria-label={`Sort by ${sentenceCase(column.label)}, ${nextDirection}`}
                      style={css("width:100%;min-height:40px;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border:0;background:transparent;color:inherit;font:inherit;font-weight:inherit;text-align:inherit;cursor:pointer;white-space:normal;")}
                    >
                      <span>{sentenceCase(column.label)}</span>
                      <span aria-hidden="true" style={css("font-size:var(--text-meta,12px);color:var(--accent);")}>
                        {active ? (sort.direction === "ascending" ? "\u25b2" : "\u25bc") : "\u2195"}
                      </span>
                    </button>
                  </th>
                );
              })}
              <th scope="col" style={css("position:sticky;top:0;z-index:3;padding:8px 12px;background:var(--surface-chrome);border-bottom:1px solid var(--border);font-family:var(--font-sans);font-size:var(--text-body,14px);font-weight:600;text-align:right;color:var(--text-muted);")}>
                Actions
              </th>
            </tr>
          </thead>
          <tbody>{body}</tbody>
        </table>
      </div>
    </div>
  );
}
