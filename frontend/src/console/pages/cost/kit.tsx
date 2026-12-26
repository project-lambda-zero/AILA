/**
 * Shared domain contracts for `admin:cost`: cross-segment types, format
 * helpers, and chart primitives. Shared panels and async states come from
 * console/ui; this module retains only cost-specific behavior.
 */
import type { JSX } from "react";

import { Panel, QueryState } from "../../ui";

/* -------------------------------- types ---------------------------------- */

export type Segment = "overview" | "estimates" | "detail" | "configs";
export const SEGMENTS: Segment[] = ["overview", "estimates", "detail", "configs"];

export type DimKind = "model" | "task_type" | "module";

/** A breakdown drill-in: the dimension the operator clicked in the overview.
 *  `taskTypes` carries the concrete task_type set a module/task_type slice maps
 *  to, so the detail segment can filter server-side on exact task_type values. */
export interface Dim {
  kind: DimKind;
  value: string;
  taskTypes: string[];
}

/** The detail segment's applied filters. `taskType` is an exact-value list
 *  (a module drill-in expands to its task_types); the rest are scalars that
 *  map 1:1 to /admin/llm-log query params. */
export interface DetailFilters {
  model: string; // comma-OR text
  taskType: string[]; // exact task_type values
  userId: string;
  status: string; // comma-OR text
  since: string; // yyyy-mm-dd
  until: string; // yyyy-mm-dd
  costMin: string;
  costMax: string;
}

export const EMPTY_DETAIL_FILTERS: DetailFilters = {
  model: "",
  taskType: [],
  userId: "",
  status: "",
  since: "",
  until: "",
  costMin: "",
  costMax: "",
};

export interface CostOverviewProps {
  dim: Dim | null;
  onDim: (d: Dim | null) => void;
}

export interface CostDetailProps {
  filters: DetailFilters;
  onFilters: (f: DetailFilters) => void;
}

/* ------------------------------- helpers --------------------------------- */

export function fmtUsd(n: number): string {
  const a = Math.abs(n);
  const dp = a > 0 && a < 1 ? 4 : 2;
  return "$" + n.toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp });
}

export function fmtInt(n: number): string {
  return n.toLocaleString();
}

export function fmtPct(n: number): string {
  return `${n.toFixed(1)}%`;
}

/** Derive the module bucket from a task_type via its leading token (the
 *  documented "task_type prefix" heuristic). Split on `.`/`_`/`-`. */
export function moduleOf(taskType: string): string {
  const t = (taskType ?? "").trim();
  if (!t) return "unknown";
  return t.split(/[._-]/)[0] || t;
}

/** Short month label: "2026-04" -> "26-04". */
export function monthShort(ym: string): string {
  return ym.length >= 7 ? ym.slice(2) : ym;
}

export function apiErrMessage(err: unknown): string {
  if (err instanceof Error && err.message) {
    try {
      const parsed: unknown = JSON.parse(err.message);
      if (typeof parsed === "string") return parsed;
      if (parsed && typeof parsed === "object") {
        const detail = "detail" in parsed ? parsed.detail : null;
        const message = "message" in parsed ? parsed.message : null;
        if (typeof detail === "string") return detail;
        if (typeof message === "string") return message;
        return "The request failed. Check the configuration and try again.";
      }
    } catch {
      // Plain-text errors are already readable.
    }
    return err.message;
  }
  return "The request failed. Check the configuration and try again.";
}

/* ------------------------------- stat card ------------------------------- */

export function StatCard(props: {
  label: string;
  value: string;
  sub?: string;
  tone?: "accent" | "ok" | "warn" | "muted";
}): JSX.Element {
  const color =
    props.tone === "ok"
      ? "var(--status-ok)"
      : props.tone === "warn"
        ? "var(--status-warn)"
        : props.tone === "accent"
          ? "var(--accent)"
          : "var(--text-primary)";
  return (
    <div className="cost-stat-card">
      <div className="cost-stat-card__label">{props.label}</div>
      <div className="cost-stat-card__value" style={{ color }}>{props.value}</div>
      {props.sub ? <div className="cost-stat-card__sub">{props.sub}</div> : null}
    </div>
  );
}

/* ------------------------------ spend chart ------------------------------ */

/** Inline SVG spend chart with a labelled local scroll region. Its minimum
 * width preserves 14px axis labels instead of scaling them down on narrow
 * screens; an optional native table exposes every exact value. */
