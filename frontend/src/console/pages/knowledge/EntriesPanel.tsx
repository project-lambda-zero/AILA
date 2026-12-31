/** The knowledge ENTRIES BROWSER panel: GET /platform/knowledge/entries
 * (paged) with namespace/source/content filters, operator-note quick chips,
 * and the in-panel entry detail. */

import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FormEvent, JSX, KeyboardEvent } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useKnowledgeEntries } from "../../../api/knowledge";
import type { KnowledgeEntry } from "../../../api/knowledge";
import StructuredValue from "../StructuredValue";
import { ContentBody, ellipsize, fmtInt } from "./helpers";

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;

interface EntriesFilters {
  namespace: string;
  source_type: string;
  q: string;
}

function activateEntryRow(event: KeyboardEvent<HTMLTableRowElement>, activate: () => void): void {
  if (event.target !== event.currentTarget) return;
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    activate();
  }
}

export function EntriesPanel(): JSX.Element {
  const [filters, setFilters] = useState<EntriesFilters>({ namespace: "", source_type: "", q: "" });
  const [applied, setApplied] = useState<EntriesFilters>({ namespace: "", source_type: "", q: "" });
  const [offset, setOffset] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [sel, setSel] = useState<KnowledgeEntry | null>(null);
  const rowRefs = useRef(new Map<string, HTMLTableRowElement>());
  const entriesRegionRef = useRef<HTMLDivElement>(null);
  const restoreFocusIdRef = useRef<string | null>(null);

  const q = useKnowledgeEntries({
    namespace: applied.namespace || undefined,
    source_type: applied.source_type || undefined,
    q: applied.q || undefined,
    limit: pageSize,
    offset,
  });

  useEffect(() => {
    if (sel !== null || restoreFocusIdRef.current === null) return;
    const selectedId = restoreFocusIdRef.current;
    const target =
      rowRefs.current.get(selectedId) ??
      rowRefs.current.values().next().value ??
      entriesRegionRef.current;
    if (!target) return;
    restoreFocusIdRef.current = null;
    target.focus({ preventScroll: true });
  }, [q.data, sel]);

  const applyFilters = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    setApplied({ ...filters });
    setOffset(0);
    setSel(null);
  };

  const clearFilters = (): void => {
    setFilters({ namespace: "", source_type: "", q: "" });
    setApplied({ namespace: "", source_type: "", q: "" });
    setOffset(0);
    setSel(null);
  };

  const items = q.data?.items ?? [];
  const total = q.data?.total ?? 0;
  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = offset + items.length;
  const page = Math.floor(offset / pageSize) + 1;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const rangeText = `${pageStart}–${pageEnd} of ${fmtInt(total)}`;

  return (
    <section className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground">
      <header className="flex h-8 flex-none items-center gap-2 border-b border-border bg-muted/50 px-3 text-xs uppercase tracking-[0.14em] text-muted-foreground">
        <span className="size-2 rounded-sm bg-primary" />
        <span className="text-foreground">entries</span>
        <span className="flex-1" />
        <span className="normal-case tracking-[0.04em]">
          {q.isPending && !q.data ? "Loading…" : q.isError && !q.data ? "Entries unavailable" : total === 0 ? "0 entries" : rangeText}
        </span>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs uppercase tracking-[0.12em] text-muted-foreground">operator notes</span>
          {[
            { label: "vr", ns: "vr.operator_note." },
            { label: "malware", ns: "malware.operator_note." },
          ].map((quickFilter) => {
            const active = applied.namespace === `${quickFilter.ns}*`;
            return (
              <Button
                key={quickFilter.ns}
                type="button"
                size="sm"
                variant={active ? "default" : "outline"}
                aria-pressed={active}
                onClick={() => {
                  const next = { namespace: `${quickFilter.ns}*`, source_type: "", q: "" };
                  setFilters(next);
                  setApplied(next);
                  setOffset(0);
                  setSel(null);
                }}
              >
                {quickFilter.label}
              </Button>
            );
          })}
        </div>
        <form onSubmit={applyFilters} className="grid grid-cols-[1fr_1fr_2fr_auto_auto] items-end gap-2">
          <Field>
            <FieldLabel htmlFor="knowledge-entry-namespace">namespace</FieldLabel>
            <Input
              id="knowledge-entry-namespace"
              value={filters.namespace}
              onChange={(event) => setFilters((current) => ({ ...current, namespace: event.target.value }))}
              placeholder="exact or prefix"
              autoComplete="off"
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="knowledge-entry-source">source type</FieldLabel>
            <Input
              id="knowledge-entry-source"
              value={filters.source_type}
              onChange={(event) => setFilters((current) => ({ ...current, source_type: event.target.value }))}
              autoComplete="off"
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="knowledge-entry-query">content search</FieldLabel>
            <Input
              id="knowledge-entry-query"
              value={filters.q}
              onChange={(event) => setFilters((current) => ({ ...current, q: event.target.value }))}
              placeholder="substring / tsquery"
              autoComplete="off"
            />
          </Field>
          <Button type="submit">apply</Button>
          <Button type="button" variant="outline" onClick={clearFilters}>reset</Button>
        </form>

        <div
          ref={entriesRegionRef}
          role="region"
          aria-label="Knowledge entries"
          tabIndex={0}
          className="min-h-0 flex-1 overflow-auto rounded-md border border-border"
        >
          {q.isPending && !q.data ? (
            <div className="flex h-full items-center justify-center gap-2 p-5 text-muted-foreground" role="status">
              <Spinner aria-hidden="true" /> <span>Loading entries…</span>
            </div>
          ) : q.isError ? (
            <div className="flex flex-col items-start gap-2 p-3">
              <Alert variant="destructive">
                <AlertTitle>Could not load knowledge entries</AlertTitle>
                <AlertDescription>
                  /platform/knowledge/entries — {q.error instanceof Error ? q.error.message : "request failed"}
                </AlertDescription>
              </Alert>
              <Button variant="outline" size="sm" onClick={() => void q.refetch()}>Retry</Button>
            </div>
          ) : items.length === 0 ? (
            <Empty><EmptyHeader><EmptyTitle>No entries match these filters.</EmptyTitle></EmptyHeader></Empty>
          ) : (
            <div className="max-w-full min-w-0 overflow-x-auto">
              <Table aria-label="Knowledge entries">
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">Namespace</TableHead>
                    <TableHead scope="col">Source</TableHead>
                    <TableHead scope="col">Model</TableHead>
                    <TableHead scope="col">Content</TableHead>
                    <TableHead scope="col">Created</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((row) => {
                    const active = sel?.id === row.id;
                    const activate = () => setSel((current) => (current?.id === row.id ? null : row));
                    return (
                      <TableRow
                        key={row.id}
                        ref={(node) => {
                          if (node) rowRefs.current.set(row.id, node);
                          else rowRefs.current.delete(row.id);
                        }}
                        data-state={active ? "selected" : undefined}
                        aria-selected={active}
                        tabIndex={0}
                        onClick={activate}
                        onKeyDown={(event) => activateEntryRow(event, activate)}
                        className="cursor-pointer"
                      >
                        <TableCell title={row.namespace}>{row.namespace || "—"}</TableCell>
                        <TableCell>{row.source_type ?? "—"}</TableCell>
                        <TableCell title={row.model_id ?? undefined}>{row.model_id ?? "—"}</TableCell>
                        <TableCell>{ellipsize(row.content ?? "", 140)}</TableCell>
                        <TableCell>{row.created_at ?? "—"}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </div>

        {q.data ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs text-muted-foreground">{rangeText}</span>
              <Select
                value={String(pageSize)}
                onValueChange={(value) => {
                  setPageSize(Number(value));
                  setOffset(0);
                  setSel(null);
                }}
              >
                <SelectTrigger aria-label="Rows per page" className="w-28"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PAGE_SIZE_OPTIONS.map((size) => <SelectItem key={size} value={String(size)}>{size} rows</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <Pagination className="mx-0 w-auto" aria-label="Knowledge entries pagination">
              <PaginationContent>
                <PaginationItem>
                  <PaginationPrevious
                    href="#"
                    aria-disabled={page <= 1}
                    tabIndex={page <= 1 ? -1 : undefined}
                    onClick={(event) => {
                      event.preventDefault();
                      if (page > 1) setOffset((page - 2) * pageSize);
                    }}
                  />
                </PaginationItem>
                <PaginationItem>
                  <PaginationLink href="#" isActive aria-label={`Page ${page}`} onClick={(event) => event.preventDefault()}>
                    {page}
                  </PaginationLink>
                </PaginationItem>
                <PaginationItem>
                  <PaginationNext
                    href="#"
                    aria-disabled={page >= totalPages}
                    tabIndex={page >= totalPages ? -1 : undefined}
                    onClick={(event) => {
                      event.preventDefault();
                      if (page < totalPages) setOffset(page * pageSize);
                    }}
                  />
                </PaginationItem>
              </PaginationContent>
            </Pagination>
          </div>
        ) : null}

        {sel ? (
          <EntryDetail
            entry={sel}
            onClose={() => {
              restoreFocusIdRef.current = sel.id;
              setSel(null);
            }}
          />
        ) : null}
      </div>
    </section>
  );
}

function EntryDetail({ entry, onClose }: { entry: KnowledgeEntry; onClose: () => void }): JSX.Element {
  return (
    <section className="flex max-h-[360px] flex-none flex-col overflow-hidden rounded-md border border-border bg-card">
      <header className="flex h-8 flex-none items-center gap-2 border-b border-border bg-muted/50 px-3 text-xs uppercase tracking-[0.14em] text-muted-foreground">
        <span className="size-2 rounded-sm bg-primary" />
        <span className="text-foreground">entry detail</span>
        <span className="flex-1" />
        <span className="font-mono normal-case tracking-[0.04em]">{entry.id}</span>
        <Button type="button" variant="ghost" size="icon-sm" onClick={onClose} aria-label="close detail" title="close detail">
          <X aria-hidden="true" />
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-3">
        <dl className="grid grid-cols-[minmax(120px,140px)_1fr] content-start gap-x-3 gap-y-1.5 font-mono text-[13px]">
          <dt className="text-xs uppercase text-muted-foreground">namespace</dt>
          <dd className="min-w-0 break-words"><Badge variant="secondary">{entry.namespace || "—"}</Badge></dd>
          <dt className="text-xs uppercase text-muted-foreground">source type</dt>
          <dd className="min-w-0 break-words">{entry.source_type ? <Badge>{entry.source_type}</Badge> : "—"}</dd>
          <dt className="text-xs uppercase text-muted-foreground">model</dt>
          <dd className="min-w-0 break-words">{entry.model_id ? <Badge variant="outline">{entry.model_id}</Badge> : "—"}</dd>
          <dt className="text-xs uppercase text-muted-foreground">created</dt>
          <dd className="min-w-0 break-words">{entry.created_at ?? "—"}</dd>
          <dt className="text-xs uppercase text-muted-foreground">content</dt>
          <dd className="min-w-0 break-words"><ContentBody text={entry.content ?? ""} /></dd>
          <dt className="text-xs uppercase text-muted-foreground">metadata</dt>
          <dd className="min-w-0 break-words"><StructuredValue value={entry.entry_metadata ?? null} /></dd>
        </dl>
      </div>
    </section>
  );
}
