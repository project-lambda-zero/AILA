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
import type { CSSProperties, JSX } from "react";

import { apiFetchEnvelope } from "../../api/client";
import type { WindowChromeProps } from "../contract";
import { css } from "../css";
import { Panel, QueryState } from "../ui";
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

// The bar segments and legend swatches share this one semantic-token map.
const SEV: { key: keyof FleetStats; label: string; color: string }[] = [
  { key: "critical_findings", label: "Critical", color: "var(--status-signal)" },
  { key: "high_findings", label: "High", color: "var(--status-warn)" },
  { key: "medium_findings", label: "Medium", color: "var(--status-info)" },
  { key: "low_findings", label: "Low", color: "var(--text-muted)" },
];

/* ------------------------------- styles ---------------------------------- */

const scroll: CSSProperties = css("flex:1;min-height:0;overflow:auto;");
const body: CSSProperties = css(
  "display:flex;flex-direction:column;gap:var(--space-4);padding:var(--space-4);min-width:0;",
);
const prose: CSSProperties = css(
  "margin:0;max-width:var(--content-measure);font-family:var(--font-sans);font-size:var(--text-prose);line-height:var(--line-height-body);color:var(--text-muted);",
);
const cardGrid: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 12rem), 1fr))",
  gap: "var(--space-3)",
  minWidth: 0,
};
const card: CSSProperties = css(
  "display:flex;flex-direction:column;gap:var(--space-1);padding:var(--space-3);border:1px solid var(--border-soft);border-radius:var(--radius-sm);background:var(--surface-card);min-width:0;",
);
const cardLabel: CSSProperties = css(
  "font-family:var(--font-sans);font-size:var(--text-body);font-weight:var(--weight-semibold);color:var(--text-muted);",
);
const bigNumber: CSSProperties = css(
  "font-family:var(--font-display);font-size:30px;line-height:1.1;color:var(--text-primary);font-variant-numeric:tabular-nums;",
);
const caption: CSSProperties = css(
  "font-family:var(--font-sans);font-size:var(--text-meta);line-height:var(--line-height-body);color:var(--text-muted);",
);
const chartStack: CSSProperties = css("display:flex;flex-direction:column;gap:var(--space-3);min-width:0;");
const barTrack: CSSProperties = css(
  "display:flex;width:100%;height:20px;border:1px solid var(--border-soft);border-radius:var(--radius-xs);overflow:hidden;background:var(--surface-sunk);",
);
const legendRow: CSSProperties = css("display:flex;flex-wrap:wrap;gap:var(--space-3);");
const legendItem: CSSProperties = css(
  "display:inline-flex;align-items:center;gap:var(--space-2);font-family:var(--font-sans);font-size:var(--text-body);color:var(--text-muted);",
);
const swatch: CSSProperties = css("width:12px;height:12px;border-radius:var(--radius-xs);flex:0 0 auto;");
const legendCount: CSSProperties = css("color:var(--text-primary);font-variant-numeric:tabular-nums;");
const moduleStack: CSSProperties = css("display:flex;flex-direction:column;gap:var(--space-4);min-width:0;");
const moduleGroupTitle: CSSProperties = css(
  "margin:0;font-family:var(--font-sans);font-size:var(--text-section);font-weight:var(--weight-semibold);color:var(--text-primary);overflow-wrap:anywhere;",
);
const moduleGrid: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 18rem), 1fr))",
  gap: "var(--space-3)",
  minWidth: 0,
};
const providerCardTitle: CSSProperties = css(
  "margin:0 0 var(--space-2);font-family:var(--font-sans);font-size:var(--text-body);font-weight:var(--weight-semibold);color:var(--text-primary);overflow-wrap:anywhere;",
);
const riskFormula: CSSProperties = css(
  "font-family:var(--font-mono);font-size:var(--text-body);line-height:var(--line-height-body);color:var(--text-muted);overflow-wrap:anywhere;",
);
const footerLine: CSSProperties = css(
  "font-family:var(--font-sans);font-size:var(--text-meta);line-height:var(--line-height-body);color:var(--text-muted);border-top:1px solid var(--border-faint);padding-top:var(--space-3);overflow-wrap:anywhere;",
);
const statusMeta: CSSProperties = css(
  "display:inline-flex;align-items:center;padding:0 var(--space-3);font-size:var(--text-meta);color:var(--text-muted);",
);

/* ------------------------------ helpers ---------------------------------- */

function fmtInt(n: number): string {
  return Number.isFinite(n) ? Math.trunc(n).toLocaleString() : "\u2014";
}

// Band the 0-10 risk score into the same semantic hues the severity ramp uses.
// This colors the computed score; it does not alter or invent it.
function riskColor(score: number): string {
  if (score >= 7) return "var(--status-signal)";
  if (score >= 4) return "var(--status-warn)";
  return "var(--status-ok)";
}

/* ---------------------------- sub-renderers ------------------------------ */

