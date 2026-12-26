/** Cross-team heatmap over GET /admin/teams/cross-view (god-tier admin only):
 * teams as rows, the three activity metrics (systems, runs, members) as
 * columns, cell intensity proportional to each metric's share of its column
 * maximum so a glance shows which team dominates which axis. */
import type { JSX } from "react";

import { useCrossTeamStats, useIsGodTierAdmin } from "../../../api/admin";
import type { CrossTeamStats } from "../../../api/admin";
import type { ModulePageProps } from "../../contract";
import { css } from "../../css";
import { Panel, QueryState } from "../../ui";
import { AdminWindow, Table } from "./kit";

const METRICS = [
  ["systems_count", "Systems"],
  ["runs_count", "Runs"],
  ["members_count", "Members"],
] as const satisfies readonly (readonly [keyof CrossTeamStats, string])[];

export default function CrossTeamHeatmapPage(props: ModulePageProps): JSX.Element {
  const godTier = useIsGodTierAdmin();
  const statsQ = useCrossTeamStats(godTier);
  const rows = statsQ.data ?? [];

  if (!godTier) {
    return (
      <AdminWindow page={props}>
        <Panel title="Cross-team heatmap">
          <p style={css("margin:0;font-size:0.875rem;color:var(--text-muted);")}>Cross-team heatmap requires god-tier admin access (an admin with no team).</p>
        </Panel>
      </AdminWindow>
    );
  }

  const columnMax = METRICS.map(([field]) => Math.max(1, ...rows.map((r) => r[field])));

  return (
    <AdminWindow page={props}>
      <Panel title="Cross-team heatmap" actions={<span style={css("font-size:0.75rem;color:var(--text-muted);")}>GET /admin/teams/cross-view</span>}>
        <QueryState
          loading={statsQ.isLoading}
          error={statsQ.error}
          empty={rows.length === 0}
          emptyTitle="No teams to compare"
          emptyText="Team activity appears here after teams are registered."
          onRetry={() => void statsQ.refetch()}
        />
        {rows.length > 0 ? (
          <Table
            caption="Cross-team activity heatmap"
            rows={rows}
            rowKey={(row) => row.team_id}
            columns={[
              { label: "Team", cell: (row: CrossTeamStats) => row.team_name },
              ...METRICS.map(([field, label], index) => ({
                label,
                numeric: true,
                cell: (row: CrossTeamStats) => {
                  const share = row[field] / columnMax[index];
                  return (
                    <span
                      title={`${row.team_name}: ${label.toLowerCase()} ${row[field]}`}
                      style={{
                        display: "block",
                        padding: "4px 8px",
                        textAlign: "right",
                        background: `color-mix(in srgb,var(--accent) ${(share * 35).toFixed(0)}%,transparent)`,
                        border: "1px solid var(--border-soft)",
                      }}
                    >
                      {row[field]}
                    </span>
                  );
                },
              })),
            ]}
          />
        ) : null}
        <p style={css("margin:0;font-size:0.875rem;color:var(--text-muted);")}>Cell intensity shows each team's share of the column maximum; exact counts remain visible.</p>
      </Panel>
    </AdminWindow>
  );
}
