/**
 * `admin:cost` overview segment (req 47): spend-over-time chart, ROI trio,
 * three clickable breakdown widgets (model, task_type, module). Drill-in
 * clicks lift a `Dim` up to the page shell so the detail segment can pick
 * it up. Window-derived aggregates label their coverage honestly since
 * /cost/history has no task_type dimension and the llm-log fetch is capped
 * at 200 rows.
 */
import { useMemo, useState } from "react";
import type { JSX } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";

import {
  BreakdownBars,
  SpendChart,
  StatCard,
  apiErrMessage,
  fmtInt,
  fmtPct,
  fmtUsd,
  formatPricingExclusions,
  moduleOf,
  monthShort,
} from "./kit";
import type { BreakdownItem, CostOverviewProps, Dim } from "./kit";
import { useCostHistory, useCostRoi, useLlmLog } from "../../../api/cost";
import type { LlmLogEntry } from "../../../api/cost";

const WINDOWS: readonly number[] = [3, 6, 12, 24];

function CostRequestError({ title, error, onRetry, retrying }: {
  title: string;
  error: unknown;
  onRetry: () => void;
  retrying: boolean;
}): JSX.Element {
  return (
    <div className="flex flex-col items-start gap-2 p-3">
      <Alert variant="destructive">
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription>{apiErrMessage(error)}</AlertDescription>
      </Alert>
      <Button variant="outline" size="sm" disabled={retrying} onClick={onRetry}>
        {retrying ? "Retrying…" : "Retry"}
      </Button>
    </div>
  );
}

function CostBreakdownError(props: { title: string; error: unknown; onRetry: () => void; retrying: boolean }): JSX.Element {
  return (
    <section className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card">
      <header className="flex h-8 items-center gap-2 border-b border-border bg-muted/50 px-3 text-xs uppercase tracking-[0.14em] text-muted-foreground">
        <span className="size-2 rounded-sm bg-primary" />
        <span className="text-foreground">{props.title}</span>
      </header>
      <CostRequestError {...props} title={`Could not load ${props.title}`} />
    </section>
  );
}

