/** Cross-team heatmap over GET /admin/teams/cross-view (god-tier admin only):
 * teams as rows, the three activity metrics (systems, runs, members) as
 * columns, cell intensity proportional to each metric's share of its column
 * maximum so a glance shows which team dominates which axis. */
import type { JSX } from "react";

import { useCrossTeamStats, useIsGodTierAdmin } from "../../../api/admin";
import type { CrossTeamStats } from "../../../api/admin";
import type { ModulePageProps } from "../../contract";
import { AdminWindow, QueryState, Section } from "./kit";

const METRICS = [
  ["systems_count", "systems"],
  ["runs_count", "runs"],
  ["members_count", "members"],
] as const satisfies readonly (readonly [keyof CrossTeamStats, string])[];

export default function CrossTeamHeatmapPage(props: ModulePageProps): JSX.Element {
  const godTier = useIsGodTierAdmin();
  const statsQ = useCrossTeamStats(godTier);
  const rows = statsQ.data ?? [];

  if (!godTier) {
    return (
      <AdminWindow page={props}>
        <div className="text-sm text-muted-foreground">Cross-team heatmap is available only to platform administrators without a team scope. Contact a platform administrator if you need access.</div>
      </AdminWindow>
    );
  }

  const columnMax = METRICS.map(([field]) => Math.max(1, ...rows.map((r) => r[field])));

  return (
    <AdminWindow page={props}>
      <Section title="cross-team heatmap" aside={<span className="text-xs text-muted-foreground">GET /admin/teams/cross-view</span>}>
        <QueryState loading={statsQ.isLoading} error={statsQ.error} empty={rows.length === 0} emptyText="no teams to compare" />
        {rows.length > 0 ? (
          <div className="grid min-w-0 gap-1">
            <div className="grid grid-cols-[220px_repeat(3,minmax(110px,1fr))] items-stretch gap-1">
              <span className="px-2 py-1 font-mono text-xs uppercase tracking-[0.1em] text-muted-foreground">team</span>
              {METRICS.map(([, label]) => (
                <span key={label} className="px-2 py-1 text-right font-mono text-xs uppercase tracking-[0.1em] text-muted-foreground">{label}</span>
              ))}
            </div>
            {rows.map((r) => (
              <div key={r.team_id} className="grid grid-cols-[220px_repeat(3,minmax(110px,1fr))] items-stretch gap-1">
                <span className="truncate px-2 py-1 font-mono text-sm text-foreground" title={r.team_name}>{r.team_name}</span>
                {METRICS.map(([field], i) => {
                  const share = r[field] / columnMax[i];
                  return (
                    <span
                      key={field}
                      title={`${r.team_name} · ${field}: ${r[field]} · ${Math.round(share * 100)}% of column maximum`}
                      className="border border-border bg-card px-2 py-1 text-right font-mono text-sm text-foreground"
                    >
                      <span>{r[field]}</span>
                      <span className="mt-1 block h-1.5 overflow-hidden rounded-sm bg-muted" aria-hidden="true">
                        <span className="block h-full bg-accent" style={{ width: `${(share * 85).toFixed(0)}%` }} />
                      </span>
                    </span>
                  );
                })}
              </div>
            ))}
          </div>
        ) : null}
        <span className="text-sm text-muted-foreground">The bar beneath each value shows that team's share of the column maximum (up to 85% of the track); values stay on the standard card surface.</span>
      </Section>
    </AdminWindow>
  );
}
