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
import { isValidElement, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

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
    <Card
      size="sm"
      className={`forensics-panel gap-0 py-0${focused ? " is-focused" : ""}`}
      style={style}
    >
      <CardHeader className="forensics-panel-title">
        <span className="forensics-panel-dot" aria-hidden="true" />
        <CardTitle className="forensics-panel-title-text">{title}</CardTitle>
        {tag ? <Badge variant="outline" className="forensics-panel-tag h-5 font-mono font-normal">{tag}</Badge> : null}
        <span className="forensics-panel-spacer" />
        {right ? <div className="flex min-w-0 flex-wrap items-center gap-2">{right}</div> : null}
      </CardHeader>
      <div className="forensics-panel-hatch" aria-hidden="true" />
      <CardContent className="forensics-panel-body p-0">{children}</CardContent>
    </Card>
  );
}

/* --- button primitives ------------------------------------------------- */

type ControlTone = "accent" | "danger" | "warn" | "muted";

function controlVariant(tone: ControlTone | undefined): "default" | "destructive" | "outline" {
  if (tone === "danger") return "destructive";
  if (tone === "accent") return "default";
  return "outline";
}

function controlClassName(tone: ControlTone | undefined): string {
  return `font-mono text-xs uppercase tracking-wide${tone === "warn" ? " border-[var(--status-warn)] text-[var(--status-warn)]" : ""}`;
}

export function CtlBtn({
  label,
  title,
  ariaLabel,
  buttonRef,
  onClick,
  tone,
  disabled,
  pressed,
  expanded,
  controls,
}: {
  label: ReactNode;
  title?: string;
  ariaLabel?: string;
  buttonRef?: RefObject<HTMLButtonElement | null>;
  onClick: () => void;
  tone?: ControlTone;
  disabled?: boolean;
  pressed?: boolean;
  expanded?: boolean;
  controls?: string;
}): JSX.Element {
  return (
    <Button
      ref={buttonRef}
      type="button"
      variant={controlVariant(tone)}
      className={controlClassName(tone)}
      title={title}
      aria-label={ariaLabel}
      aria-pressed={pressed}
      aria-expanded={expanded}
      aria-controls={controls}
      disabled={disabled}
      onClick={disabled ? undefined : onClick}
    >
      {label}
    </Button>
  );
}

/** Small square icon-button for footer/window controls (matches DataPage). */
export function IconBtn({ label, title, onClick }: { label: ReactNode; title: string; onClick: () => void }): JSX.Element {
  return (
    <Button type="button" variant="outline" size="icon" title={title} aria-label={title} onClick={onClick}>
      {label}
    </Button>
  );
}

/** Destructive and irreversible actions share one accessible confirmation
 * dialog. The description is the exact record-specific operation schema. */
export function ConfirmBtn({
  label,
  title,
  ariaLabel,
  tone = "danger",
  disabled,
  description,
  confirmLabel,
  onConfirm,
}: {
  label: string;
  title?: string;
  ariaLabel?: string;
  tone?: ControlTone;
  disabled?: boolean;
  description: string;
  confirmLabel?: string;
  onConfirm: () => void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger
        render={<Button variant={controlVariant(tone)} />}
        className={controlClassName(tone)}
        title={title}
        aria-label={ariaLabel}
        disabled={disabled}
      >
        {label}
      </AlertDialogTrigger>
      <AlertDialogContent aria-modal="true" initialFocus={cancelRef}>
        <AlertDialogHeader>
          <AlertDialogTitle>Confirm {label}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancelRef}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant={tone === "danger" ? "destructive" : "default"}
            onClick={() => {
              onConfirm();
              setOpen(false);
            }}
          >
            {confirmLabel ?? `Confirm ${label}`}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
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

const SUBTABLE_ROW_LIMIT = 250;
const SUBTABLE_COLUMN_LIMIT = 8;

function isNestedRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !isValidElement(value);
}

/** A compact stock table for nested lists. Mixed lists expose scalar
 * members through an explicit value column instead of blank object fields. */
