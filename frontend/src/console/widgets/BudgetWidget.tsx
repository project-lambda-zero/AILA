/** BudgetWidget -- this month's LLM spend vs configured monthly cap.
 *
 * Spend: latest matching entry in `useCostHistory(3).months` (year_month
 * matching the current YYYY-MM, else the most recent entry).
 * Cap: `useCostConfig()` row whose key starts with `llm_monthly_budget_usd_`;
 * `effective_value` parsed as float. Multiple such rows are summed (each
 * represents a per-model budget line; the operator-visible aggregate is the
 * sum). No daily figure exists; the label states "this month" explicitly. */

import type { JSX } from "react";

import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Progress, ProgressIndicator, ProgressTrack } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { useCostConfig, useCostHistory } from "../../api/cost";
import type { WidgetProps } from "./types";

function fmtUsd(v: number): string {
  return `$${v.toFixed(2)}`;
}

function currentYearMonth(now: Date): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

export default function BudgetWidget(_props: WidgetProps): JSX.Element {
  const history = useCostHistory(3);
  const config = useCostConfig();

  if (history.isLoading || config.isLoading) {
    return (
      <Card className="min-h-0 flex-1 gap-2 overflow-hidden rounded-none p-2.5 font-mono ring-0">
        <div className="text-xs uppercase tracking-[0.12em] text-muted-foreground">this month spend</div>
        <div className="flex flex-col gap-2" role="status">
          <span className="sr-only">loading...</span>
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-1 w-full" />
          <Skeleton className="h-3.5 w-1/3" />
        </div>
      </Card>
    );
  }
  if (history.isError) {
    return (
      <Card className="min-h-0 flex-1 gap-2 overflow-hidden rounded-none p-2.5 font-mono ring-0">
        <div className="text-xs uppercase tracking-[0.12em] text-muted-foreground">this month spend</div>
        <Alert variant="destructive" className="border-destructive/30 bg-transparent px-2 py-1.5">
          <AlertDescription className="text-xs">failed to load cost history</AlertDescription>
        </Alert>
      </Card>
    );
  }

  if (config.isError) {
    return (
      <Card className="min-h-0 flex-1 gap-2 overflow-hidden rounded-none p-2.5 font-mono ring-0">
        <div className="text-xs uppercase tracking-[0.12em] text-muted-foreground">this month spend</div>
        <Alert variant="destructive" className="border-destructive/30 bg-transparent px-2 py-1.5">
          <AlertDescription className="text-xs">Budget configuration is unavailable; the spending cap is unknown.</AlertDescription>
          <AlertAction>
            <Button type="button" variant="outline" size="sm" disabled={config.isFetching} onClick={() => void config.refetch()}>
              {config.isFetching ? "Retrying…" : "Retry"}
            </Button>
          </AlertAction>
        </Alert>
      </Card>
    );
  }

  const months = history.data?.months ?? [];
  const ym = currentYearMonth(new Date());
  const current = months.find((row) => row.year_month === ym)
    ?? [...months].sort((a, b) => (a.year_month < b.year_month ? 1 : -1))[0]
    ?? null;
  const spend = current ? current.total_cost_usd : 0;

  const rows = config.data ?? [];
  const capRows = rows.filter((row) => row.key.startsWith("llm_monthly_budget_usd_"));
  let cap = 0;
  let capValid = false;
  for (const row of capRows) {
    const v = parseFloat(row.effective_value);
    if (Number.isFinite(v)) {
      cap += v;
      capValid = true;
    }
  }

  const over = capValid && spend > cap;
  const ratio = capValid && cap > 0 ? Math.min(1, spend / cap) : 0;

  return (
    <Card className="min-h-0 flex-1 gap-2 overflow-hidden rounded-none p-2.5 font-mono ring-0">
      <div className="text-xs uppercase tracking-[0.12em] text-muted-foreground">this month spend</div>
      <div className="flex items-baseline gap-1.5 tabular-nums">
        <span className={`text-lg ${capValid ? (over ? "text-chart-4" : "text-chart-3") : "text-foreground"}`}>
          {fmtUsd(spend)}
        </span>
        {capValid ? (
          <span className="text-[13px] text-muted-foreground">{` / ${fmtUsd(cap)}`}</span>
        ) : (
          <span className="ml-1 text-[13px] text-muted-foreground">no cap set</span>
        )}
      </div>
      {capValid ? (
        <Progress value={ratio * 100} className="w-full" aria-label="Monthly budget used">
          <ProgressTrack className="h-[3px] rounded-none">
            <ProgressIndicator className={over ? "bg-chart-4" : "bg-primary"} />
          </ProgressTrack>
        </Progress>
      ) : null}
      <div className="text-[13px] text-muted-foreground">
        {current ? current.year_month : "no spend recorded"}
      </div>
    </Card>
  );
}
