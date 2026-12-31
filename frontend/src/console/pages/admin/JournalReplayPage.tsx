/** Bounded, explicitly confirmed replay of journal dead letters. The action is
 * god-tier only and always sends a finite 1..1000 limit; every returned row is
 * rendered with its chain, journal sequence, and replay error outcome. */
import { useState } from "react";
import type { JSX } from "react";

import { useIsGodTierAdmin } from "../../../api/admin";
import { useReplayJournalDeadletters } from "../../../api/platformAdmin";
import type { JournalReplayEntry, JournalReplayRequest } from "../../../api/platformAdmin";
import type { ModulePageProps } from "../../contract";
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
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "../badges";
import { AdminWindow, Field, KvGrid, QueryState, Section, Table } from "./kit";

export default function JournalReplayPage(props: ModulePageProps): JSX.Element {
  const godTier = useIsGodTierAdmin();
  const replay = useReplayJournalDeadletters();
  const [scope, setScope] = useState<"team" | "all">("team");
  const [teamId, setTeamId] = useState("");
  const [limit, setLimit] = useState("100");
  const [pendingReplay, setPendingReplay] = useState<JournalReplayRequest | null>(null);

  const parsedLimit = Number(limit);
  const validLimit = Number.isInteger(parsedLimit) && parsedLimit >= 1 && parsedLimit <= 1000;
  const validTeam = scope === "all" || teamId.trim() !== "";

  const result = replay.data;
  const entries = result?.entries ?? [];
  const columns = [
    { label: "dead letter", cell: (entry: JournalReplayEntry) => entry.deadletter_id },
    { label: "chain", cell: (entry: JournalReplayEntry) => entry.chain_id },
    { label: "team", cell: (entry: JournalReplayEntry) => entry.team_id ?? "platform" },
    { label: "outcome", cell: (entry: JournalReplayEntry) => (
      <StatusBadge
        value={entry.replayed ? "replayed" : "failed"}
        tone={entry.replayed ? "ok" : "err"}
      />
    ) },
    { label: "journal id", cell: (entry: JournalReplayEntry) => entry.journal_id ?? "—" },
    { label: "sequence", cell: (entry: JournalReplayEntry) => entry.seq ?? "—", numeric: true },
    { label: "error", cell: (entry: JournalReplayEntry) => entry.error ?? "—" },
  ] as const;

  return (
    <AdminWindow page={props}>
      <Section title="journal dead-letter replay" aside={<StatusBadge value="platform administrators only" tone="warn" />}>
        <p className="m-0 max-w-4xl text-sm leading-relaxed text-muted-foreground">
          Re-append un-replayed dead letters through the standard hash-chain append path. Successful rows are stamped so a later batch cannot append them again. Rows that still fail remain dead-lettered and report their error below.
        </p>
        {!godTier ? (
          <div role="alert" className="rounded-md border border-destructive p-3 text-sm text-destructive">
            Platform administrator access is required. Team-scoped administrators cannot replay platform journal entries.
          </div>
        ) : (
          <form
            className="grid max-w-5xl gap-3 md:grid-cols-[minmax(160px,0.6fr)_minmax(220px,1fr)_minmax(140px,0.5fr)_auto] md:items-end"
            onSubmit={(event) => {
              event.preventDefault();
              if (!validLimit || !validTeam || replay.isPending) return;
              setPendingReplay({
                team_id: scope === "all" ? null : teamId.trim(),
                limit: parsedLimit,
              });
            }}
          >
            <Field label="team scope">
              <select
                className="h-8 min-w-0 rounded-lg border border-input bg-transparent px-2 text-sm text-foreground"
                value={scope}
                onChange={(event) => setScope(event.target.value as "team" | "all")}
              >
                <option value="team">one team</option>
                <option value="all">all teams</option>
              </select>
            </Field>
            <Field label="team id">
              <Input
                value={teamId}
                onChange={(event) => setTeamId(event.target.value)}
                disabled={scope === "all"}
                required={scope === "team"}
                minLength={1}
                maxLength={36}
                placeholder={scope === "all" ? "not used for all-team replay" : "team uuid"}
              />
            </Field>
            <Field label="maximum entries (1–1000)">
              <Input
                type="number"
                min={1}
                max={1000}
                step={1}
                required
                value={limit}
                onChange={(event) => setLimit(event.target.value)}
                aria-invalid={!validLimit}
              />
            </Field>
            <Button type="submit" disabled={!validLimit || !validTeam || replay.isPending}>
              Review replay
            </Button>
          </form>
        )}
      </Section>

      {replay.error ? (
        <Section title="replay request failed">
          <QueryState loading={false} error={replay.error} empty={false} emptyText="" />
        </Section>
      ) : null}

      {result ? (
        <Section title="last replay batch">
          <KvGrid rows={[
            ["scanned", result.scanned],
            ["replayed", result.replayed],
            ["failed", result.failed],
          ]} />
          <QueryState loading={false} error={null} empty={entries.length === 0} emptyText="No un-replayed dead letters matched this bounded scope." />
          {entries.length > 0 ? (
            <Table rows={entries} columns={columns} rowKey={(entry) => entry.deadletter_id} caption="Per-entry journal replay outcomes" />
          ) : null}
        </Section>
      ) : null}

      <AlertDialog open={pendingReplay !== null} onOpenChange={(open) => { if (!open && !replay.isPending) setPendingReplay(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm bounded journal replay</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingReplay
                ? `Re-append at most ${pendingReplay.limit} dead-letter ${pendingReplay.limit === 1 ? "entry" : "entries"} for ${pendingReplay.team_id === null ? "ALL TEAMS" : `team ${pendingReplay.team_id}`}? This writes successful entries into their current audit chains.`
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={replay.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={pendingReplay === null || replay.isPending}
              onClick={() => {
                if (pendingReplay === null) return;
                const body = pendingReplay;
                setPendingReplay(null);
                replay.mutate(body);
              }}
            >
              {replay.isPending ? "Replaying…" : "Confirm replay"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AdminWindow>
  );
}
