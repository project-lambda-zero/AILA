/** BudgetWidget -- this month's LLM spend vs configured monthly cap.
 *
 * Spend: latest matching entry in `useCostHistory(3).months` (year_month
 * matching the current YYYY-MM, else the most recent entry).
 * Cap: `useCostConfig()` row whose key starts with `llm_monthly_budget_usd_`;
 * `effective_value` parsed as float. Multiple such rows are summed (each
 * represents a per-model budget line; the operator-visible aggregate is the
 * sum). No daily figure exists; the label states "this month" explicitly. */

import type { JSX } from "react";

import { useCostConfig, useCostHistory } from "../../api/cost";
import { QueryState } from "../ui";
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
  const hasHistory = history.data !== undefined;
  const hasConfig = config.data !== undefined;
  const initialLoading = (!hasHistory && history.isLoading) || (!hasConfig && config.isLoading);
  const initialError = (!hasHistory && history.isError) || (!hasConfig && config.isError);
  const refreshFailed = (hasHistory && history.isError) || (hasConfig && config.isError);

  const retry = (): void => {
    void history.refetch();
    void config.refetch();
  };

  const months = history.data?.months ?? [];
  const ym = currentYearMonth(new Date());
  const current = months.find((row) => row.year_month === ym)
    ?? [...months].sort((a, b) => (a.year_month < b.year_month ? 1 : -1))[0]
    ?? null;
  const spend = current ? current.total_cost_usd : 0;

  const capRows = (config.data ?? []).filter((row) => row.key.startsWith("llm_monthly_budget_usd_"));
  let cap = 0;
  let capValid = false;
  for (const row of capRows) {
    const value = Number.parseFloat(row.effective_value);
    if (Number.isFinite(value)) {
      cap += value;
      capValid = true;
    }
  }

  const over = capValid && spend > cap;
  const spendColor = capValid ? (over ? "var(--status-warn)" : "var(--status-ok)") : "var(--text-primary)";

  return (
    <div className="widget-body" role="region" aria-label="Budget content" tabIndex={0}>
      <p className="widget-body__heading">This month</p>
      {refreshFailed ? (
        <div className="widget-body__notice" role="alert">
          <p>Refresh failed. Showing the last loaded spend and budget data.</p>
          <button type="button" className="widget-button" onClick={retry}>Retry</button>
        </div>
      ) : null}
      <QueryState
        loading={initialLoading}
        error={initialError ? "Could not load monthly spend or budget settings. Retry to refresh both." : null}
        onRetry={retry}
      >
        <div className="widget-body__line">
          <span className="widget-body__value widget-body__value--spend" style={{ color: spendColor }}>
            {fmtUsd(spend)}
          </span>
          <span className="widget-body__value">{capValid ? `of ${fmtUsd(cap)}` : "No budget cap set"}</span>
        </div>
        {capValid ? (
          <>
            <progress
              max={cap > 0 ? cap : 1}
              value={cap > 0 ? Math.min(spend, cap) : 0}
              aria-label="Monthly budget used"
              aria-valuetext={`${fmtUsd(spend)} of ${fmtUsd(cap)}${over ? "; over budget" : ""}`}
            />
            <p className="widget-body__meta">
              {over ? `Over budget by ${fmtUsd(spend - cap)}.` : cap > 0 ? `${fmtUsd(Math.max(0, cap - spend))} remaining.` : "Budget cap is zero."}
            </p>
          </>
        ) : null}
        <p className="widget-body__meta">
          {current ? `Reporting month: ${current.year_month}` : "No spend has been recorded for the available cost history."}
        </p>
      </QueryState>
    </div>
  );
}