export function SubTable({ rows }: { rows: unknown[] }): JSX.Element {
  const { allColumns, columns } = useMemo(() => {
    const keys = new Set<string>();
    for (const row of rows) {
      if (isNestedRecord(row)) for (const key of Object.keys(row)) keys.add(key);
    }
    const hasScalarMembers = rows.some((row) => !isNestedRecord(row));
    const discovered = hasScalarMembers
      ? ["value", ...Array.from(keys).filter((key) => key !== "value")]
      : Array.from(keys);
    return { allColumns: discovered, columns: discovered.slice(0, SUBTABLE_COLUMN_LIMIT) };
  }, [rows]);
  const numericColumns = useMemo(() => new Set(columns.filter((column) => {
    const values = rows.slice(0, SUBTABLE_ROW_LIMIT).map((row) => {
      if (isNestedRecord(row)) return row[column];
      return column === "value" ? row : undefined;
    }).filter((value) => value !== null && value !== undefined && value !== "");
    return values.length > 0 && values.every((value) =>
      typeof value === "number" ? Number.isFinite(value) : typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)),
    );
  })), [columns, rows]);
  if (rows.length === 0) return <span className="forensics-missing">Not recorded</span>;
  if (columns.length === 0) return <span className="forensics-missing">No fields</span>;

  const visibleRows = rows.slice(0, SUBTABLE_ROW_LIMIT);
  const omittedRows = rows.length - visibleRows.length;
  const omittedColumns = allColumns.length - columns.length;
  const truncation = [
    omittedRows > 0
      ? `Showing ${visibleRows.length} of ${rows.length} rows; ${omittedRows} row${omittedRows === 1 ? "" : "s"} omitted.`
      : null,
    omittedColumns > 0
      ? `Showing ${columns.length} of ${allColumns.length} columns; ${omittedColumns} column${omittedColumns === 1 ? "" : "s"} omitted.`
      : null,
  ].filter((message): message is string => message !== null).join(" ");

  return (
    <>
      {truncation ? (
        <Alert className="forensics-table-truncation mb-2" role="status" aria-live="polite">
          <AlertTitle>Nested records truncated</AlertTitle>
          <AlertDescription>{truncation}</AlertDescription>
        </Alert>
      ) : null}
      <div
        className="data-table-scroll forensics-subtable max-w-full min-w-0 overflow-auto rounded-md border border-border"
        role="region"
        aria-label="Nested record table"
        tabIndex={0}
      >
        <Table className="w-full text-[13px]" aria-label="Nested records">
          <TableHeader>
            <TableRow>
              {columns.map((column) => (
                <TableHead
                  key={column}
                  scope="col"
                  className={numericColumns.has(column) ? "forensics-table-numeric" : undefined}
                >
                  {column ? column[0].toUpperCase() + column.slice(1) : column}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleRows.map((member, index) => (
              <TableRow key={index}>
                {columns.map((column) => {
                  const cell = isNestedRecord(member)
                    ? member[column]
                    : column === "value" ? member : undefined;
                  const complex = cell !== null && typeof cell === "object" && !isValidElement(cell);
                  return (
                    <TableCell
                      key={column}
                      className={`${complex ? "is-complex" : "is-scalar"}${numericColumns.has(column) ? " forensics-table-numeric" : ""}`}
                    >
                      {complex ? <StructuredValue value={cell} /> : renderValue(cell)}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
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
  const keys = Object.keys(data);
  if (keys.length === 0) return <span className="forensics-missing">{"{}"}</span>;
  return (
    <Accordion
      className="forensics-dict"
      defaultValue={initialOpen ? ["records"] : []}
    >
      <AccordionItem value="records" className="border-0">
        <AccordionTrigger className="forensics-dict-toggle">
          <span>
            {keys.length} key{keys.length === 1 ? "" : "s"}
          </span>
          <span className="forensics-dict-keys">
            {keys.slice(0, 5).join(", ")}{keys.length > 5 ? "…" : ""}
          </span>
        </AccordionTrigger>
        <AccordionContent className="forensics-dict-grid">
          {keys.map((key) => (
            <span key={key} className="forensics-kv-entry">
              <span className="forensics-kv-label">{key}</span>
              <span className="forensics-kv-value">{renderValue(data[key])}</span>
            </span>
          ))}
        </AccordionContent>
      </AccordionItem>
    </Accordion>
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
  caption = "Loaded record table",
  className,
  sortable = true,
}: {
  rows: R[];
  columns: TableColumn<R>[];
  onSelect?: (row: R) => void;
  selectedId?: string | null;
  rowActions?: (row: R) => ReactNode;
  idOf?: (row: R) => string;
  empty?: string;
  caption?: string;
  className?: string;
  sortable?: boolean;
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

  if (rows.length === 0) return (
    <Empty className="forensics-empty-note border-0">
      <EmptyHeader>
        <EmptyTitle>{empty ?? "no records."}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
  return (
    <div
      className={`data-table-scroll forensics-table max-w-full min-w-0 overflow-auto${className ? ` ${className}` : ""}`}
      role="region"
      aria-label={caption}
      tabIndex={0}
    >
      <Table role={onSelect ? "grid" : undefined} aria-label={caption} className="w-full text-[13px]">
        <colgroup>
          {columns.map((column) => (
            <col key={column.field} style={column.width ? { width: column.width } : undefined} />
          ))}
          {rowActions ? <col /> : null}
        </colgroup>
        <TableHeader>
          <TableRow>
            {columns.map((column) => {
              const direction = sort?.field === column.field ? sort.direction : null;
              const label = column.label ? column.label[0].toUpperCase() + column.label.slice(1) : column.label;
              const sortTitle = direction === "ascending" ? "Sort descending" : direction === "descending" ? "Clear sort" : "Sort ascending";
              return (
                <TableHead
                  key={column.field}
                  scope="col"
                  className={column.numeric ? "forensics-table-numeric" : undefined}
                  aria-sort={sortable ? direction ?? "none" : undefined}
                >
                  {sortable ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className={`h-8 px-0 font-semibold hover:bg-transparent${column.numeric ? " w-full justify-end" : ""}`}
                      aria-label={`Sort by ${label}`}
                      title={sortTitle}
                      onClick={() => setSort((current) => {
                        if (!current || current.field !== column.field) return { field: column.field, direction: "ascending" };
                        return current.direction === "ascending" ? { field: column.field, direction: "descending" } : null;
                      })}
                    >
                      {label}
                      {direction === "ascending" ? <ArrowUp aria-hidden="true" /> : direction === "descending" ? <ArrowDown aria-hidden="true" /> : null}
                    </Button>
                  ) : label}
                </TableHead>
              );
            })}
            {rowActions ? (
              <TableHead scope="col" className="forensics-table-actions-heading">
                Actions
              </TableHead>
            ) : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {orderedRows.map(({ row, rowId, sourceIndex }) => {
            const active = selectedId != null && selectedId === rowId;
            return (
              <TableRow
                key={`${rowId}:${sourceIndex}`}
                className={`${active ? "is-active bg-primary/10" : ""}${onSelect ? " is-selectable cursor-pointer" : ""}`.trim() || undefined}
                data-row-id={rowId}
                data-state={onSelect && active ? "selected" : undefined}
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
                {columns.map((column) => (
                  <TableCell
                    key={column.field}
                    role={onSelect ? "gridcell" : undefined}
                    data-numeric={column.numeric || undefined}
                    className={`forensics-table-cell${column.numeric ? " forensics-table-numeric" : ""}`}
                  >
                    {column.render ? column.render(row) : primText(row[column.field])}
                  </TableCell>
                ))}
                {rowActions ? (
                  <TableCell
                    role={onSelect ? "gridcell" : undefined}
                    className="forensics-table-actions"
                    onClick={(event) => event.stopPropagation()}
                  >
                    {rowActions(row)}
                  </TableCell>
                ) : null}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
