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
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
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
  if (err instanceof Error && err.message) {
    try {
      const parsed: unknown = JSON.parse(err.message);
      if (typeof parsed === "string") return parsed;
      if (parsed && typeof parsed === "object") {
        const detail = "detail" in parsed ? parsed.detail : null;
        const message = "message" in parsed ? parsed.message : null;
        if (typeof detail === "string") return detail;
        if (typeof message === "string") return message;
      }
    } catch {
      // Plain-text errors are already readable.
    }
    return err.message;
  }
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
  const height = props.height ?? 190;
  if (points.length === 0) {
    return (
      <Empty style={{ minHeight: height }}>
        <EmptyHeader><EmptyTitle>no spend recorded in this window</EmptyTitle></EmptyHeader>
      </Empty>
    );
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
      <div role="region" aria-label="Spend chart" tabIndex={0} className="max-w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="block h-auto w-full"
          style={{ minWidth: width }}
          preserveAspectRatio="xMidYMid meet"
          role="img"
          aria-label="spend over time"
        >
          <desc>{summary}</desc>
          <line x1={padL} y1={height - padB} x2={width - padR} y2={height - padB} stroke={CHART.grid} strokeWidth={1} />
          {points.map((point, index) => {
            const barHeight = (point.value / max) * (height - padB - padT);
            const x = padL + index * bandW + (bandW - barW) / 2;
            const y = height - padB - barHeight;
            return (
              <g key={`${point.label}-${index}`}>
                <rect x={x} y={y} width={barW} height={Math.max(0, barHeight)} fill={CHART.accent} rx={2}>
                  <title>{`${point.label}: ${fmtUsd(point.value)}`}</title>
                </rect>
                <text
                  x={padL + index * bandW + bandW / 2}
                  y={height - padB + 24}
                  fill={CHART.axis}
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
      <details>
        <summary className="cursor-pointer text-sm text-muted-foreground">View exact spend values</summary>
        <div role="region" aria-label="Exact spend values" tabIndex={0} className="max-w-full overflow-x-auto rounded-md border border-border">
          <Table>
            <TableCaption className="sr-only">Exact monthly spend values</TableCaption>
            <TableHeader><TableRow><TableHead scope="col">Month</TableHead><TableHead scope="col" className="text-right">Cost</TableHead></TableRow></TableHeader>
            <TableBody>
              {points.map((point, index) => (
                <TableRow key={`${point.label}-value-${index}`}>
                  <TableCell className="font-medium">{point.label}</TableCell>
                  <TableCell className="text-right">{fmtUsd(point.value)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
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
            const dimension = props.title.replace(/^by\s+/i, "");
            const callCount = item.count == null
              ? null
              : `${fmtInt(item.count)} ${item.count === 1 ? "call" : "calls"}`;
            return (
              <Button
                key={item.key}
                type="button"
                variant="ghost"
                disabled={!props.onPick}
                onClick={() => props.onPick?.(item.key)}
                aria-pressed={active}
                aria-label={props.onPick
                  ? `Filter by ${dimension}: ${item.label}. Cost ${fmtUsd(item.value)}${callCount ? `, ${callCount}` : ""}.`
                  : undefined}
                className={`grid h-auto w-full grid-cols-[minmax(90px,150px)_1fr_minmax(90px,auto)] items-center gap-2 whitespace-normal rounded-md border px-2 py-1 text-left ${active ? "border-primary bg-primary/10" : "border-transparent"}`}
              >
                <span className="overflow-hidden text-ellipsis whitespace-nowrap font-mono text-[13px]" title={item.label}>
                  {item.label}
                </span>
                <span className="h-2 overflow-hidden rounded-sm bg-muted">
                  <span className="block h-full bg-primary/70" style={{ width: `${pct}%` }} />
                </span>
                <span className="text-right whitespace-nowrap font-mono text-[13px] text-muted-foreground">
                  {fmtUsd(item.value)}{callCount ? ` · ${callCount}` : ""}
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