function SeverityDistribution({ stats }: { stats: FleetStats }): JSX.Element {
  const segTotal = SEV.reduce((sum, s) => sum + Math.max(0, Number(stats[s.key]) || 0), 0);
  return (
    <Panel title="Severity distribution">
      <QueryState
        empty={segTotal === 0}
        emptyTitle="No findings recorded"
        emptyText="Registered modules have not reported any findings."
      >
        <div style={chartStack}>
          <div
            style={barTrack}
            role="img"
            aria-label={`Findings by severity: ${SEV.map((s) => `${s.label} ${Number(stats[s.key]) || 0}`).join(", ")}`}
          >
            {SEV.map((s) => {
              const count = Math.max(0, Number(stats[s.key]) || 0);
              if (count === 0) return null;
              return (
                <div
                  key={s.key}
                  title={`${s.label}: ${count}`}
                  style={{ width: `${(count / segTotal) * 100}%`, background: s.color, height: "100%" }}
                />
              );
            })}
          </div>
          <div style={legendRow}>
            {SEV.map((s) => (
              <span key={s.key} style={legendItem}>
                <span style={{ ...swatch, background: s.color }} aria-hidden="true" />
                {s.label} <span style={legendCount}>{fmtInt(Number(stats[s.key]) || 0)}</span>
              </span>
            ))}
          </div>
        </div>
      </QueryState>
    </Panel>
  );
}

function ModuleContributions({ moduleData }: { moduleData: Record<string, unknown> }): JSX.Element {
  const entries = Object.entries(moduleData);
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
    <Panel title="Module contributions">
      <QueryState
        empty={entries.length === 0}
        emptyTitle="No module contributions"
        emptyText="No module dashboard providers reported this run."
      >
        <div style={moduleStack}>
          {[...groups.entries()].map(([moduleId, providers]) => (
            <section key={moduleId} aria-label={`${moduleId} dashboard providers`} style={css("min-width:0;")}>
              <h3 style={moduleGroupTitle}>{moduleId}</h3>
              <div style={moduleGrid}>
                {providers.map(({ provider, value }) => (
                  <article key={provider} style={card}>
                    <h4 style={providerCardTitle}>{provider}</h4>
                    <StructuredValue value={value} />
                  </article>
                ))}
              </div>
            </section>
          ))}
        </div>
      </QueryState>
    </Panel>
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

  const data = q.data?.data;
  const stats = data?.fleet_stats;
  const closed = q.data?.meta?.closed_last_30d ?? 0;
  const riskArith = stats
    ? stats.total_findings > 0
      ? `(${stats.critical_findings}\u00d710 + ${stats.high_findings}\u00d77 + ${stats.medium_findings}\u00d74 + ${stats.low_findings}\u00d71) / ${stats.total_findings}`
      : "No findings \u2014 score is 0"
    : "";
  const gen = data ? new Date(data.generated_at) : null;
  const generatedLabel = data && gen
    ? Number.isNaN(gen.getTime()) ? data.generated_at : gen.toLocaleString()
    : "";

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
      footerExtras={(
        <>
          <span style={{ ...statusMeta, background: "var(--status-ok)", color: "var(--text-on-accent)" }}>
            Admin · platform
          </span>
          <span style={statusMeta}>GET /dashboard</span>
          <span style={{ flex: 1 }} />
        </>
      )}
    >
      <main style={scroll}>
        <div style={body}>
          <Panel
            title="Fleet posture"
            eyebrow="Admin dashboard"
            actions={(
              <button className="ui-button" type="button" onClick={() => void q.refetch()} disabled={q.isFetching} style={{ fontSize: "var(--text-body)" }}>
                {q.isFetching ? "Refreshing\u2026" : "Refresh"}
              </button>
            )}
          >
            <p style={prose}>Systems, findings, weighted risk, and module contributions across the platform.</p>
            <QueryState
              loading={q.isLoading && q.data === undefined}
              error={q.isError ? q.error : null}
              empty={!q.data}
              emptyTitle="No dashboard data"
              emptyText="The dashboard endpoint returned no data. Retry the request."
              onRetry={() => void q.refetch()}
            >
              {data && stats ? (
                <div style={{ ...cardGrid, marginTop: "var(--space-4)" }}>
                  <article style={card}>
                    <span style={cardLabel}>Systems</span>
                    <span style={bigNumber}>{fmtInt(stats.total_systems)}</span>
                    <span style={caption}>Registered managed systems</span>
                  </article>
                  <article style={card}>
                    <span style={cardLabel}>Findings</span>
                    <span style={bigNumber}>{fmtInt(stats.total_findings)}</span>
                    <span style={caption}>Across registered modules</span>
                  </article>
                  <article style={card}>
                    <span style={cardLabel}>Risk score</span>
                    <span style={{ ...bigNumber, color: riskColor(data.risk_score) }}>{data.risk_score}</span>
                    <span style={caption}>Weighted from the severity distribution</span>
                    <span style={riskFormula}>{riskArith}</span>
                  </article>
                  <article style={card}>
                    <span style={cardLabel}>Closed in 30 days</span>
                    <span style={bigNumber}>{fmtInt(closed)}</span>
                    <span style={caption}>Findings closed through the workflow</span>
                  </article>
                </div>
              ) : null}
            </QueryState>
          </Panel>

          {data && stats ? (
            <>
              <SeverityDistribution stats={stats} />
              <ModuleContributions moduleData={data.module_data} />
              <footer style={footerLine}>
                Generated {generatedLabel} · closed_last_30d: {fmtInt(closed)} (closed through the workflow in the
                last 30 days)
              </footer>
            </>
          ) : null}
        </div>
      </main>
    </ConsoleWindow>
  );
}
