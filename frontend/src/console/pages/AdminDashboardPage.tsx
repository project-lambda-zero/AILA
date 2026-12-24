/**
 * AdminDashboardPage -- bespoke platform dashboard (req 42).
 *
 * Renders the real values `GET /dashboard` already computes
 * (`api/routers/dashboard.py`): total systems + finding severity distribution
 * + a weighted risk score with the arithmetic shown, the per-module dashboard
 * contributions the platform collects via `dashboard_providers()`, and the
 * 30-day workflow-closure count. One operator+ read call, no mutation.
 *
 * Honesty: the backend sets `online_systems == total_systems` (no live ping),
 * so there is deliberately no "online" card here -- surfacing one would imply a
 * probe that does not run. Every number rendered is a field the backend
 * returned; nothing is derived or trended.
 */

import { useQuery } from "@tanstack/react-query";
import type { JSX, ReactNode } from "react";

import { ApiError, apiFetchEnvelope } from "../../api/client";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "cn";
import type { WindowChromeProps } from "../contract";
import { moduleLabel } from "../nav";
import { ConsoleWindow } from "../window";
import StructuredValue from "./StructuredValue";

/* ------------------------------- types ----------------------------------- */

interface FleetStats {
  total_systems: number;
  online_systems: number;
  total_findings: number;
  critical_findings: number;
  high_findings: number;
  medium_findings: number;
  low_findings: number;
}

interface DashboardData {
  risk_score: number;
  fleet_stats: FleetStats;
  module_data: Record<string, unknown>;
  generated_at: string;
}

interface DashboardEnvelope {
  data: DashboardData;
  meta?: { closed_last_30d?: number };
}

/* ------------------------- severity color language ----------------------- */

// A four-hue ramp drawn from the existing globals.css semantic tokens (the
// same palette badges.tsx `severity` reads: status-err / status-warn /
// status-signal / status-info). The bar segments and the legend swatches both
// read this one map, so they agree by construction.
const SEV: { key: keyof FleetStats; label: string; color: string }[] = [
  { key: "critical_findings", label: "critical", color: "var(--status-err)" },
  { key: "high_findings", label: "high", color: "var(--status-warn)" },
  { key: "medium_findings", label: "medium", color: "var(--status-signal)" },
  { key: "low_findings", label: "low", color: "var(--status-info)" },
];

/* ------------------------------- styles ---------------------------------- */

const sectionTitle = "font-mono text-xs uppercase tracking-[0.16em] text-muted-foreground";
const cardGrid = "grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-3";
const card = "min-w-0 gap-1 rounded-md bg-card/85 py-3";
const cardLabel = "font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground";
const bigNumber = "font-[var(--font-display)] text-3xl leading-none tabular-nums text-foreground";
const caption = "font-mono text-sm leading-relaxed text-muted-foreground";
const panel = "gap-3 rounded-md bg-card/85 py-3";
const moduleGrid = "grid grid-cols-[repeat(auto-fit,minmax(280px,1fr))] gap-3";
const emptyNote = "font-mono text-sm tracking-[0.03em] text-muted-foreground";
const footerLine = "border-t border-border pt-3 font-mono text-sm leading-relaxed tracking-[0.03em] text-muted-foreground";

/* ------------------------------ helpers ---------------------------------- */

