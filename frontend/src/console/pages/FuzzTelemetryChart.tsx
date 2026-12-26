/**
 * Time-series chart for one fuzz campaign's telemetry
 * (GET /vr/fuzz/campaigns/{id}/telemetry). One metric at a time, picked from
 * a segmented control; inline SVG polyline with HTML axis labels so text never
 * scales with the stretched viewBox. SVG stroke/fill do not resolve CSS
 * var(), so the line color is read from the computed theme custom property.
 */

import { useState } from "react";
import type { CSSProperties, JSX } from "react";

import { useFuzzTelemetry, type FuzzTelemetryPoint } from "../../api/fuzz";
import { css } from "../css";
import { QueryState } from "../ui";
import { StatusBadge } from "./badges";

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
  crashes_found: { label: "crashes", colorVar: "--accent", format: (v) => compact.format(v) },
  total_execs: { label: "total execs", colorVar: "--status-warn", format: (v) => compact.format(v) },
} satisfies Record<MetricKey, MetricSpec>;

const METRIC_KEYS: MetricKey[] = ["execs_per_sec", "coverage_pct", "corpus_size", "crashes_found", "total_execs"];

const VIEW_W = 600;
const VIEW_H = 160;

const LABEL_CSS: CSSProperties = css("font-family:var(--font-sans);font-size:var(--text-meta);line-height:var(--line-height-body);color:var(--text-muted);");
const LIVE_STATE_CSS: CSSProperties = css("font-family:var(--font-sans);font-size:var(--text-body);line-height:var(--line-height-body);color:var(--text-primary);");

const SEG_BTN_CSS = (active: boolean): CSSProperties =>
  css(
    `min-height:var(--control-h);padding:var(--space-1) var(--space-3);border:1px solid ${active ? "var(--accent)" : "var(--border-soft)"};background:${active ? "var(--surface-hover)" : "var(--surface-sunk)"};color:var(--text-primary);font-family:var(--font-sans);font-size:var(--text-body);cursor:pointer;border-radius:var(--radius-sm);`,
  );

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

  if (q.isLoading && !q.data) return <QueryState loading />;
  if (q.isError && points.length === 0) {
    return <QueryState error={q.error} onRetry={() => { void q.refetch(); }} />;
  }
  if (!q.isError && points.length === 0) {
    return (
      <QueryState
        empty
        emptyTitle="No telemetry yet"
        emptyText="No telemetry samples have been recorded for this campaign."
      />
    );
  }

  const spec: MetricSpec = METRICS[metric];
  const data = series(points, metric);
  const latest = data.length > 0 ? data[data.length - 1] : null;

  let plot: JSX.Element;
  if (data.length === 0) {
    plot = (
      <QueryState
        empty
        emptyTitle={`No ${spec.label} values`}
        emptyText="Choose another metric; the recorded samples do not contain values for this one."
      />
    );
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
    const grid = themeColor("--border-faint");
    plot = (
      <div style={css("display:grid;grid-template-columns:auto minmax(0,1fr);gap:var(--space-1) var(--space-2);min-width:0;")}>
        <div style={{ ...LABEL_CSS, display: "flex", flexDirection: "column", justifyContent: "space-between", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
          <span>{spec.format(vMax)}</span>
          <span>{spec.format(vMin)}</span>
        </div>
        <svg
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`${spec.label} over ${data.length} samples${latest ? `; latest value ${spec.format(latest.v)}` : ""}`}
          style={{ width: "100%", height: 160, display: "block", minWidth: 0 }}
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
            <circle cx={x(data[0].t)} cy={y(data[0].v)} r={4} fill={stroke} />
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
        <div style={{ ...LABEL_CSS, display: "flex", flexWrap: "wrap", gap: "var(--space-2)", justifyContent: "space-between" }}>
          <time dateTime={new Date(t0).toISOString()}>{TIME_FMT.format(t0)}</time>
          <time dateTime={new Date(t1).toISOString()}>{TIME_FMT.format(t1)}</time>
        </div>
      </div>
    );
  }

  return (
    <div style={css("display:flex;flex-direction:column;gap:var(--space-3);min-width:0;font-family:var(--font-sans);")}>
      <div role="group" aria-label="Telemetry metric" style={css("display:flex;flex-wrap:wrap;align-items:center;gap:var(--space-2);")}>
        {METRIC_KEYS.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={metric === k}
            onClick={() => setMetric(k)}
            style={SEG_BTN_CSS(metric === k)}
          >
            {METRICS[k].label}
          </button>
        ))}
      </div>
      <div style={{ ...LABEL_CSS, display: "flex", flexWrap: "wrap", gap: "var(--space-2)" }}>
        <span>{points.length} samples</span>
        {latest ? <span style={css("font-size:var(--text-body);color:var(--text-primary);")}>Latest {spec.label}: {spec.format(latest.v)}</span> : null}
        {live ? <StatusBadge value="live" tone="live" /> : <StatusBadge value="not live" tone="muted" />}
        {q.isFetching ? <span style={LIVE_STATE_CSS}>Refreshing…</span> : null}
      </div>
      {q.isError ? (
        <>
          <QueryState error={q.error} onRetry={() => { void q.refetch(); }} />
          <p style={{ ...LIVE_STATE_CSS, margin: 0 }}>Showing the last loaded telemetry.</p>
        </>
      ) : null}
      {plot}
    </div>
  );
}
