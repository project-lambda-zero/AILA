import { useQuery } from "@tanstack/react-query";
import type { JSX } from "react";

import { apiFetch } from "../../api/client";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { KvGrid } from "./admin/kit";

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
    return (
      <div className="col-span-full flex items-center gap-2 font-mono text-sm text-muted-foreground" aria-busy="true">
        <Spinner /><span>loading team detail…</span>
      </div>
    );
  }
  if (q.error) {
    return (
      <Alert variant="destructive" className="col-span-full">
        <AlertTitle>could not load team</AlertTitle>
        <AlertDescription>{(q.error as Error).message}</AlertDescription>
      </Alert>
    );
  }
  const team = q.data?.team;
  const members = q.data?.members ?? [];
  if (!team) return <div className="col-span-full font-mono text-sm text-muted-foreground">no detail for this team.</div>;

  return (
    <div className="col-span-full flex min-w-0 flex-col gap-3">
      <KvGrid rows={[
        ["team", team.name],
        ["description", team.description || "—"],
        ["id", team.id],
        ["members", team.member_count],
        ["created", team.created_at],
        ["updated", team.updated_at],
      ]} />
      <div className="flex flex-col gap-1.5">
        <div className="font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground">members ({members.length})</div>
        <div className="flex flex-col gap-1">
          {members.length === 0 ? (
            <div className="font-mono text-sm text-muted-foreground">no members on this team</div>
          ) : (
            members.map((m) => (
              <div key={m.id} className="flex min-w-0 items-center gap-2 rounded-md border border-border bg-card p-1.5 px-2">
                <span className="min-w-0 flex-1 truncate font-mono text-sm text-foreground">{m.username}</span>
                {m.email ? <span className="min-w-0 shrink truncate text-sm text-muted-foreground">{m.email}</span> : null}
                <Badge variant="outline" className="font-mono uppercase tracking-[0.08em]">{m.role}</Badge>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
