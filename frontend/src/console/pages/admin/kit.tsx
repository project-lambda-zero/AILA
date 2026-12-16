/** Shared chrome for the admin console pages: the window frame, a titled
 * section card, a key/value grid, Carbon query states, and a compact table. */
import {
  InlineLoading,
  InlineNotification,
  Table as CarbonTable,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@carbon/react";
import type { JSX, KeyboardEvent, ReactNode } from "react";

import { apiErrDetail } from "../../../api/parse";
import type { ModulePageProps } from "../../contract";
import { css } from "../../css";
import { ConsoleWindow } from "../../window";
import { fieldStyle, formLabel } from "../xray/actions";

export const MONO = "font-family:var(--font-mono);";
export const FAINT = "color:var(--text-faint);";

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
      <div style={css("position:absolute;inset:0;overflow:auto;padding:var(--space-4) var(--space-5);display:flex;flex-direction:column;gap:var(--space-4);font-size:12px;")}>
        {children}
      </div>
    </ConsoleWindow>
  );
}

export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <section style={css("border:1px solid var(--border);background:var(--surface-card);border-radius:4px;box-shadow:var(--bevel-raised);padding:var(--space-3) var(--space-4);display:flex;flex-direction:column;gap:var(--space-3);min-width:0;")}>
      <header style={css("display:flex;align-items:center;gap:var(--space-2);")}>
        <span style={css("width:8px;height:8px;background:var(--accent);flex:0 0 auto;")} />
        <span style={css(MONO + "font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:var(--text-primary);")}>{title}</span>
        <span style={css("flex:1;")} />
        {aside}
      </header>
      {children}
    </section>
  );
}

/** Loading / error / empty line for a query; renders nothing once data is ready. */
export function QueryState({ loading, error, empty, emptyText }: { loading: boolean; error: unknown; empty: boolean; emptyText: string }): JSX.Element | null {
  if (loading) return <InlineLoading status="active" description="Loading…" />;
  if (error) {
    return (
      <InlineNotification
        kind="error"
        lowContrast
        hideCloseButton
        title="Request failed"
        subtitle={apiErrDetail(error)}
      />
    );
  }
  if (empty) return <InlineNotification kind="info" lowContrast hideCloseButton title={emptyText} />;
  return null;
}

export function KvGrid({ rows }: { rows: readonly (readonly [label: string, value: ReactNode])[] }): JSX.Element {
  return (
    <div style={css("display:grid;grid-template-columns:150px 1fr;gap:var(--space-1) var(--space-3);font-size:13px;align-items:baseline;")}>
      {rows.map(([label, value]) => (
        <div key={label} style={css("display:contents;")}>
          <span style={css(FAINT)}>{label}</span>
          <span style={css("color:var(--text-primary);word-break:break-word;" + MONO)}>{value}</span>
        </div>
      ))}
    </div>
  );
}

export interface Column<T> {
  label: string;
  cell: (row: T) => ReactNode;
  numeric?: boolean;
}

function activateRow(event: KeyboardEvent<HTMLTableRowElement>, activate: () => void): void {
  if (event.target !== event.currentTarget) return;
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    activate();
  }
}

export function Table<T>({ rows, columns, rowKey, onRowClick, selectedKey, caption = "Admin records" }: {
  rows: readonly T[];
  columns: readonly Column<T>[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  selectedKey?: string | null;
  caption?: string;
}): JSX.Element {
  return (
    <TableContainer
      title={caption}
      role="region"
      aria-label={caption}
      tabIndex={0}
      style={{ maxWidth: "100%", minWidth: 0, overflowX: "auto" }}
    >
      <CarbonTable size="sm">
        <TableHead>
          <TableRow>
            {columns.map((column) => (
              <TableHeader
                key={column.label}
                scope="col"
                style={{ textAlign: column.numeric ? "right" : "left" }}
              >
                {column.label.length === 0
                  ? column.label
                  : `${column.label[0].toUpperCase()}${column.label.slice(1)}`}
              </TableHeader>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => {
            const key = rowKey(row);
            const selected = selectedKey != null && selectedKey === key;
            const activate = onRowClick ? () => onRowClick(row) : undefined;
            return (
              <TableRow
                key={key}
                isSelected={selected}
                aria-selected={activate ? selected : undefined}
                tabIndex={activate ? 0 : undefined}
                onClick={activate}
                onKeyDown={activate ? (event) => activateRow(event, activate) : undefined}
                style={activate ? { cursor: "pointer" } : undefined}
              >
                {columns.map((column) => (
                  <TableCell
                    key={column.label}
                    style={{
                      overflowWrap: "anywhere",
                      textAlign: column.numeric ? "right" : "left",
                    }}
                  >
                    {column.cell(row)}
                  </TableCell>
                ))}
              </TableRow>
            );
          })}
        </TableBody>
      </CarbonTable>
    </TableContainer>
  );
}

/** Labelled form control: caption above the field. */
export function Field({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <label style={css("display:flex;flex-direction:column;gap:var(--space-1);min-width:0;")}>
      <span style={formLabel}>{label}</span>
      {children}
    </label>
  );
}

/** Submit button for the lookup forms; matches the shared action-row field sizing. */
export function SubmitButton({ label, disabled, pending = false }: { label: string; disabled: boolean; pending?: boolean }): JSX.Element {
  return (
    <button
      type="submit"
      disabled={disabled || pending}
      style={{ ...fieldStyle, cursor: disabled || pending ? "default" : "pointer", color: "var(--accent)", opacity: disabled || pending ? 0.45 : 1 }}
    >
      {pending ? `${label}…` : label}
    </button>
  );
}

export function fmtTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}