function apiErrMessage(err: unknown): string {
  if (err instanceof ApiError) {
    // The backend HTTPException detail arrives as a `{"detail": "..."}` body;
    // surface the detail verbatim (spec: 403 shows the backend detail).
    try {
      const parsed: unknown = JSON.parse(err.message);
      if (parsed && typeof parsed === "object" && "detail" in parsed) {
        const detail = parsed.detail;
        if (typeof detail === "string" && detail.trim() !== "") return detail;
      }
    } catch {
      /* body was not JSON -- fall through to the raw message */
    }
    return err.message || `HTTP ${err.status}`;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

function fmtInt(n: number): string {
  return Number.isFinite(n) ? Math.trunc(n).toLocaleString() : "\u2014";
}

// Band the 0-10 risk score into the same semantic hues the severity ramp uses.
// This colors the computed score; it does not alter or invent it.
function riskColor(score: number): string {
  if (score >= 7) return "text-[var(--status-err-text)]";
  if (score >= 4) return "text-[var(--status-warn-text)]";
  return "text-[var(--status-ok-text)]";
}

/* ---------------------------- sub-renderers ------------------------------ */

function Panel({ title, children }: { title: string; children: ReactNode }): JSX.Element {
  return (
    <Card className={panel}>
      <CardHeader className="px-4"><CardTitle className={sectionTitle}>{title}</CardTitle></CardHeader>
      <CardContent className="flex flex-col gap-3 px-4">{children}</CardContent>
    </Card>
  );
}

function MetricCard({ label, value, children, className, title }: {
  label: string;
  value: ReactNode;
  children: ReactNode;
  className?: string;
  title?: string;
}): JSX.Element {
  return (
    <Card className={card} title={title}>
      <CardHeader className="px-4"><CardTitle className={cardLabel}>{label}</CardTitle></CardHeader>
      <CardContent className="flex flex-col gap-1 px-4">
        <span className={cn(bigNumber, className)}>{value}</span>
        <span className={cn(caption, "flex flex-col gap-1")}>{children}</span>
      </CardContent>
    </Card>
  );
}

function SeverityDistribution({ stats }: { stats: FleetStats }): JSX.Element {
  const segTotal = SEV.reduce((sum, s) => sum + Math.max(0, Number(stats[s.key]) || 0), 0);
  return (
    <Panel title="severity distribution">
      {segTotal === 0 ? (
        <div className={emptyNote}>no findings recorded across registered modules.</div>
      ) : (
        <>
          <div className="flex h-[18px] w-full overflow-hidden rounded-sm border border-border bg-muted/30" role="img" aria-label={`Findings by severity: ${SEV.map((s) => `${s.label} ${Number(stats[s.key]) || 0}`).join(", ")}`}>
            {SEV.map((s) => {
              const count = Math.max(0, Number(stats[s.key]) || 0);
              if (count === 0) return null;
              return (
                <div
                  key={s.key}
                  title={`${s.label}: ${count}`}
                  className="h-full"
                  style={{ width: `${(count / segTotal) * 100}%`, background: s.color }}
                />
              );
            })}
          </div>
          <div className="flex flex-wrap gap-4">
            {SEV.map((s) => (
              <span key={s.key} className="inline-flex items-center gap-2 font-mono text-sm text-muted-foreground">
                <span className="size-2.5 shrink-0 rounded-sm" style={{ background: s.color }} />
                {s.label} <span className="tabular-nums text-foreground">{fmtInt(Number(stats[s.key]) || 0)}</span>
              </span>
            ))}
          </div>
        </>
      )}
    </Panel>
  );
}

function ModuleContributions({ moduleData }: { moduleData: Record<string, unknown> }): JSX.Element {
  const entries = Object.entries(moduleData);
  if (entries.length === 0) {
    return (
      <Panel title="module contributions">
        <div className={emptyNote}>no module dashboard providers reported this run.</div>
      </Panel>
    );
  }
  // Group `{module_id}.{provider}` keys under their module_id.
  const groups = new Map<string, { provider: string; value: unknown }[]>();
  for (const [key, value] of entries) {
    const dot = key.indexOf(".");
    const moduleId = dot >= 0 ? key.slice(0, dot) : key;
    const provider = dot >= 0 ? key.slice(dot + 1) : key;
    const list = groups.get(moduleId) ?? [];
    list.push({ provider, value });
    groups.set(moduleId, list);
  }
  return (
    <div className="flex flex-col gap-4">
      <span className={sectionTitle}>module contributions</span>
      {[...groups.entries()].map(([moduleId, providers]) => (
        <div key={moduleId} className="flex flex-col gap-2">
          <span className="font-mono text-xs uppercase tracking-[0.1em] text-muted-foreground">{moduleLabel(moduleId)}</span>
          <div className={moduleGrid}>
            {providers.map(({ provider, value }) => (
              <Card key={provider} className={card}>
                <CardHeader className="px-4"><CardTitle className="break-words font-mono text-sm font-normal tracking-[0.06em] text-muted-foreground">{provider}</CardTitle></CardHeader>
                <CardContent className="px-4"><StructuredValue value={value} /></CardContent>
              </Card>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/* --------------------------------- page ---------------------------------- */

export default function AdminDashboardPage(props: WindowChromeProps): JSX.Element {
  const { windowId, title, isFocused, onFocus, onBack, onMinimize, isFullscreen, onToggleFullscreen } = props;
  const q = useQuery({
    queryKey: ["admin", "dashboard"],
    queryFn: () => apiFetchEnvelope<DashboardEnvelope>("/dashboard"),
    retry: false,
  });

  const statusStrip = (
    <>
      <span className="flex items-center bg-primary px-3 font-bold tracking-[0.14em] text-primary-foreground">admin &middot; platform</span>
      <span className="flex items-center px-3 tracking-[0.03em] text-muted-foreground normal-case">GET /dashboard</span>
      <span className="flex-1" />
    </>
  );

  let content: JSX.Element;
  if (q.isLoading && q.data === undefined) {
    content = (
      <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground" aria-busy="true">
        <Spinner /><span>Loading dashboard…</span>
      </div>
    );
  } else if (q.isError) {
    content = (
      <Alert variant="destructive" className="m-4">
        <AlertTitle>Could not load the dashboard</AlertTitle>
        <AlertDescription>{apiErrMessage(q.error)}</AlertDescription>
        <Button className="mt-2 w-fit" type="button" variant="ghost" size="sm" disabled={q.isFetching} onClick={() => void q.refetch()}>
          Retry dashboard query
        </Button>
      </Alert>
    );
  } else if (!q.data) {
    content = <Empty className="m-4"><EmptyHeader><EmptyTitle>No dashboard data returned.</EmptyTitle></EmptyHeader></Empty>;
  } else {
    const data = q.data.data;
    const stats = data.fleet_stats;
    const closed = q.data.meta?.closed_last_30d ?? 0;
    const c = stats.critical_findings;
    const h = stats.high_findings;
    const m = stats.medium_findings;
    const l = stats.low_findings;
    const riskArith =
      stats.total_findings > 0
        ? `(${c}\u00d710 + ${h}\u00d77 + ${m}\u00d74 + ${l}\u00d71) / ${stats.total_findings}`
        : "no findings \u2014 score is 0";
    const gen = new Date(data.generated_at);
    const generatedLabel = Number.isNaN(gen.getTime()) ? data.generated_at : gen.toLocaleString();
    content = (
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="flex flex-col gap-4 p-4">
          <div className={cardGrid}>
            <MetricCard label="systems" value={fmtInt(stats.total_systems)}>registered managed systems</MetricCard>
            <MetricCard label="findings" value={fmtInt(stats.total_findings)}>across registered modules</MetricCard>
            <MetricCard label="risk score" value={data.risk_score} className={riskColor(data.risk_score)} title={riskArith}>
              weighted from severity distribution
              <span className="break-words text-muted-foreground">{riskArith}</span>
            </MetricCard>
            <MetricCard label="closed (30d)" value={fmtInt(closed)}>closed via workflow (last 30 days)</MetricCard>
          </div>

          <SeverityDistribution stats={stats} />
          <ModuleContributions moduleData={data.module_data} />

          <div className={footerLine}>
            generated {generatedLabel} &middot; closed_last_30d: {fmtInt(closed)} (closed via workflow, last 30 days)
          </div>
        </div>
      </div>
    );
  }

  return (
    <ConsoleWindow
      id={windowId}
      kind="page"
      title={title}
      isFullscreen={isFullscreen}
      isFocused={isFocused}
      onFocus={onFocus}
      onClose={onBack}
      onMinimize={onMinimize}
      onToggleFullscreen={onToggleFullscreen}
      footerExtras={statusStrip}
    >
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border bg-card px-4 py-2 text-sm uppercase tracking-[0.12em] text-muted-foreground">
        <span className="size-2.5 rounded-sm bg-primary shadow-[0_0_7px_var(--primary)]" aria-hidden="true" />
        <span className="font-[var(--font-display)] tracking-[0.16em] text-foreground">admin &middot; dashboard</span>
        <span className="normal-case tracking-[0.04em] text-muted-foreground">fleet posture &mdash; systems, findings, risk, module contributions</span>
        <span className="flex-1" />
        <Button type="button" variant="outline" size="sm" onClick={() => void q.refetch()} disabled={q.isFetching}>
          {q.isFetching ? <Spinner aria-hidden="true" /> : null}
          {q.isFetching ? "refreshing…" : "refresh"}
        </Button>
      </header>

      <main className="flex min-h-0 flex-1 flex-col">{content}</main>
    </ConsoleWindow>
  );
}
