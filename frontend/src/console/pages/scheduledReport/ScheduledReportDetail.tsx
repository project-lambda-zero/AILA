/** Scheduled-report DataPage detail with manual trigger and live run state. */

import { useEffect, useState } from "react";
import type { JSX } from "react";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { apiFetch } from "../../../api/client";
import type { ScheduledReportTriggerResponse } from "../../../api/scheduledReports";
import { TASK_TERMINAL, useTaskStatus } from "../../../api/tasks";
import { Panel } from "../../ui";
import { css } from "../../css";
import { apiErrMessage } from "../../wizards";
import { humanizeCron } from "../cronPreview";
import { StructuredValue } from "../StructuredValue";

const actionButton = css(
  "min-height:44px;padding:8px 14px;border:1px solid var(--accent);border-radius:4px;background:var(--accent);color:var(--text-on-accent);font-size:14px;cursor:pointer;",
);

export function ScheduledReportDetail({ row }: { row: Record<string, unknown> }): JSX.Element {
  const id = String(row["id"] ?? "");
  const name = String(row["name"] ?? "Scheduled report");
  const reportType = String(row["report_type"] ?? "");
  const cronExpr = String(row["cron_expression"] ?? "");
  const isActive = row["is_active"] === true;
  const queryClient = useQueryClient();
  const [taskId, setTaskId] = useState<string | null>(null);
  const [manualQueued, setManualQueued] = useState(false);
  const [runOutcome, setRunOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const [triggerError, setTriggerError] = useState<string | null>(null);

  useEffect(() => {
    setTaskId(null);
    setManualQueued(false);
    setRunOutcome(null);
    setTriggerError(null);
  }, [id]);

  const triggerMut = useMutation({
    mutationFn: () => apiFetch<ScheduledReportTriggerResponse>(`/scheduled-reports/${encodeURIComponent(id)}/trigger`, { method: "POST" }),
    onSuccess: (response) => {
      setTriggerError(null);
      setRunOutcome(null);
      if (response.task_id === "manual") {
        setManualQueued(true);
        setTaskId(null);
        return;
      }
      setManualQueued(false);
      setTaskId(response.task_id);
    },
    onError: (error) => setTriggerError(`Could not trigger ${name}: ${apiErrMessage(error)}. The report schedule and configuration are unchanged.`),
  });

  const taskQuery = useTaskStatus(taskId);
  useEffect(() => {
    const task = taskQuery.data;
    if (taskId === null || !task || !TASK_TERMINAL[task.status]) return;
    if (task.status === "done") {
      void queryClient.invalidateQueries({ queryKey: ["datapage", "/scheduled-reports"] });
      setRunOutcome({ ok: true, text: "Run finished. The last-run timestamp refreshes on this row." });
    } else {
      setRunOutcome({ ok: false, text: `Run ${task.status}${task.error ? `: ${task.error}` : ""}` });
    }
    setTaskId(null);
  }, [taskQuery.data, taskId, queryClient]);

  const onTrigger = (): void => {
    if (!id || triggerMut.isPending) return;
    const recipientsRaw = String(row["recipient_emails_json"] ?? "");
    let count = 0;
    try {
      const parsed: unknown = JSON.parse(recipientsRaw);
      if (Array.isArray(parsed)) count = parsed.length;
    } catch {
      count = 0;
    }
    if (!window.confirm(`Trigger “${name}” now? This queues delivery to ${count} recipient${count === 1 ? "" : "s"}.`)) return;
    setTriggerError(null);
    setManualQueued(false);
    setRunOutcome(null);
    triggerMut.mutate();
  };

  const recipientsRaw = String(row["recipient_emails_json"] ?? "");
  let recipients: unknown = recipientsRaw;
  try {
    const parsed: unknown = JSON.parse(recipientsRaw);
    if (Array.isArray(parsed)) recipients = parsed.map(String);
  } catch {
    // Preserve the stored string for diagnosis instead of presenting it as an empty list.
  }

  const configRaw = row["config_json"];
  let configuration: unknown = configRaw ?? null;
  if (typeof configRaw === "string" && configRaw !== "") {
    try {
      configuration = JSON.parse(configRaw);
    } catch {
      // Preserve an invalid stored payload verbatim in the structured detail.
    }
  }

  const pollStatus = taskId !== null ? taskQuery.data?.status ?? "queued" : null;
  const detail = {
    id,
    reportType,
    recipients,
    configuration,
    schedule: { expression: cronExpr, description: cronExpr ? humanizeCron(cronExpr) : "—" },
    active: isActive,
    lastRun: row["last_run_at"] ?? "Never",
    createdAt: row["created_at"],
    updatedAt: row["updated_at"],
  };

  return (
    <Panel
      title={name}
      eyebrow="Scheduled report"
      status={<span style={css(`font-size:14px;color:${isActive ? "var(--status-ok)" : "var(--text-muted)"};`)}>{isActive ? "Active" : "Paused"}</span>}
      actions={<button type="button" onClick={onTrigger} disabled={id === "" || triggerMut.isPending} style={actionButton}>{triggerMut.isPending ? "Triggering…" : "Trigger now"}</button>}
    >
      <div style={css("display:flex;flex-direction:column;gap:16px;min-width:0;")}>
        <section aria-label="Manual run status" style={css("display:flex;flex-direction:column;align-items:flex-start;gap:8px;font-size:14px;")}>
          {triggerError ? (
            <div role="alert" style={css("display:flex;flex-direction:column;align-items:flex-start;gap:8px;color:var(--status-warn);")}>
              <span>{triggerError}</span>
              <button type="button" style={actionButton} disabled={triggerMut.isPending} onClick={() => triggerMut.mutate()}>Retry trigger</button>
            </div>
          ) : null}
          {manualQueued ? <span role="status">Queued. No worker is attached; the run happens on the next worker cycle.</span> : null}
          {pollStatus !== null ? <span role="status" aria-live="polite">Manual run: {pollStatus}</span> : null}
          {taskQuery.isError ? (
            <span role="alert" style={css("color:var(--status-warn);")}>Could not refresh the manual run: {apiErrMessage(taskQuery.error)}. <button type="button" onClick={() => void taskQuery.refetch()} style={css("min-height:32px;border:0;background:transparent;color:inherit;font-size:14px;text-decoration:underline;cursor:pointer;")}>Retry status refresh</button></span>
          ) : null}
          {runOutcome ? <span role={runOutcome.ok ? "status" : "alert"} style={css(`color:${runOutcome.ok ? "var(--status-ok)" : "var(--status-warn)"};`)}>{runOutcome.text}</span> : null}
        </section>
        <StructuredValue value={detail} />
      </div>
    </Panel>
  );
}
