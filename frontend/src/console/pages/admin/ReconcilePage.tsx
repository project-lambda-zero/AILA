/** Task state reconcile console (god-tier admin only): run one reconcile pass
 * over a stuck workflow task and see exactly which of the three sources of
 * truth (TaskRecord, workflow cursor, Redis lock) the reconciler rewrote.
 * The backend refuses non-god-tier callers with 403; the page additionally
 * hides itself for anyone but a god-tier admin. */
import { useState } from "react";
import type { JSX } from "react";

import { useIsGodTierAdmin, useReconcileTask } from "../../../api/admin";
import type { ModulePageProps } from "../../contract";
import { Input } from "@/components/ui/input";
import { toast } from "../../toast";
import { ActButton } from "../xray/actions";
import { AdminWindow, KvGrid, QueryState, Section, fmtTime } from "./kit";

export default function ReconcilePage(props: ModulePageProps): JSX.Element {
  const godTier = useIsGodTierAdmin();
  const [draft, setDraft] = useState("");
  const [taskId, setTaskId] = useState("");
  const reconcile = useReconcileTask();

  if (!godTier) {
    return (
      <AdminWindow page={props}>
        <div className="text-sm text-muted-foreground">Reconcile is available only to platform administrators without a team scope. Contact a platform administrator if you need access.</div>
      </AdminWindow>
    );
  }

  const report = reconcile.data ?? null;

  return (
    <AdminWindow page={props}>
      <Section title="reconcile task" aside={<span className="text-xs text-muted-foreground">POST /admin/reconcile · 30/min</span>}>
        <div className="flex flex-wrap items-center gap-2">
          <Input className="w-[min(340px,100%)]" aria-label="task id" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} placeholder="task id" maxLength={64} />
          <ActButton
            label="run reconcile"
            tone="accent"
            pending={reconcile.isPending}
            disabled={draft.trim() === "" || taskId === draft.trim()}
            onClick={() => {
              const id = draft.trim();
              setTaskId(id);
              reconcile.mutate(id, {
                onSuccess: (r) => toast.success(r.healed ? `task ${r.task_id} healed (${r.actions.length} actions)` : `task ${r.task_id} already consistent`),
                onError: (e) => toast.fail("reconcile", e),
              });
            }}
          />
        </div>
        <QueryState loading={false} error={reconcile.error} empty={report === null} emptyText="Run a reconcile pass to see the pre-heal signals and the actions taken." />
        {report ? (
          <KvGrid
            rows={[
              ["task id", report.task_id],
              ["healed", report.healed ? "yes" : "no"],
              ["action kinds", report.action_kinds.length > 0 ? report.action_kinds.join(", ") : "none"],
            ]}
          />
        ) : null}
      </Section>

      {report ? (
        <Section title="pre-heal signals">
          <KvGrid
            rows={[
              ["task status", report.signals.task_status ?? "—"],
              ["cursor state", report.signals.cursor_state ?? "—"],
              ["lock present", report.signals.lock_present == null ? "—" : report.signals.lock_present ? "yes" : "no"],
              ["started", fmtTime(report.signals.task_started_at)],
              ["heartbeat", fmtTime(report.signals.task_heartbeat_at)],
            ]}
          />
        </Section>
      ) : null}

      {report && report.actions.length > 0 ? (
        <Section title={`actions (${report.actions.length})`}>
          <div className="flex flex-col gap-1">
            {report.actions.map((a, idx) => (
              <div key={idx} className="flex items-baseline gap-3 border-b border-border py-1 text-sm">
                <span className="w-40 shrink-0 font-mono text-primary">{a.kind}</span>
                <span className="break-words font-mono text-foreground">{a.reason}</span>
              </div>
            ))}
          </div>
        </Section>
      ) : null}
    </AdminWindow>
  );
}