export function SpendChart(props: {
  points: { label: string; value: number }[];
  height?: number;
}): JSX.Element {
  const points = props.points;
  const height = props.height ?? 190;
  if (points.length === 0) {
    return <p className="cost-note">No spend recorded in this window.</p>;
  }
  const width = Math.max(560, points.length * 72);
  const padL = 12;
  const padR = 12;
  const padB = 36;
  const padT = 16;
  const max = Math.max(1e-9, ...points.map((point) => point.value));
  const bandW = (width - padL - padR) / points.length;
  const barW = Math.max(4, Math.min(bandW * 0.62, 48));
  const summary = points.map((point) => `${point.label}: ${fmtUsd(point.value)}`).join("; ");
  return (
    <>
      <div className="cost-chart-region" role="region" aria-label="Spend chart" tabIndex={0}>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          style={{ width: "100%", minWidth: width, height: "auto", display: "block" }}
          preserveAspectRatio="xMidYMid meet"
          role="img"
          aria-label={`Spend over time. ${summary}`}
        >
          <line x1={padL} y1={height - padB} x2={width - padR} y2={height - padB} stroke="var(--border)" strokeWidth={1} />
          {points.map((point, index) => {
            const barHeight = (point.value / max) * (height - padB - padT);
            const x = padL + index * bandW + (bandW - barW) / 2;
            const y = height - padB - barHeight;
            return (
              <g key={`${point.label}-${index}`}>
                <rect x={x} y={y} width={barW} height={Math.max(0, barHeight)} fill="var(--accent)" rx={2}>
                  <title>{`${point.label}: ${fmtUsd(point.value)}`}</title>
                </rect>
                <text
                  x={padL + index * bandW + bandW / 2}
                  y={height - padB + 24}
                  fill="var(--text-muted)"
                  fontSize={14}
                  fontFamily="var(--font-sans)"
                  textAnchor="middle"
                >
                  {point.label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      <details className="cost-chart-details">
        <summary>View exact spend values</summary>
        <div className="cost-table-region" role="region" aria-label="Exact spend values" tabIndex={0}>
          <table className="cost-table">
            <caption className="ui-sr-only">Exact monthly spend values</caption>
            <thead><tr><th scope="col">Month</th><th scope="col" className="cost-numeric">Cost</th></tr></thead>
            <tbody>
              {points.map((point, index) => (
                <tr key={`${point.label}-value-${index}`}>
                  <th scope="row">{point.label}</th>
                  <td className="cost-numeric">{fmtUsd(point.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}

/* ---------------------------- breakdown bars ----------------------------- */

export interface BreakdownItem {
  key: string;
  label: string;
  value: number;
  count?: number;
}

/** DOM horizontal-bar breakdown panel. Each row is a drill-in button when
 * `onPick` is set; `activeKey` marks the selected dimension. */
export function BreakdownBars(props: {
  title: string;
  items: BreakdownItem[];
  activeKey?: string | null;
  onPick?: (key: string) => void;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  empty?: string;
  foot?: string;
}): JSX.Element {
  const items = props.items;
  const max = Math.max(1e-9, ...items.map((item) => item.value));
  return (
    <Panel title={props.title}>
      <QueryState
        loading={props.loading}
        error={props.error}
        empty={!props.loading && !props.error && items.length === 0}
        emptyTitle="No activity"
        emptyText={props.empty ?? "There is no data in this window."}
        onRetry={props.onRetry}
      >
        <div className="cost-breakdown-rows">
          {items.map((item) => {
            const pct = (item.value / max) * 100;
            const active = props.activeKey === item.key;
            return (
              <button
                key={item.key}
                type="button"
                className="cost-breakdown-row"
                disabled={!props.onPick}
                onClick={() => props.onPick?.(item.key)}
                aria-pressed={active}
                aria-label={props.onPick
                  ? `Filter ${props.title.toLowerCase()}: ${item.label}. Cost ${fmtUsd(item.value)}${item.count != null ? `, ${fmtInt(item.count)} calls` : ""}.`
                  : undefined}
              >
                <span className="cost-breakdown-label">{item.label}</span>
                <span className="cost-bar-track" aria-hidden="true">
                  <span className="cost-bar-fill" style={{ width: `${pct}%` }} />
                </span>
                <span className="cost-numeric">
                  <span>{fmtUsd(item.value)}</span>
                  {item.count != null ? <span className="cost-breakdown-count">{fmtInt(item.count)} calls</span> : null}
                </span>
              </button>
            );
          })}
        </div>
        {props.foot ? <p className="cost-note cost-note--metadata">{props.foot}</p> : null}
      </QueryState>
    </Panel>
  );
}