export default function CostOverview(props: CostOverviewProps): JSX.Element {
  const [months, setMonths] = useState<number>(6);

  const since = useMemo(() => {
    const d = new Date();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() - (months - 1));
    return d.toISOString().slice(0, 10);
  }, [months]);

  const hist = useCostHistory(months);
  const roi = useCostRoi(months);
  const win = useLlmLog({ limit: 200, timestamp_since: `${since}T00:00:00` });

  const dim = props.dim;

  const modelItems = useMemo<BreakdownItem[]>(() => {
    const acc: Record<string, { value: number; count: number }> = {};
    for (const m of hist.data?.months ?? []) {
      for (const mm of m.models) {
        const cur = acc[mm.model_id] ?? { value: 0, count: 0 };
        cur.value += mm.known_cost_usd;
        cur.count += mm.call_count;
        acc[mm.model_id] = cur;
      }
    }
    const out: BreakdownItem[] = Object.entries(acc).map(([k, v]) => ({
      key: k,
      label: k,
      value: v.value,
      count: v.count,
    }));
    out.sort((a, b) => b.value - a.value);
    return out.slice(0, 10);
  }, [hist.data]);

  const taskRows = win.data?.items ?? [];
  const costedTaskRows = useMemo(
    () => taskRows.filter((row): row is LlmLogEntry & { cost_usd: number } => (
      row.cost_usd !== null && Number.isFinite(row.cost_usd)
    )),
    [taskRows],
  );

  const taskItems = useMemo<BreakdownItem[]>(() => {
    const acc: Record<string, { value: number; count: number }> = {};
    for (const r of costedTaskRows) {
      const cur = acc[r.task_type] ?? { value: 0, count: 0 };
      cur.value += r.cost_usd;
      cur.count += 1;
      acc[r.task_type] = cur;
    }
    const out: BreakdownItem[] = Object.entries(acc).map(([k, v]) => ({
      key: k,
      label: k,
      value: v.value,
      count: v.count,
    }));
    out.sort((a, b) => b.value - a.value);
    return out.slice(0, 10);
  }, [costedTaskRows]);

  const moduleMap = useMemo<Record<string, string[]>>(() => {
    const byMod: Record<string, Record<string, true>> = {};
    for (const r of costedTaskRows) {
      const mod = moduleOf(r.task_type);
      if (!byMod[mod]) byMod[mod] = {};
      byMod[mod][r.task_type] = true;
    }
    const out: Record<string, string[]> = {};
    for (const [k, s] of Object.entries(byMod)) out[k] = Object.keys(s).sort();
    return out;
  }, [costedTaskRows]);

  const moduleItems = useMemo<BreakdownItem[]>(() => {
    const acc: Record<string, { value: number; count: number }> = {};
    for (const r of costedTaskRows) {
      const mod = moduleOf(r.task_type);
      const cur = acc[mod] ?? { value: 0, count: 0 };
      cur.value += r.cost_usd;
      cur.count += 1;
      acc[mod] = cur;
    }
    const out: BreakdownItem[] = Object.entries(acc).map(([k, v]) => ({
      key: k,
      label: k,
      value: v.value,
      count: v.count,
    }));
    out.sort((a, b) => b.value - a.value);
    return out.slice(0, 10);
  }, [costedTaskRows]);

  const points = useMemo<{ label: string; value: number }[]>(() => {
    const histMonths = hist.data?.months ?? [];
    if (!dim) {
      return histMonths.map((m) => ({ label: monthShort(m.year_month), value: m.known_cost_usd }));
    }
    if (dim.kind === "model") {
      return histMonths.map((m) => ({
        label: monthShort(m.year_month),
        value: m.models.find((x) => x.model_id === dim.value)?.known_cost_usd ?? 0,
      }));
    }
    const wanted = new Set(dim.taskTypes);
    return histMonths.map((m) => {
      let v = 0;
      for (const r of costedTaskRows) {
        if (r.timestamp.slice(0, 7) === m.year_month && wanted.has(r.task_type)) {
          v += r.cost_usd;
        }
      }
      return { label: monthShort(m.year_month), value: v };
    });
  }, [dim, hist.data, costedTaskRows]);

  const pricingExclusions = formatPricingExclusions(
    win.data?.unpriced_count ?? 0,
    win.data?.unknown_pricing_count ?? 0,
  );
  const pricingDisclosure = pricingExclusions
    ? `; ${pricingExclusions} excluded from configured cost`
    : "";
  const historyExclusions = formatPricingExclusions(
    hist.data?.unpriced_count ?? 0,
    hist.data?.unknown_pricing_count ?? 0,
  );
  const historyPricingDisclosure = historyExclusions
    ? `; ${historyExclusions} excluded from configured cost`
    : "";
  const roiExclusions = formatPricingExclusions(
    roi.data?.unpriced_count ?? 0,
    roi.data?.unknown_pricing_count ?? 0,
  );

  const chartSourceNote =
    dim && (dim.kind === "task_type" || dim.kind === "module")
      ? `series bucketed from recent-window activity (200-row cap); /cost/history has no task_type dimension; known recorded spend${pricingDisclosure}`
      : `from /cost/history; known spend = configured + recorded legacy${historyPricingDisclosure}`;

  const emptyWindowLabel = win.isLoading
    ? "loading…"
    : costedTaskRows.length === 0 && pricingDisclosure
      ? `no recorded-cost calls${pricingDisclosure}`
      : "no recent calls";
  const emptyModelLabel = hist.isLoading
    ? "loading…"
    : modelItems.length === 0 && historyPricingDisclosure
      ? `no recorded-cost models${historyPricingDisclosure}`
      : "no model activity";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2" role="group" aria-label="Cost history window">
          {WINDOWS.map((windowMonths) => (
            <Button
              key={windowMonths}
              type="button"
              size="sm"
              variant={windowMonths === months ? "default" : "outline"}
              aria-pressed={windowMonths === months}
              onClick={() => setMonths(windowMonths)}
            >
              {windowMonths}m
            </Button>
          ))}
        </div>
        {dim ? (
          <div className="flex items-center gap-2">
            <Badge variant="outline">filtered: {dim.kind} = {dim.value}</Badge>
            <Button variant="ghost" size="sm" onClick={() => props.onDim(null)}>clear</Button>
          </div>
        ) : null}
      </div>

      <section className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card">
        <header className="flex h-8 items-center gap-2 border-b border-border bg-muted/50 px-3 text-xs uppercase tracking-[0.14em] text-muted-foreground">
          <span className="size-2 rounded-sm bg-primary" />
          <span>spend over time ({months}m)</span>
        </header>
        {hist.isLoading ? (
          <div className="flex items-center justify-center gap-2 p-5 text-muted-foreground" role="status">
            <Spinner aria-hidden="true" /> <span>loading cost history…</span>
          </div>
        ) : hist.isError ? (
          <CostRequestError
            title="Could not load cost history"
            error={hist.error}
            retrying={hist.isFetching}
            onRetry={() => void hist.refetch()}
          />
        ) : (
          <>
            <div className="px-4 pb-1 pt-3"><SpendChart points={points} /></div>
            <p className="px-4 pb-3 pt-2 text-[13px] tracking-[0.03em] text-muted-foreground">{chartSourceNote}</p>
          </>
        )}
      </section>

      <section className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card">
        <header className="flex h-8 items-center gap-2 border-b border-border bg-muted/50 px-3 text-xs uppercase tracking-[0.14em] text-muted-foreground">
          <span className="size-2 rounded-sm bg-primary" />
          <span>roi ({months}m)</span>
        </header>
        {roi.isLoading ? (
          <div className="flex items-center justify-center gap-2 p-5 text-muted-foreground" role="status">
            <Spinner aria-hidden="true" /> <span>loading roi…</span>
          </div>
        ) : roi.isError ? (
          <CostRequestError
            title="Could not load cost ROI"
            error={roi.error}
            retrying={roi.isFetching}
            onRetry={() => void roi.refetch()}
          />
        ) : roi.data ? (
          <div className="flex flex-wrap gap-3 p-4">
            <StatCard
              label="known llm cost"
              value={fmtUsd(roi.data.known_cost_usd)}
              tone="accent"
              sub={`configured ${fmtUsd(roi.data.llm_cost_usd)} + recorded legacy ${fmtUsd(roi.data.known_legacy_cost_usd)}${roiExclusions ? `; ${roiExclusions} excluded from configured cost` : ""}`}
            />
            <StatCard
              label="human-equiv cost (all calls)"
              value={fmtUsd(roi.data.human_equivalent_cost_usd)}
              sub={`${fmtInt(roi.data.run_count)} runs`}
            />
            <StatCard
              label="known-cost roi"
              value={fmtPct(roi.data.roi_percentage)}
              tone={roi.data.roi_percentage >= 0 ? "ok" : "warn"}
              sub={`${roi.data.human_equivalent_hours.toFixed(1)}h human-equivalent`}
            />
          </div>
        ) : (
          <Empty><EmptyHeader><EmptyTitle>no roi data</EmptyTitle></EmptyHeader></Empty>
        )}
      </section>

      <div className="flex flex-wrap gap-3">
        <div className="flex min-w-60 flex-[1_1_260px]">
          {hist.isError ? (
            <CostBreakdownError title="by model" error={hist.error} retrying={hist.isFetching} onRetry={() => void hist.refetch()} />
          ) : (
            <BreakdownBars
              title="by model"
              items={modelItems}
              activeKey={dim?.kind === "model" ? dim.value : null}
              onPick={(k) => props.onDim({ kind: "model", value: k, taskTypes: [] })}
              empty={emptyModelLabel}
              foot={`from /cost/history; known spend = configured + recorded legacy; call counts configured only${historyPricingDisclosure}`}
            />
          )}
        </div>
        <div className="flex min-w-60 flex-[1_1_260px]">
          {win.isError ? (
            <CostBreakdownError title="by task type" error={win.error} retrying={win.isFetching} onRetry={() => void win.refetch()} />
          ) : (
            <BreakdownBars
              title="by task type"
              items={taskItems}
              activeKey={dim?.kind === "task_type" ? dim.value : null}
              onPick={(k) => props.onDim({ kind: "task_type", value: k, taskTypes: [k] })}
              empty={emptyWindowLabel}
              foot={`top ${taskItems.length} of ${win.data?.total ?? 0} recent calls (200-row window); configured cost only${pricingDisclosure}`}
            />
          )}
        </div>
        <div className="flex min-w-60 flex-[1_1_260px]">
          {win.isError ? (
            <CostBreakdownError title="by module" error={win.error} retrying={win.isFetching} onRetry={() => void win.refetch()} />
          ) : (
            <BreakdownBars
              title="by module"
              items={moduleItems}
              activeKey={dim?.kind === "module" ? dim.value : null}
              onPick={(k) =>
                props.onDim({
                  kind: "module",
                  value: k,
                  taskTypes: moduleMap[k] ?? [],
                } satisfies Dim)
              }
              empty={emptyWindowLabel}
              foot={`grouped by task_type prefix; top ${moduleItems.length} of ${win.data?.total ?? 0} recent calls (200-row window); configured cost only${pricingDisclosure}`}
            />
          )}
        </div>
      </div>
    </div>
  );
}
