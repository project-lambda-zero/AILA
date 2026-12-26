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

import { useCostHistory, useCostRoi, useLlmLog } from "../../../api/cost";
import { Panel, QueryState } from "../../ui";
import {
  BreakdownBars,
  SpendChart,
  StatCard,
  fmtInt,
  fmtPct,
  fmtUsd,
  moduleOf,
  monthShort,
} from "./kit";
import type { BreakdownItem, CostOverviewProps, Dim } from "./kit";

const WINDOWS: readonly number[] = [3, 6, 12, 24];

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
        cur.value += mm.cost_usd;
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

  const taskItems = useMemo<BreakdownItem[]>(() => {
    const acc: Record<string, { value: number; count: number }> = {};
    for (const r of taskRows) {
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
  }, [taskRows]);

  const moduleMap = useMemo<Record<string, string[]>>(() => {
    const byMod: Record<string, Record<string, true>> = {};
    for (const r of taskRows) {
      const mod = moduleOf(r.task_type);
      if (!byMod[mod]) byMod[mod] = {};
      byMod[mod][r.task_type] = true;
    }
    const out: Record<string, string[]> = {};
    for (const [k, s] of Object.entries(byMod)) out[k] = Object.keys(s).sort();
    return out;
  }, [taskRows]);

  const moduleItems = useMemo<BreakdownItem[]>(() => {
    const acc: Record<string, { value: number; count: number }> = {};
    for (const r of taskRows) {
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
  }, [taskRows]);

  const points = useMemo<{ label: string; value: number }[]>(() => {
    const histMonths = hist.data?.months ?? [];
    if (!dim) {
      return histMonths.map((m) => ({ label: monthShort(m.year_month), value: m.total_cost_usd }));
    }
    if (dim.kind === "model") {
      return histMonths.map((m) => ({
        label: monthShort(m.year_month),
        value: m.models.find((x) => x.model_id === dim.value)?.cost_usd ?? 0,
      }));
    }
    const wanted = new Set(dim.taskTypes);
    return histMonths.map((m) => {
      let v = 0;
      for (const r of taskRows) {
        if (r.timestamp.slice(0, 7) === m.year_month && wanted.has(r.task_type)) {
          v += r.cost_usd;
        }
      }
      return { label: monthShort(m.year_month), value: v };
    });
  }, [dim, hist.data, taskRows]);

  const chartSourceNote =
    dim && (dim.kind === "task_type" || dim.kind === "module")
      ? "series bucketed from recent-window activity (200-row cap); /cost/history has no task_type dimension"
      : "from /cost/history";

  return (
    <div className="cost-stack">
      <div className="cost-toolbar">
        <div className="cost-inline-actions" role="group" aria-label="Cost history window">
          {WINDOWS.map((windowMonths) => (
            <button
              key={windowMonths}
              type="button"
              className="cost-button"
              aria-label={`${windowMonths} months`}
              aria-pressed={windowMonths === months}
              onClick={() => setMonths(windowMonths)}
            >
              {windowMonths}m
            </button>
          ))}
        </div>
        {dim ? (
          <div className="cost-inline-actions">
            <span className="cost-chip">
              Filter: {dim.kind} = {dim.value}
            </span>
            <button type="button" className="cost-button" onClick={() => props.onDim(null)}>
              Clear filter
            </button>
          </div>
        ) : null}
      </div>

      <Panel title={`Spend over time (${months} months)`}>
        <QueryState
          loading={hist.isLoading}
          error={hist.isError ? hist.error : null}
          empty={!hist.isLoading && !hist.isError && points.length === 0}
          emptyTitle="No spend recorded"
          emptyText="There is no LLM spend in this history window."
          onRetry={() => void hist.refetch()}
        >
          <SpendChart points={points} />
          <p className="cost-note cost-note--metadata">{chartSourceNote}</p>
        </QueryState>
      </Panel>

      <Panel title={`Return on investment (${months} months)`}>
        <QueryState
          loading={roi.isLoading}
          error={roi.isError ? roi.error : null}
          empty={!roi.isLoading && !roi.isError && !roi.data}
          emptyTitle="No return-on-investment data"
          emptyText="ROI appears when completed runs have human-equivalent estimates."
          onRetry={() => void roi.refetch()}
        >
          {roi.data ? (
            <div className="cost-stat-grid">
              <StatCard label="LLM cost" value={fmtUsd(roi.data.llm_cost_usd)} tone="accent" />
              <StatCard
                label="Human-equivalent cost"
                value={fmtUsd(roi.data.human_equivalent_cost_usd)}
                sub={`${fmtInt(roi.data.run_count)} runs`}
              />
              <StatCard
                label="ROI"
                value={fmtPct(roi.data.roi_percentage)}
                tone={roi.data.roi_percentage >= 0 ? "ok" : "warn"}
                sub={`${roi.data.human_equivalent_hours.toFixed(1)} hours human-equivalent`}
              />
            </div>
          ) : null}
        </QueryState>
      </Panel>

      <div className="cost-breakdown-grid">
        <BreakdownBars
          title="By model"
          items={modelItems}
          activeKey={dim?.kind === "model" ? dim.value : null}
          onPick={(key) => props.onDim({ kind: "model", value: key, taskTypes: [] })}
          loading={hist.isLoading}
          error={hist.isError ? hist.error : null}
          onRetry={() => void hist.refetch()}
          empty="No model activity in this window."
          foot="Source: /cost/history"
        />
        <BreakdownBars
          title="By task type"
          items={taskItems}
          activeKey={dim?.kind === "task_type" ? dim.value : null}
          onPick={(key) => props.onDim({ kind: "task_type", value: key, taskTypes: [key] })}
          loading={win.isLoading}
          error={win.isError ? win.error : null}
          onRetry={() => void win.refetch()}
          empty="No recent calls in this window."
          foot={`Top ${taskItems.length} task types in the 200-row activity window.`}
        />
        <BreakdownBars
          title="By module"
          items={moduleItems}
          activeKey={dim?.kind === "module" ? dim.value : null}
          onPick={(key) =>
            props.onDim({
              kind: "module",
              value: key,
              taskTypes: moduleMap[key] ?? [],
            } satisfies Dim)
          }
          loading={win.isLoading}
          error={win.isError ? win.error : null}
          onRetry={() => void win.refetch()}
          empty="No recent calls in this window."
          foot={`Grouped by task type prefix; ${moduleItems.length} modules in the 200-row activity window.`}
        />
      </div>
    </div>
  );
}
