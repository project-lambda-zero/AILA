/**
 * Shared kit for the bespoke `admin:cost` page (req 47): cross-segment types,
 * format helpers, and reusable chart primitives (SVG spend chart, DOM breakdown
 * bars, stat cards). The three segment components (overview / detail / configs)
 * and the page shell all import their contracts from here so nothing drifts.
 *
 * SVG presentation attributes read the same design tokens as the DOM surfaces,
 * so the chart palette follows the active theme.
 */
import type { JSX } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { formatCost } from "../badges";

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

export function fmtUsd(n: number | null | undefined): string {
  return formatCost(n);
}

export function fmtInt(n: number): string {
  return n.toLocaleString();
}

export function formatPricingExclusions(unpricedCount: number, unknownPricingCount: number): string {
  return [
    unpricedCount > 0 ? `${fmtInt(unpricedCount)} unpriced` : "",
    unknownPricingCount > 0 ? `${fmtInt(unknownPricingCount)} unknown pricing` : "",
  ].filter(Boolean).join(" · ");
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
  if (err instanceof Error && err.message) return err.message;
  return "request failed";
}

/* -------------------------------- colors --------------------------------- */

export const CHART = {
  accent: "var(--primary)",
  grid: "var(--border)",
  axis: "var(--muted-foreground)",
} as const;

/* ------------------------------- stat card ------------------------------- */

export function StatCard(props: {
  label: string;
  value: string;
  sub?: string;
  tone?: "accent" | "ok" | "warn" | "muted";
}): JSX.Element {
  const valueClass =
    props.tone === "warn"
      ? "text-destructive"
      : props.tone === "muted"
        ? "text-muted-foreground"
        : "text-primary";
  return (
    <Card size="sm" className="min-w-30 flex-1 gap-1">
      <CardContent className="flex flex-col gap-1">
        <div className="text-xs uppercase tracking-[0.12em] text-muted-foreground">{props.label}</div>
        <div className={`text-[22px] leading-none ${valueClass}`}>{props.value}</div>
        {props.sub ? <div className="text-xs text-muted-foreground">{props.sub}</div> : null}
      </CardContent>
    </Card>
  );
}

/* ------------------------------ spend chart ------------------------------ */

/** Inline-SVG spend-over-time bar chart. Uniform scale (preserveAspectRatio
 *  meet) so bars + labels never distort. Empty -> honest note. */
export function SpendChart(props: {
  points: { label: string; value: number }[];
  height?: number;
}): JSX.Element {
  const points = props.points;
  const H = props.height ?? 160;
  const W = 560;
  if (points.length === 0) {
    return (
      <Empty style={{ minHeight: H }}>
        <EmptyHeader><EmptyTitle>no spend recorded in this window</EmptyTitle></EmptyHeader>
      </Empty>
    );
  }
  const padL = 6;
  const padR = 6;
  const padB = 20;
  const padT = 10;
  const max = Math.max(1e-9, ...points.map((p) => p.value));
  const n = points.length;
  const bandW = (W - padL - padR) / n;
  const barW = Math.max(2, Math.min(bandW * 0.62, 46));
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="block h-auto w-full"
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label="spend over time"
    >
      <line x1={padL} y1={H - padB} x2={W - padR} y2={H - padB} stroke={CHART.grid} strokeWidth={1} />
      {points.map((p, i) => {
        const h = (p.value / max) * (H - padB - padT);
        const x = padL + i * bandW + (bandW - barW) / 2;
        const y = H - padB - h;
        return (
          <g key={`${p.label}-${i}`}>
            <rect x={x} y={y} width={barW} height={Math.max(0, h)} fill={CHART.accent} rx={1}>
              <title>{`${p.label}: ${fmtUsd(p.value)}`}</title>
            </rect>
            <text
              x={padL + i * bandW + bandW / 2}
              y={H - padB + 12}
              fill={CHART.axis}
              fontSize={12}
              fontFamily="monospace"
              textAnchor="middle"
            >
              {p.label}
            </text>
          </g>
        );
      })}
    </svg>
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
 *  `onPick` is set; `activeKey` marks the selected dimension. */
export function BreakdownBars(props: {
  title: string;
  items: BreakdownItem[];
  activeKey?: string | null;
  onPick?: (key: string) => void;
  empty?: string;
  foot?: string;
}): JSX.Element {
  const items = props.items;
  const max = Math.max(1e-9, ...items.map((item) => item.value));
  return (
    <section className="flex min-h-0 w-full flex-col overflow-hidden rounded-lg border border-border bg-card">
      <header className="flex h-8 items-center gap-2 border-b border-border bg-muted/50 px-3 text-xs uppercase tracking-[0.14em] text-muted-foreground">
        <span className="size-2 rounded-sm bg-primary" />
        <span className="text-foreground">{props.title}</span>
      </header>
      {items.length === 0 ? (
        <Empty><EmptyHeader><EmptyTitle>{props.empty ?? "no data in this window"}</EmptyTitle></EmptyHeader></Empty>
      ) : (
        <div className="p-3">
          {items.map((item) => {
            const pct = (item.value / max) * 100;
            const active = props.activeKey === item.key;
            return (
              <Button
                key={item.key}
                type="button"
                variant="ghost"
                disabled={!props.onPick}
                onClick={() => props.onPick?.(item.key)}
                aria-pressed={active}
                className={`grid h-auto w-full grid-cols-[minmax(90px,150px)_1fr_minmax(90px,auto)] items-center gap-2 whitespace-normal rounded-md border px-2 py-1 text-left ${active ? "border-primary bg-primary/10" : "border-transparent"}`}
              >
                <span className="overflow-hidden text-ellipsis whitespace-nowrap font-mono text-[13px]" title={item.label}>
                  {item.label}
                </span>
                <span className="h-2 overflow-hidden rounded-sm bg-muted">
                  <span className="block h-full bg-primary/70" style={{ width: `${pct}%` }} />
                </span>
                <span className="text-right whitespace-nowrap font-mono text-[13px] text-muted-foreground">
                  {fmtUsd(item.value)}{item.count != null ? ` · ${fmtInt(item.count)}` : ""}
                </span>
              </Button>
            );
          })}
          {props.foot ? <p className="pt-2 text-[13px] tracking-[0.03em] text-muted-foreground">{props.foot}</p> : null}
        </div>
      )}
    </section>
  );
}
