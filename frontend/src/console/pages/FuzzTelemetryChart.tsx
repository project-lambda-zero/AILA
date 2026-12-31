/**
 * Time-series chart for one fuzz campaign's telemetry
 * (GET /vr/fuzz/campaigns/{id}/telemetry). One metric at a time, picked from
 * a segmented control; inline SVG polyline with HTML axis labels so text never
 * scales with the stretched viewBox. Every plotted sample is also available
 * through keyboard/pointer inspection and an exact-value table/CSV export.
 */

import { useMemo, useState } from "react";
import type { JSX, KeyboardEvent } from "react";

import { useFuzzTelemetry, type FuzzTelemetryPoint } from "../../api/fuzz";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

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
const RANGE_OPTIONS = [25, 50, 100] as const;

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
  const [range, setRange] = useState<number | null>(null);
  const [selectedT, setSelectedT] = useState<number | null>(null);
  const [newestFirst, setNewestFirst] = useState(false);
  const q = useFuzzTelemetry(campaignId, live);
  const points = q.data ?? [];
  const spec: MetricSpec = METRICS[metric];
  const data = useMemo(() => series(points, metric), [points, metric]);
  const rangedData = useMemo(() => range === null ? data : data.slice(-range), [data, range]);
  const tableData = useMemo(
    () => newestFirst ? [...rangedData].reverse() : rangedData,
    [rangedData, newestFirst],
  );
  const selected = selectedT === null ? null : rangedData.find((point) => point.t === selectedT) ?? null;
  const latest = data.length > 0 ? data[data.length - 1] : null;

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

  let plot: JSX.Element;
  if (rangedData.length === 0) {
    plot = <div className="font-mono text-[13px] text-muted-foreground">no {spec.label} values in the recorded samples.</div>;
  } else {
    const t0 = rangedData[0].t;
    const t1 = rangedData[rangedData.length - 1].t;
    let vMin = Math.min(...rangedData.map((d) => d.v));
    let vMax = Math.max(...rangedData.map((d) => d.v));
    if (vMin === vMax) {
      vMin -= 1;
      vMax += 1;
    }
    const x = (t: number): number => (t1 === t0 ? VIEW_W / 2 : ((t - t0) / (t1 - t0)) * VIEW_W);
    const y = (v: number): number => VIEW_H - ((v - vMin) / (vMax - vMin)) * VIEW_H;
    const pts = rangedData.map((d) => `${x(d.t).toFixed(1)},${y(d.v).toFixed(1)}`).join(" ");
    const stroke = themeColor(spec.colorVar);
    const grid = themeColor("--border");
    const inspectWithKey = (event: KeyboardEvent<SVGCircleElement>, timestamp: number): void => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        setSelectedT(timestamp);
      }
    };
    plot = (
      <div className="grid min-w-0 grid-cols-[auto_1fr] gap-x-2 gap-y-1">
        <div className="flex flex-col justify-between text-right font-mono text-xs text-muted-foreground">
          <span>{spec.format(vMax)}</span>
          <span>{spec.format(vMin)}</span>
        </div>
        <svg
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          preserveAspectRatio="none"
          role="group"
          aria-label={`${spec.label} over ${rangedData.length} samples; focus a point to inspect its exact value`}
          className="block h-40 w-full min-w-0"
        >
          <title>{`${spec.label} from ${TIME_FMT.format(t0)} to ${TIME_FMT.format(t1)}`}</title>
          {[0, 0.5, 1].map((fraction) => (
            <line
              key={fraction}
              x1={0}
              x2={VIEW_W}
              y1={fraction * VIEW_H}
              y2={fraction * VIEW_H}
              stroke={grid}
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {rangedData.length > 1 ? (
            <polyline
              points={pts}
              fill="none"
              stroke={stroke}
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
              strokeLinejoin="round"
            />
          ) : null}
          {rangedData.map((point) => {
            const iso = new Date(point.t).toISOString();
            return (
              <circle
                key={point.t}
                cx={x(point.t)}
                cy={y(point.v)}
                r={5}
                fill={selectedT === point.t ? stroke : "transparent"}
                stroke={selectedT === point.t ? stroke : "transparent"}
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
                role="button"
                tabIndex={0}
                aria-label={`Inspect ${spec.label} ${point.v} at ${iso}`}
                onFocus={() => setSelectedT(point.t)}
                onMouseEnter={() => setSelectedT(point.t)}
                onClick={() => setSelectedT(point.t)}
                onKeyDown={(event) => inspectWithKey(event, point.t)}
              />
            );
          })}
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
        {METRIC_KEYS.map((key) => (
          <Button
            key={key}
            type="button"
            size="sm"
            variant={metric === key ? "default" : "outline"}
            aria-pressed={metric === key}
            onClick={() => setMetric(key)}
          >
            {METRICS[key].label}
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
      <div role="group" aria-label="Telemetry range" className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-xs text-muted-foreground">Chart range</span>
        <Button type="button" size="sm" variant={range === null ? "default" : "outline"} aria-pressed={range === null} onClick={() => setRange(null)}>All samples</Button>
        {RANGE_OPTIONS.map((count) => (
          <Button key={count} type="button" size="sm" variant={range === count ? "default" : "outline"} aria-pressed={range === count} onClick={() => setRange(count)}>
            Latest {count}
          </Button>
        ))}
      </div>
      {q.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Showing the last loaded telemetry</AlertTitle>
          <AlertDescription>{q.error.message}</AlertDescription>
          <AlertAction><Button type="button" variant="outline" size="sm" disabled={q.isFetching} onClick={() => void q.refetch()}>Retry telemetry</Button></AlertAction>
        </Alert>
      ) : null}
      {plot}
      <output className="min-h-6 font-mono text-sm text-foreground" aria-live="polite" aria-label="Selected telemetry sample">
        {selected
          ? <><time dateTime={new Date(selected.t).toISOString()}>{new Date(selected.t).toISOString()}</time>{` · ${spec.label} = ${selected.v}`}</>
          : "Focus, hover, or select a chart point or table row to inspect an exact sample."}
      </output>
      {rangedData.length > 0 ? (
        <details className="rounded-md border border-border bg-card p-2">
          <summary className="cursor-pointer text-sm font-medium">Exact {spec.label} samples ({rangedData.length})</summary>
          <div className="mt-2 flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                const lines = rangedData.map((point) => `${new Date(point.t).toISOString()},${point.v}`);
                const blob = new Blob([["measured_at,value", ...lines].join("\r\n")], { type: "text/csv;charset=utf-8" });
                const url = URL.createObjectURL(blob);
                const anchor = document.createElement("a");
                anchor.href = url;
                anchor.download = `fuzz-${campaignId}-${metric}.csv`;
                anchor.click();
                URL.revokeObjectURL(url);
              }}
            >
              Download chart samples as CSV
            </Button>
          </div>
          <div role="region" aria-label={`Exact ${spec.label} samples`} tabIndex={0} className="mt-2 max-h-64 overflow-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col"><Button type="button" variant="ghost" size="sm" onClick={() => setNewestFirst((value) => !value)}>Timestamp {newestFirst ? "↓" : "↑"}</Button></TableHead>
                  <TableHead scope="col" className="text-right">Exact value</TableHead>
                  <TableHead scope="col">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tableData.map((point) => {
                  const iso = new Date(point.t).toISOString();
                  return (
                    <TableRow key={point.t} data-state={selectedT === point.t ? "selected" : undefined}>
                      <TableCell><time dateTime={iso}>{iso}</time></TableCell>
                      <TableCell className="text-right font-mono tabular-nums">{point.v}</TableCell>
                      <TableCell><Button type="button" variant="ghost" size="sm" onClick={() => setSelectedT(point.t)}>Inspect {spec.label} at {iso}</Button></TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </details>
      ) : null}
    </div>
  );
}
