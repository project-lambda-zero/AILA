/** Task state reconcile console (god-tier admin only): run one reconcile pass
 * over a stuck workflow task and see exactly which of the three sources of
 * truth (TaskRecord, workflow cursor, Redis lock) the reconciler rewrote.
 * The backend refuses non-god-tier callers with 403; the page additionally
 * hides itself for anyone but a god-tier admin. */
import { useState } from "react";
import type { JSX } from "react";

import { useIsGodTierAdmin, useReconcileTask } from "../../../api/admin";
import type { ModulePageProps } from "../../contract";
import { css } from "../../css";
import { toast } from "../../toast";
import { Panel, QueryState } from "../../ui";
import { ActionButton, AdminWindow, FAINT, Field, KvGrid, actionRow, controlStyle, fmtTime } from "./kit";

export default function ReconcilePage(props: ModulePageProps): JSX.Element {
  const godTier = useIsGodTierAdmin();
  const [draft, setDraft] = useState("");
  const [taskId, setTaskId] = useState("");
  const reconcile = useReconcileTask();

  if (!godTier) {
    return (
      <AdminWindow page={props}>
        <div style={css(FAINT + "font-size:0.875rem;")}>Reconcile is restricted to god-tier admins (admin with no team).</div>
      </AdminWindow>
    );
  }

  const report = reconcile.data ?? null;

  return (
    <AdminWindow page={props}>
      <Panel title="Reconcile task" actions={<span style={css(FAINT + "font-size:0.875rem;")}>POST /admin/reconcile · 30/min</span>}>
        <div style={actionRow}>
          <Field label="Task ID">
            <input value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} placeholder="Task identifier" maxLength={64} style={{ ...controlStyle, maxWidth: 560 }} />
          </Field>
          <ActionButton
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
      </Panel>

      {report ? (
        <Panel title="Pre-heal signals">
          <KvGrid
            rows={[
              ["task status", report.signals.task_status ?? "—"],
              ["cursor state", report.signals.cursor_state ?? "—"],
              ["lock present", report.signals.lock_present == null ? "—" : report.signals.lock_present ? "yes" : "no"],
              ["started", fmtTime(report.signals.task_started_at)],
              ["heartbeat", fmtTime(report.signals.task_heartbeat_at)],
            ]}
          />
        </Panel>
      ) : null}

      {report && report.actions.length > 0 ? (
        <Panel title={`Actions (${report.actions.length})`}>
          <ul style={css("list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px;")}>
            {report.actions.map((a, idx) => (
              <li key={idx} style={css("display:flex;gap:12px;align-items:baseline;flex-wrap:wrap;font-size:0.875rem;border-bottom:1px solid var(--border-soft);padding:8px 0;")}>
                <span style={css("font-family:var(--font-mono);color:var(--accent);flex:1 1 180px;overflow-wrap:anywhere;")}>{a.kind}</span>
                <span style={css("color:var(--text-primary);flex:2 1 280px;overflow-wrap:anywhere;")}>{a.reason}</span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
    </AdminWindow>
  );
}
