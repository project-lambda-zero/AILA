import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { JSX } from "react";

import { apiFetch } from "../../api/client";
import { apiErrDetail } from "../../api/parse";
import { formatApiDate, parseApiDate } from "../../api/dates";
import {
  useAddTeamMember,
  useAdminUsers,
  useRemoveTeamMember,
} from "../../api/admin";
import type { TeamMember, TeamMemberRole } from "../../api/admin";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { KvGrid } from "./admin/kit";

function TeamTimestamp({ value }: { value: string }): JSX.Element {
  const parsed = parseApiDate(value);
  if (!parsed) return <span>{value}</span>;

  const iso = parsed.toISOString();

  return <time dateTime={iso} title={iso}>{formatApiDate(parsed, "long")}</time>;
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
 * that team's detail + member roster from GET /admin/teams/{team_id}. God-tier
 * operators can manage the roster without leaving the detail panel. */
export function TeamCrossDetail({ row }: { row: Record<string, unknown> }): JSX.Element {
  const teamId = String(row["team_id"] ?? "");
  const [selectedUserId, setSelectedUserId] = useState("");
  const [selectedRole, setSelectedRole] = useState<TeamMemberRole>("operator");
  const [memberToRemove, setMemberToRemove] = useState<TeamMember | null>(null);
  const q = useQuery<TeamDetailBody>({
    queryKey: ["admin-team-detail", teamId],
    queryFn: () => apiFetch<TeamDetailBody>(`/admin/teams/${encodeURIComponent(teamId)}`),
    enabled: teamId !== "",
    retry: false,
    refetchOnWindowFocus: false,
  });
  const usersQ = useAdminUsers(teamId !== "");
  const addMember = useAddTeamMember();
  const removeMember = useRemoveTeamMember();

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
        <AlertDescription>{apiErrDetail(q.error)}</AlertDescription>
      </Alert>
    );
  }
  const team = q.data?.team;
  const members = q.data?.members ?? [];
  if (!team) return <div className="col-span-full font-mono text-sm text-muted-foreground">no detail for this team.</div>;

  const memberIds = new Set(members.map((member) => member.user_id));
  const candidates = (usersQ.data ?? []).filter((user) => user.is_active && !memberIds.has(user.id));
  const selectionIsAvailable = candidates.some((user) => user.id === selectedUserId);
  const busy = addMember.isPending || removeMember.isPending;

  return (
    <div className="col-span-full flex min-w-0 flex-col gap-3">
      <KvGrid rows={[
        ["team", team.name],
        ["description", team.description || "—"],
        ["id", team.id],
        ["members", team.member_count],
        ["created", <TeamTimestamp value={team.created_at} />],
        ["updated", <TeamTimestamp value={team.updated_at} />],
      ]} />

      <form
        className="flex flex-col gap-2 rounded-md border border-border bg-card p-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!selectionIsAvailable || busy) return;
          addMember.mutate(
            { teamId, userId: selectedUserId, role: selectedRole },
            { onSuccess: () => { setSelectedUserId(""); setSelectedRole("operator"); } },
          );
        }}
      >
        <div className="font-mono text-xs text-muted-foreground">add member</div>
        <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_minmax(140px,0.4fr)_auto] md:items-end">
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor={`team-${teamId}-member-user`}>user</Label>
            <Select
              value={selectedUserId}
              onValueChange={(value) => { setSelectedUserId(value ?? ""); addMember.reset(); }}
              disabled={busy || usersQ.isLoading || usersQ.isError || candidates.length === 0}
            >
              <SelectTrigger id={`team-${teamId}-member-user`} aria-label="user to add" className="w-full min-w-0">
                <SelectValue placeholder={usersQ.isLoading ? "loading users…" : candidates.length === 0 ? "no available active users" : "select a user"} />
              </SelectTrigger>
              <SelectContent>
                {candidates.map((user) => (
                  <SelectItem key={user.id} value={user.id}>
                    {user.username}{user.email ? ` — ${user.email}` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`team-${teamId}-member-role`}>membership role</Label>
            <Select
              value={selectedRole}
              onValueChange={(value) => {
                if (value === "admin" || value === "operator" || value === "reader") setSelectedRole(value);
                addMember.reset();
              }}
              disabled={busy}
            >
              <SelectTrigger id={`team-${teamId}-member-role`} aria-label="membership role" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="operator">operator</SelectItem>
                <SelectItem value="reader">reader</SelectItem>
                <SelectItem value="admin">admin</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button type="submit" disabled={!selectionIsAvailable || busy || usersQ.isError}>
            {addMember.isPending ? "adding…" : "add member"}
          </Button>
        </div>
        {usersQ.error ? (
          <Alert variant="destructive">
            <AlertTitle>could not load users</AlertTitle>
            <AlertDescription>{apiErrDetail(usersQ.error)}</AlertDescription>
          </Alert>
        ) : null}
        {addMember.error ? (
          <Alert variant="destructive">
            <AlertTitle>could not add member</AlertTitle>
            <AlertDescription>{apiErrDetail(addMember.error)}</AlertDescription>
          </Alert>
        ) : null}
      </form>

      <div className="flex flex-col gap-1.5">
        <div className="font-mono text-xs text-muted-foreground">members ({members.length})</div>
        {removeMember.error ? (
          <Alert variant="destructive">
            <AlertTitle>could not remove member</AlertTitle>
            <AlertDescription>{apiErrDetail(removeMember.error)}</AlertDescription>
          </Alert>
        ) : null}
        <div className="flex flex-col gap-1">
          {members.length === 0 ? (
            <div className="font-mono text-sm text-muted-foreground">no members on this team</div>
          ) : (
            members.map((member) => (
              <div key={member.id} className="flex min-w-0 items-center gap-2 rounded-md border border-border bg-card p-1.5 px-2">
                <span className="min-w-0 flex-1 truncate font-mono text-sm text-foreground">{member.username}</span>
                {member.email ? <span className="min-w-0 shrink truncate text-sm text-muted-foreground">{member.email}</span> : null}
                <Badge variant="outline" className="font-mono">{member.role}</Badge>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  aria-label={`remove ${member.username}`}
                  disabled={busy}
                  onClick={() => { removeMember.reset(); setMemberToRemove(member); }}
                >
                  remove
                </Button>
              </div>
            ))
          )}
        </div>
      </div>

      <AlertDialog
        open={memberToRemove !== null}
        onOpenChange={(open) => { if (!open) setMemberToRemove(null); }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {memberToRemove?.username} from {team.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This deletes the team membership. The user account remains unchanged.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const target = memberToRemove;
                setMemberToRemove(null);
                if (target) removeMember.mutate({ teamId, userId: target.user_id });
              }}
            >
              remove member
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
