/** Shared chrome for the admin console pages. AdminWindow deliberately stays
 * a ConsoleWindow composition so admin pages retain the console geometry. */
import type { JSX, ReactNode } from "react";

import { useIsGodTierAdmin } from "../../../api/admin";
import { apiErrDetail } from "../../../api/parse";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field as UiField, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import {
  Table as UiTable,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "cn";
import type { ModulePageProps } from "../../contract";
import { ConsoleWindow } from "../../window";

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
      <div className="absolute inset-0 flex flex-col gap-4 overflow-auto bg-background p-4 text-xs text-foreground md:p-5">
        {children}
      </div>
    </ConsoleWindow>
  );
}

/** Registry-level authorization for platform-wide pages. Restricted users get
 * a truthful access state without mounting the page, its queries, or any
 * disabled form/wizard controls. Backend authorization remains authoritative. */
export function GodTierAdminGate({ page, children }: { page: ModulePageProps; children: ReactNode }): JSX.Element {
  const isGodTierAdmin = useIsGodTierAdmin();
  if (isGodTierAdmin) return <>{children}</>;
  return (
    <AdminWindow page={page}>
      <Alert variant="destructive">
        <AlertTitle>Platform administrator access required</AlertTitle>
        <AlertDescription>
          This page is available only to platform administrators with no team scope.
        </AlertDescription>
      </Alert>
    </AdminWindow>
  );
}

export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <section className="min-w-0">
      <Card className="min-w-0 gap-3 rounded-md py-3">
        <CardHeader className="flex flex-row items-center gap-2 px-4">
          <span className="size-2 shrink-0 bg-primary" aria-hidden="true" />
          <CardTitle className="font-mono text-xs tracking-[0.14em] uppercase">{title}</CardTitle>
          <span className="flex-1" />
          {aside}
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-3 px-4">{children}</CardContent>
      </Card>
    </section>
  );
}

/** Loading / error / empty line for a query; renders nothing once data is ready. */
export function QueryState({ loading, error, empty, emptyText, onRetry }: { loading: boolean; error: unknown; empty: boolean; emptyText: string; onRetry?: () => void }): JSX.Element | null {
  if (loading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground" aria-busy="true">
        <Spinner />
        <span>Loading…</span>
      </div>
    );
  }
  if (error) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Request failed</AlertTitle>
        <AlertDescription>{apiErrDetail(error)}</AlertDescription>
        {onRetry ? <AlertAction><Button type="button" variant="outline" size="sm" onClick={onRetry}>Retry request</Button></AlertAction> : null}
      </Alert>
    );
  }
  if (empty) {
    return (
      <Empty className="min-h-24 border-border p-4" role="status">
        <EmptyHeader><EmptyTitle>{emptyText}</EmptyTitle></EmptyHeader>
      </Empty>
    );
  }
  return null;
}

export function KvGrid({ rows }: { rows: readonly (readonly [label: string, value: ReactNode])[] }): JSX.Element {
  return (
    <dl className="grid grid-cols-[150px_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="m-0 break-words font-mono text-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export interface Column<T> {
  label: string;
  cell: (row: T) => ReactNode;
  numeric?: boolean;
}

export function Table<T>({ rows, columns, rowKey, onRowClick, selectedKey, rowActionLabel, caption = "Admin records" }: {
  rows: readonly T[];
  columns: readonly Column<T>[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  selectedKey?: string | null;
  rowActionLabel?: (row: T) => string;
  caption?: string;
}): JSX.Element {
  return (
    <div role="region" aria-label={caption} tabIndex={0} className="min-w-0 max-w-full overflow-x-auto rounded-md border border-border">
      <UiTable>
        <TableCaption className="mb-2 mt-0 text-left">{caption}</TableCaption>
        <TableHeader>
          <TableRow>
            {columns.map((column) => (
              <TableHead key={column.label} scope="col" className={cn(column.numeric && "text-right")}>
                {column.label.length === 0
                  ? column.label
                  : `${column.label[0].toUpperCase()}${column.label.slice(1)}`}
              </TableHead>
            ))}
            {onRowClick ? <TableHead scope="col">Actions</TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const key = rowKey(row);
            const selected = selectedKey != null && selectedKey === key;
            const activate = onRowClick ? () => onRowClick(row) : undefined;
            return (
              <TableRow
                key={key}
                data-state={selected ? "selected" : undefined}
              >
                {columns.map((column) => (
                  <TableCell key={column.label} className={cn("whitespace-normal [overflow-wrap:anywhere]", column.numeric && "text-right")}>
                    {column.cell(row)}
                  </TableCell>
                ))}
                {activate ? (
                  <TableCell>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={rowActionLabel?.(row) ?? `View ${key}`}
                      aria-pressed={selected}
                      onClick={activate}
                    >
                      View
                    </Button>
                  </TableCell>
                ) : null}
              </TableRow>
            );
          })}
        </TableBody>
      </UiTable>
    </div>
  );
}

/** Labelled form control: caption above the field. */
export function Field({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <UiField className="min-w-0 gap-1">
      <FieldLabel className="flex-col items-stretch gap-1 text-xs font-medium text-muted-foreground">
        <span>{label}</span>
        {children}
      </FieldLabel>
    </UiField>
  );
}

/** Submit button for the lookup forms; matches the shared action-row field sizing. */
export function SubmitButton({ label, disabled, pending = false }: { label: string; disabled: boolean; pending?: boolean }): JSX.Element {
  return (
    <Button type="submit" disabled={disabled || pending}>
      {pending ? <Spinner aria-hidden="true" /> : null}
      {pending ? `${label}…` : label}
    </Button>
  );
}

export function fmtTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}
