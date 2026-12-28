/**
 * Time-series chart for one fuzz campaign's telemetry
 * (GET /vr/fuzz/campaigns/{id}/telemetry). One metric at a time, picked from
 * a segmented control; inline SVG polyline with HTML axis labels so text never
 * scales with the stretched viewBox. SVG stroke/fill do not resolve CSS
 * var(), so the line color is read from the computed theme custom property.
 */

import { useState } from "react";
import type { JSX } from "react";

import { useFuzzTelemetry, type FuzzTelemetryPoint } from "../../api/fuzz";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";

type MetricKey = "execs_per_sec" | "coverage_pct" | "corpus_size" | "crashes_found" | "total_execs";

interface MetricSpec {
  label: string;
  /** Theme custom property the line is drawn in. */
  colorVar: string;
  format: (v: number) => string;
}

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

const METRICS = {
  execs_per_sec: { label: "exec/s", colorVar: "--status-info", format: (v) => compact.format(v) },
  coverage_pct: { label: "coverage %", colorVar: "--status-ok", format: (v) => `${v.toFixed(2)}%` },
  corpus_size: { label: "corpus", colorVar: "--status-signal", format: (v) => compact.format(v) },
  crashes_found: { label: "crashes", colorVar: "--primary", format: (v) => compact.format(v) },
  total_execs: { label: "total execs", colorVar: "--status-warn", format: (v) => compact.format(v) },
} satisfies Record<MetricKey, MetricSpec>;

const METRIC_KEYS: MetricKey[] = ["execs_per_sec", "coverage_pct", "corpus_size", "crashes_found", "total_execs"];

const VIEW_W = 600;
const VIEW_H = 160;

/** Resolve a theme custom property to a concrete color string for SVG. */
function themeColor(name: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || "currentColor";
}

function series(points: FuzzTelemetryPoint[], key: MetricKey): { t: number; v: number }[] {
  const out: { t: number; v: number }[] = [];
  for (const p of points) {
    const v = p[key];
    const t = Date.parse(p.measured_at);
    if (v !== null && Number.isFinite(t)) out.push({ t, v });
  }
  return out;
}

const TIME_FMT = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export interface FuzzTelemetryChartProps {
  campaignId: string;
  /** Poll for new samples (the campaign is running). */
  live: boolean;
}

export default function FuzzTelemetryChart({ campaignId, live }: FuzzTelemetryChartProps): JSX.Element {
  const [metric, setMetric] = useState<MetricKey>("execs_per_sec");
  const q = useFuzzTelemetry(campaignId, live);
  const points = q.data ?? [];

  if (q.isLoading && !q.data) {
    return (
      <div className="flex items-center gap-2 font-mono text-[13px] text-muted-foreground" role="status">
        <Spinner aria-label="Loading telemetry" />
        <span>loading telemetry…</span>
      </div>
    );
  }
  if (q.isError && points.length === 0) {
    return (
      <Alert variant="destructive">
        <AlertTitle>could not load telemetry</AlertTitle>
        <AlertDescription>{q.error.message}</AlertDescription>
        <AlertAction><Button type="button" variant="outline" size="sm" disabled={q.isFetching} onClick={() => void q.refetch()}>Retry telemetry</Button></AlertAction>
      </Alert>
    );
  }
  if (!q.isError && points.length === 0) {
    return (
      <Empty className="gap-0 border-0 p-3">
        <EmptyDescription>no telemetry samples recorded for this campaign yet.</EmptyDescription>
      </Empty>
    );
  }

  const spec: MetricSpec = METRICS[metric];
  const data = series(points, metric);
  const latest = data.length > 0 ? data[data.length - 1] : null;

  let plot: JSX.Element;
  if (data.length === 0) {
    plot = <div className="font-mono text-[13px] text-muted-foreground">no {spec.label} values in the recorded samples.</div>;
  } else {
    const t0 = data[0].t;
    const t1 = data[data.length - 1].t;
    let vMin = Math.min(...data.map((d) => d.v));
    let vMax = Math.max(...data.map((d) => d.v));
    if (vMin === vMax) {
      vMin -= 1;
      vMax += 1;
    }
    const x = (t: number): number => (t1 === t0 ? VIEW_W / 2 : ((t - t0) / (t1 - t0)) * VIEW_W);
    const y = (v: number): number => VIEW_H - ((v - vMin) / (vMax - vMin)) * VIEW_H;
    const pts = data.map((d) => `${x(d.t).toFixed(1)},${y(d.v).toFixed(1)}`).join(" ");
    const stroke = themeColor(spec.colorVar);
    const grid = themeColor("--border");
    plot = (
      <div className="grid min-w-0 grid-cols-[auto_1fr] gap-x-2 gap-y-1">
        <div className="flex flex-col justify-between text-right font-mono text-xs text-muted-foreground">
          <span>{spec.format(vMax)}</span>
          <span>{spec.format(vMin)}</span>
        </div>
        <svg
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`${spec.label} over ${data.length} samples${latest ? `; latest value ${spec.format(latest.v)}` : ""}`}
          className="block h-40 w-full min-w-0"
        >
          <title>{`${spec.label} from ${TIME_FMT.format(t0)} to ${TIME_FMT.format(t1)}`}</title>
          {[0, 0.5, 1].map((f) => (
            <line
              key={f}
              x1={0}
              x2={VIEW_W}
              y1={f * VIEW_H}
              y2={f * VIEW_H}
              stroke={grid}
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {data.length === 1 ? (
            <circle cx={x(data[0].t)} cy={y(data[0].v)} r={3} fill={stroke} />
          ) : (
            <polyline
              points={pts}
              fill="none"
              stroke={stroke}
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
              strokeLinejoin="round"
            />
          )}
        </svg>
        <span />
        <div className="flex flex-wrap justify-between gap-2 font-mono text-xs text-muted-foreground">
          <time dateTime={new Date(t0).toISOString()}>{TIME_FMT.format(t0)}</time>
          <time dateTime={new Date(t1).toISOString()}>{TIME_FMT.format(t1)}</time>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div role="group" aria-label="Telemetry metric" className="flex flex-wrap items-center gap-1.5">
        {METRIC_KEYS.map((k) => (
          <Button
            key={k}
            type="button"
            size="sm"
            variant={metric === k ? "default" : "outline"}
            aria-pressed={metric === k}
            onClick={() => setMetric(k)}
          >
            {METRICS[k].label}
          </Button>
        ))}
        <span className="flex-1" />
        <span className="font-mono text-[13px] text-muted-foreground">
          {points.length} samples
          {latest ? ` · latest ${spec.format(latest.v)}` : ""}
          {live ? ` · live` : ""}
          {q.isFetching ? ` · refreshing` : ""}
        </span>
      </div>
      {q.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Showing the last loaded telemetry</AlertTitle>
          <AlertDescription>{q.error.message}</AlertDescription>
          <AlertAction><Button type="button" variant="outline" size="sm" disabled={q.isFetching} onClick={() => void q.refetch()}>Retry telemetry</Button></AlertAction>
        </Alert>
      ) : null}
      {plot}
    </div>
  );
}
