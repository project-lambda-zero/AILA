import { useQuery } from "@tanstack/react-query";
import type { JSX } from "react";

import { apiFetch } from "../../api/client";
import { css } from "../css";
import { Panel, QueryState } from "../ui";
import StructuredValue from "./StructuredValue";

interface TeamMember {
  id: string;
  user_id: string;
  username: string;
  email: string | null;
  role: string;
  created_at: string;
}

/** Shape of GET /admin/teams/{team_id} (apiFetch unwraps the DataEnvelope so
 * the returned body is the TeamDetailResponse itself). */
interface TeamDetailBody {
  team: {
    id: string;
    name: string;
    description: string;
    created_at: string;
    updated_at: string;
    member_count: number;
  };
  members: TeamMember[];
}

/** Row-detail body for `admin:teams-cross-view`: drills a cross-view row into
 * that team's detail + member roster from GET /admin/teams/{team_id}. Mirrors
 * the bespoke-detail pattern used by admin:mcp-instances / vr:workspaces so a
 * god-tier operator moves from cross-tenant counts to one team's roster
 * without leaving the detail panel. */
export function TeamCrossDetail({ row }: { row: Record<string, unknown> }): JSX.Element {
  const teamId = String(row["team_id"] ?? "");
  const q = useQuery<TeamDetailBody>({
    queryKey: ["admin-team-detail", teamId],
    queryFn: () => apiFetch<TeamDetailBody>(`/admin/teams/${encodeURIComponent(teamId)}`),
    enabled: teamId !== "",
    retry: false,
    refetchOnWindowFocus: false,
  });

  if (q.isLoading) {
    return <Panel title="Team detail"><QueryState loading /></Panel>;
  }
  if (q.error) {
    return <Panel title="Team detail"><QueryState error={q.error} onRetry={() => void q.refetch()} /></Panel>;
  }
  const team = q.data?.team;
  const members = q.data?.members ?? [];
  if (!team) {
    return <Panel title="Team detail"><QueryState empty emptyTitle="No team detail" emptyText="The selected team did not return a detail record." /></Panel>;
  }

  return (
    <div style={css("display:flex;flex-direction:column;gap:16px;min-width:0;font-size:0.875rem;")}>
      <Panel title={team.name} status={<span>{team.member_count} members</span>}>
        <StructuredValue value={team} />
      </Panel>
      <Panel title={`Members (${members.length})`}>
        <QueryState empty={members.length === 0} emptyTitle="No members" emptyText="This team has no assigned members.">
          <ul style={css("list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:12px;")}>
            {members.map((member) => (
              <li key={member.id} style={css("border:1px solid var(--border-soft);border-radius:2px;padding:12px;display:flex;flex-direction:column;gap:8px;min-width:0;")}>
                <div style={css("display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;")}>
                  <strong style={css("font-size:0.875rem;color:var(--text-primary);overflow-wrap:anywhere;")}>{member.username}</strong>
                  <span style={css("font-size:0.875rem;color:var(--text-muted);border:1px solid var(--border-soft);border-radius:2px;padding:2px 8px;")}>{member.role}</span>
                </div>
                {member.email ? <span style={css("font-size:0.875rem;color:var(--text-muted);overflow-wrap:anywhere;")}>{member.email}</span> : null}
                <time style={css("font-size:0.75rem;color:var(--text-faint);")}>Joined {member.created_at}</time>
              </li>
            ))}
          </ul>
        </QueryState>
      </Panel>
    </div>
  );
}
