/**
 * `admin:cost` detail segment (req 47): filterable, paginated LLM interaction
 * log with a per-run drill-in side panel. The draft filter state is local so
 * an operator can compose several filter changes before applying; the applied
 * `props.filters` drives the actual `/admin/llm-log` fetch (and resets
 * pagination on identity change). A module `<select>` is populated from a
 * bounded discovery fetch (200 recent rows) and, on pick, expands to the
 * exact task_type list that module owns, so filtering stays server-side.
 */
import { X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { JSX, KeyboardEvent } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

import type { LlmLogEntry, LlmLogQuery } from "../../../api/cost";
import { useLlmLog, useRunBreakdown } from "../../../api/cost";
import {
  apiErrMessage,
  EMPTY_DETAIL_FILTERS,
  fmtInt,
  fmtUsd,
  formatPricingExclusions,
  moduleOf,
} from "./kit";
import type { CostDetailProps, DetailFilters } from "./kit";

const PAGE_LIMIT = 50;

interface ModuleDiscovery {
  modules: string[];
  taskTypesByModule: Record<string, string[]>;
}

function splitCommaOr(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function localDayBoundary(date: string, daysAfter: number = 0): string | undefined {
  if (!date) return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return undefined;
  const [, year, month, day] = match;
  return new Date(Number(year), Number(month) - 1, Number(day) + daysAfter).toISOString();
}

function buildQuery(f: DetailFilters, offset: number): LlmLogQuery {
  const model = splitCommaOr(f.model);
  const status = splitCommaOr(f.status);
  return {
    limit: PAGE_LIMIT,
    offset,
    model: model.length ? model : undefined,
    task_type: f.taskType.length ? f.taskType : undefined,
    status: status.length ? status : undefined,
    user_id: f.userId || undefined,
    timestamp_since: localDayBoundary(f.since),
    timestamp_until: localDayBoundary(f.until, 1),
    cost_usd_min: f.costMin || undefined,
    cost_usd_max: f.costMax || undefined,
  };
}

function truncRun(runId: string): string {
  if (runId.length <= 12) return runId;
  return `${runId.slice(0, 8)}\u2026${runId.slice(-4)}`;
}

export default function CostDetail(props: CostDetailProps): JSX.Element {
  const { filters, onFilters } = props;

  const [draft, setDraft] = useState<DetailFilters>(filters);
  const [offset, setOffset] = useState<number>(0);
  const [selectedRun, setSelectedRun] = useState<string | null>(null);
  const [moduleSel, setModuleSel] = useState<string>("");
  const [rangeErrors, setRangeErrors] = useState<{ since?: string; until?: string; costMin?: string; costMax?: string }>({});
  const sinceRef = useRef<HTMLInputElement>(null);
  const costMinRef = useRef<HTMLInputElement>(null);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "local time";

  useEffect(() => {
    setDraft(filters);
    setRangeErrors({});
    setOffset(0);
  }, [filters]);

  const disc = useLlmLog({ limit: 200 });
  const discovery = useMemo<ModuleDiscovery>(() => {
    const items = disc.data?.items ?? [];
    const byMod: Record<string, Set<string>> = {};
    for (const it of items) {
      const mod = moduleOf(it.task_type);
      if (!byMod[mod]) byMod[mod] = new Set();
      byMod[mod].add(it.task_type);
    }
    const modules = Object.keys(byMod).sort();
    const taskTypesByModule: Record<string, string[]> = {};
    for (const m of modules) {
      taskTypesByModule[m] = Array.from(byMod[m]).sort();
    }
    return { modules, taskTypesByModule };
  }, [disc.data]);

  const effective = useMemo(() => buildQuery(filters, offset), [filters, offset]);
  const log = useLlmLog(effective);
  const breakdown = useRunBreakdown(selectedRun);

  const total = log.data?.total ?? 0;
  const items: LlmLogEntry[] = log.data?.items ?? [];
  const totalCost = log.data?.total_cost_usd ?? 0;
  const knownLegacyCost = log.data?.known_legacy_cost_usd ?? 0;
  const knownCost = log.data?.known_cost_usd ?? 0;
  const unpricedCount = log.data?.unpriced_count ?? 0;
  const unknownPricingCount = log.data?.unknown_pricing_count ?? 0;
  const unpricedTotalText = unpricedCount > 0 ? ` · ${fmtInt(unpricedCount)} unpriced` : "";
  const unknownPricingTotalText = unknownPricingCount > 0 ? ` · ${fmtInt(unknownPricingCount)} unknown pricing` : "";
  const legacyTotalText = knownLegacyCost > 0 ? ` · recorded legacy ${fmtUsd(knownLegacyCost)}` : "";
  const runPricingExclusions = formatPricingExclusions(
    breakdown.data?.unpriced_count ?? 0,
    breakdown.data?.unknown_pricing_count ?? 0,
  );

  const page = Math.floor(offset / PAGE_LIMIT) + 1;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT));
  const rangeStart = total === 0 ? 0 : offset + 1;
  const rangeEnd = offset + items.length;
  const pageSummary = `${rangeStart}–${rangeEnd} of ${fmtInt(total)} · known ${fmtUsd(knownCost)} · configured ${fmtUsd(totalCost)}${legacyTotalText}${unpricedTotalText}${unknownPricingTotalText}`;

  const applyFilters = (): void => {
    const errors: typeof rangeErrors = {};
    if (draft.since && draft.until && draft.since > draft.until) {
      const message = "Start date must be on or before the end date.";
      errors.since = message;
      errors.until = message;
    }
    if (draft.costMin !== "" && draft.costMax !== "" && Number(draft.costMin) > Number(draft.costMax)) {
      const message = "Minimum cost must be less than or equal to maximum cost.";
      errors.costMin = message;
      errors.costMax = message;
    }
    setRangeErrors(errors);
    if (errors.since) {
      sinceRef.current?.focus();
      return;
    }
    if (errors.costMin) {
      costMinRef.current?.focus();
      return;
    }
    onFilters(draft);
  };

  const clearRangeErrors = (): void => setRangeErrors({});

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <section className="flex flex-none flex-col overflow-hidden rounded-lg border border-border bg-card">
        <header className="flex h-8 items-center gap-2 border-b border-border bg-muted/50 px-3 text-xs uppercase tracking-[0.14em] text-muted-foreground">
          <span className="size-2 rounded-sm bg-primary" />
          <span>filters</span>
        </header>
        <div className="p-3">
          <div className="grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-x-3 gap-y-2">
            <Field>
              <FieldLabel htmlFor="cost-filter-model">model</FieldLabel>
              <Input id="cost-filter-model" placeholder="claude-*, gpt-4o (comma OR)" value={draft.model}
                onChange={(event) => setDraft({ ...draft, model: event.target.value })} />
              <FieldDescription>Comma-separated model IDs. * matches any characters; use \* for a literal asterisk.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="cost-filter-task-type">task_type</FieldLabel>
              <Input id="cost-filter-task-type" placeholder="task_type list (comma OR)" value={draft.taskType.join(", ")}
                onChange={(event) => setDraft({ ...draft, taskType: splitCommaOr(event.target.value) })} />
            </Field>
            <Field>
              <FieldLabel htmlFor="cost-filter-module">module</FieldLabel>
              <Select
                value={moduleSel}
                onValueChange={(value) => {
                  const selected = value ?? "";
                  setModuleSel(selected);
                  if (selected && discovery.taskTypesByModule[selected]) {
                    setDraft({ ...draft, taskType: discovery.taskTypesByModule[selected] });
                  }
                }}
              >
                <SelectTrigger id="cost-filter-module" className="w-full" aria-label="module">
                  <SelectValue placeholder="— module —" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="">— module —</SelectItem>
                  {discovery.modules.map((module) => <SelectItem key={module} value={module}>{module}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="cost-filter-user">user</FieldLabel>
              <Input id="cost-filter-user" placeholder="user_id" value={draft.userId}
                onChange={(event) => setDraft({ ...draft, userId: event.target.value })} />
            </Field>
            <Field>
              <FieldLabel htmlFor="cost-filter-status">status</FieldLabel>
              <Input id="cost-filter-status" placeholder="ok, error (comma OR)" value={draft.status}
                onChange={(event) => setDraft({ ...draft, status: event.target.value })} />
            </Field>
            <Field>
              <FieldLabel htmlFor="cost-filter-since">since</FieldLabel>
              <Input ref={sinceRef} id="cost-filter-since" type="date" value={draft.since} aria-invalid={Boolean(rangeErrors.since)} aria-describedby={rangeErrors.since ? "cost-filter-since-error" : undefined}
                onChange={(event) => { setDraft({ ...draft, since: event.target.value }); clearRangeErrors(); }} />
              {rangeErrors.since ? <p id="cost-filter-since-error" className="text-xs text-destructive" role="alert">{rangeErrors.since}</p> : null}
            </Field>
            <Field>
              <FieldLabel htmlFor="cost-filter-until">until</FieldLabel>
              <Input id="cost-filter-until" type="date" value={draft.until} aria-invalid={Boolean(rangeErrors.until)} aria-describedby={rangeErrors.until ? "cost-filter-until-error" : undefined}
                onChange={(event) => { setDraft({ ...draft, until: event.target.value }); clearRangeErrors(); }} />
              {rangeErrors.until ? <p id="cost-filter-until-error" className="text-xs text-destructive" role="alert">{rangeErrors.until}</p> : null}
            </Field>
            <Field>
              <FieldLabel htmlFor="cost-filter-min">cost min ($)</FieldLabel>
              <Input ref={costMinRef} id="cost-filter-min" type="number" step="0.0001" min="0" value={draft.costMin} aria-invalid={Boolean(rangeErrors.costMin)} aria-describedby={rangeErrors.costMin ? "cost-filter-min-error" : undefined}
                onChange={(event) => { setDraft({ ...draft, costMin: event.target.value }); clearRangeErrors(); }} />
              {rangeErrors.costMin ? <p id="cost-filter-min-error" className="text-xs text-destructive" role="alert">{rangeErrors.costMin}</p> : null}
            </Field>
            <Field>
              <FieldLabel htmlFor="cost-filter-max">cost max ($)</FieldLabel>
              <Input id="cost-filter-max" type="number" step="0.0001" min="0" value={draft.costMax} aria-invalid={Boolean(rangeErrors.costMax)} aria-describedby={rangeErrors.costMax ? "cost-filter-max-error" : undefined}
                onChange={(event) => { setDraft({ ...draft, costMax: event.target.value }); clearRangeErrors(); }} />
              {rangeErrors.costMax ? <p id="cost-filter-max-error" className="text-xs text-destructive" role="alert">{rangeErrors.costMax}</p> : null}
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-3">
            <Button onClick={applyFilters}>apply</Button>
            <Button variant="outline" onClick={() => { setModuleSel(""); setRangeErrors({}); onFilters(EMPTY_DETAIL_FILTERS); }}>reset</Button>
            <Badge variant="outline">module options: top of {fmtInt(disc.data?.items.length ?? 0)} recent calls</Badge>
            <span className="text-[13px] tracking-[0.03em] text-muted-foreground">
              module list derived from recent activity (200-row window). Dates use {timeZone}; the end date includes the whole day.
            </span>
          </div>
        </div>
      </section>

      <div className="flex min-h-0 flex-1 items-stretch gap-3">
        <section className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card">
          <header className="flex h-8 items-center gap-2 border-b border-border bg-muted/50 px-3 text-xs uppercase tracking-[0.14em] text-muted-foreground">
            <span className="size-2 rounded-sm bg-primary" />
            <span>interaction log</span>
          </header>
          {log.isPending ? (
            <div className="flex items-center gap-2 p-4 text-muted-foreground" role="status">
              <Spinner aria-hidden="true" /> <span>Loading interaction log…</span>
            </div>
          ) : log.isError ? (
            <div className="flex flex-col items-start gap-2 p-3">
              <Alert variant="destructive">
                <AlertTitle>Could not load the interaction log</AlertTitle>
                <AlertDescription>{apiErrMessage(log.error)}</AlertDescription>
              </Alert>
              <Button variant="outline" size="sm" onClick={() => void log.refetch()}>Retry</Button>
            </div>
          ) : items.length === 0 ? (
            <Empty><EmptyHeader><EmptyTitle>No LLM calls match these filters</EmptyTitle></EmptyHeader></Empty>
          ) : (
            <>
              <div role="region" aria-label="LLM interaction log" tabIndex={0} className="min-h-0 min-w-0 flex-1 overflow-auto">
                <Table aria-label="LLM interaction log">
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">When</TableHead>
                      <TableHead scope="col">Model</TableHead>
                      <TableHead scope="col">Task type</TableHead>
                      <TableHead scope="col" className="text-right">Cost</TableHead>
                      <TableHead scope="col">Status</TableHead>
                      <TableHead scope="col">User</TableHead>
                      <TableHead scope="col">Run</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((row) => {
                      const active = selectedRun === row.run_id;
                      const activate = () => setSelectedRun(row.run_id);
                      return (
                        <TableRow
                          key={row.id}
                          data-state={active ? "selected" : undefined}
                          aria-selected={active}
                          tabIndex={0}
                          className="cursor-pointer"
                          onClick={activate}
                          onKeyDown={(event: KeyboardEvent<HTMLTableRowElement>) => {
                            if (event.target !== event.currentTarget) return;
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              activate();
                            }
                          }}
                        >
                          <TableCell>{new Date(row.timestamp).toLocaleString()}</TableCell>
                          <TableCell>{row.model}</TableCell>
                          <TableCell>{row.task_type}</TableCell>
                          <TableCell className="text-right tabular-nums">{fmtUsd(row.cost_usd)}</TableCell>
                          <TableCell>{row.status}</TableCell>
                          <TableCell>{row.user_id ?? "—"}</TableCell>
                          <TableCell className="max-w-45 overflow-hidden text-ellipsis font-mono text-[13px] text-muted-foreground">
                            {truncRun(row.run_id)}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border p-2">
                <span className="text-xs text-muted-foreground">{pageSummary} · {PAGE_LIMIT} calls per page</span>
                <Pagination className="mx-0 w-auto" aria-label="LLM interaction log pagination">
                  <PaginationContent>
                    <PaginationItem>
                      <PaginationPrevious href="#" aria-disabled={page <= 1} tabIndex={page <= 1 ? -1 : undefined}
                        onClick={(event) => { event.preventDefault(); if (page > 1) setOffset((page - 2) * PAGE_LIMIT); }} />
                    </PaginationItem>
                    <PaginationItem>
                      <PaginationLink href="#" isActive aria-label={`Page ${page}`} onClick={(event) => event.preventDefault()}>{page}</PaginationLink>
                    </PaginationItem>
                    <PaginationItem>
                      <PaginationNext href="#" aria-disabled={page >= totalPages} tabIndex={page >= totalPages ? -1 : undefined}
                        onClick={(event) => { event.preventDefault(); if (page < totalPages) setOffset(page * PAGE_LIMIT); }} />
                    </PaginationItem>
                  </PaginationContent>
                </Pagination>
              </div>
            </>
          )}
        </section>

        {selectedRun ? (
          <aside className="flex max-w-[330px] flex-[0_0_330px] flex-col overflow-hidden rounded-lg border border-border bg-card" aria-label={`Run ${truncRun(selectedRun)} breakdown`}>
            <header className="flex h-8 flex-none items-center justify-between gap-2 border-b border-border bg-muted/50 px-3 text-xs uppercase tracking-[0.14em] text-muted-foreground">
              <span>run {truncRun(selectedRun)}</span>
              <Button variant="ghost" size="icon-sm" onClick={() => setSelectedRun(null)} aria-label="close">
                <X aria-hidden="true" />
              </Button>
            </header>
            {breakdown.isPending ? (
              <div className="flex items-center gap-2 p-4 text-muted-foreground" role="status">
                <Spinner aria-hidden="true" /> <span>Loading run breakdown…</span>
              </div>
            ) : breakdown.isError ? (
              <div className="flex flex-col items-start gap-2 p-3">
                <Alert variant="destructive">
                  <AlertTitle>Could not load the run breakdown</AlertTitle>
                  <AlertDescription>{apiErrMessage(breakdown.error)}</AlertDescription>
                </Alert>
                <Button variant="outline" size="sm" onClick={() => void breakdown.refetch()}>Retry</Button>
              </div>
            ) : !breakdown.data ? (
              <Empty><EmptyHeader><EmptyTitle>No breakdown for this run</EmptyTitle></EmptyHeader></Empty>
            ) : (
              <div className="min-h-0 flex-1 overflow-auto p-3">
                <dl className="font-mono text-[13px]">
                  <div className="flex justify-between gap-3 border-b border-border py-1"><dt className="text-xs uppercase text-muted-foreground">known cost</dt><dd>{fmtUsd(breakdown.data.known_cost_usd)}</dd></div>
                  <div className="flex justify-between gap-3 border-b border-border py-1"><dt className="text-xs uppercase text-muted-foreground">configured cost</dt><dd>{fmtUsd(breakdown.data.total_cost_usd)}</dd></div>
                  {breakdown.data.known_legacy_cost_usd > 0 ? (
                    <div className="flex justify-between gap-3 border-b border-border py-1"><dt className="text-xs uppercase text-muted-foreground">recorded legacy</dt><dd>{fmtUsd(breakdown.data.known_legacy_cost_usd)}</dd></div>
                  ) : null}
                  {runPricingExclusions ? (
                    <div className="flex justify-between gap-3 border-b border-border py-1"><dt className="text-xs uppercase text-muted-foreground">excluded</dt><dd>{runPricingExclusions}</dd></div>
                  ) : null}
                  <div className="flex justify-between gap-3 border-b border-border py-1"><dt className="text-xs uppercase text-muted-foreground">configured tokens</dt><dd>{fmtInt(breakdown.data.total_tokens)}</dd></div>
                  <div className="flex justify-between gap-3 border-b border-border py-1"><dt className="text-xs uppercase text-muted-foreground">cache hit rate</dt><dd>{(breakdown.data.cache_hit_rate * 100).toFixed(1)}%</dd></div>
                  <div className="flex justify-between gap-3 border-b border-border py-1"><dt className="text-xs uppercase text-muted-foreground">cache read tokens</dt><dd>{fmtInt(breakdown.data.cache_read_tokens)}</dd></div>
                  <div className="flex justify-between gap-3 border-b border-border py-1"><dt className="text-xs uppercase text-muted-foreground">cache write tokens</dt><dd>{fmtInt(breakdown.data.cache_write_tokens)}</dd></div>
                </dl>
                {breakdown.data.models.length === 0 ? (
                  <Empty><EmptyHeader><EmptyTitle>No recorded-cost per-model rows for this run</EmptyTitle></EmptyHeader></Empty>
                ) : (
                  <div className="mt-3 flex flex-col gap-2">
                    {breakdown.data.models.map((model) => (
                      <div key={model.model_id} className="grid grid-cols-[1fr_auto_auto_auto] items-center gap-2 rounded-md border border-border p-2 font-mono text-[13px]">
                        <span className="overflow-hidden text-ellipsis whitespace-nowrap" title={model.model_id}>{model.model_id}</span>
                        <span className="whitespace-nowrap text-muted-foreground">{fmtUsd(model.known_cost_usd)}</span>
                        <span className="whitespace-nowrap text-muted-foreground">{fmtInt(model.call_count)} configured call{model.call_count === 1 ? "" : "s"}</span>
                        <span className="whitespace-nowrap text-muted-foreground">{fmtInt(model.total_tokens)} configured tok</span>
                        {model.known_legacy_cost_usd > 0 ? (
                          <span className="col-span-full whitespace-normal text-muted-foreground">
                            configured {fmtUsd(model.cost_usd)} + recorded legacy {fmtUsd(model.known_legacy_cost_usd)}
                          </span>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </aside>
        ) : null}
      </div>
    </div>
  );
}
