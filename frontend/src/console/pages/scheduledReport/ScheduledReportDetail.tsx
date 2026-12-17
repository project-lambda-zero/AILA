/** Detail body for the `admin:scheduled-reports` DataPage, rendered in place
 * of its generic grid. Shows the last run, a manual trigger + live task
 * status, then a 140px/1fr field grid. */

import { useEffect, useState } from "react";
import type { JSX } from "react";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Alert, AlertDescription } from "@/components/ui/alert";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

import { apiFetch } from "../../../api/client";
import type { ScheduledReportTriggerResponse } from "../../../api/scheduledReports";
import { TASK_TERMINAL, useScheduledReportTask } from "../../../api/scheduledReports";
import { apiErrMessage } from "../../wizards";
import { humanizeCron } from "../cronPreview";
import { StructuredValue } from "../StructuredValue";

export function ScheduledReportDetail({ row }: { row: Record<string, unknown> }): JSX.Element {
  const id = String(row["id"] ?? "");
  const reportType = String(row["report_type"] ?? "");
  const cronExpr = String(row["cron_expression"] ?? "");
  const isActive = row["is_active"] === true;
  const lastRunAt = row["last_run_at"] ? String(row["last_run_at"]) : null;
  const createdAt = String(row["created_at"] ?? "");
  const updatedAt = String(row["updated_at"] ?? "");

  const qc = useQueryClient();
  const [taskId, setTaskId] = useState<string | null>(null);
  const [manualQueued, setManualQueued] = useState<boolean>(false);
  const [runOutcome, setRunOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const [triggerError, setTriggerError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  // The caller keys this component per row; also guard in an effect so a new
  // selection never inherits the previous row's trigger/task state.
  useEffect(() => {
    setTaskId(null);
    setManualQueued(false);
    setRunOutcome(null);
    setTriggerError(null);
    setConfirmOpen(false);
  }, [id]);

  const triggerMut = useMutation({
    mutationFn: () =>
      apiFetch<ScheduledReportTriggerResponse>(
        `/scheduled-reports/${encodeURIComponent(id)}/trigger`,
        { method: "POST" },
      ),
    onSuccess: (resp) => {
      setTriggerError(null);
      setRunOutcome(null);
      if (resp.task_id === "manual") {
        // No worker attached: the run happens on the next worker cycle, so
        // there is nothing to poll.
        setManualQueued(true);
        setTaskId(null);
        return;
      }
      setManualQueued(false);
      setTaskId(resp.task_id);
    },
    onError: (err) => setTriggerError(apiErrMessage(err)),
  });

  const taskQ = useScheduledReportTask(taskId);

  // When the polled task reaches a terminal state, stop and surface the
  // result; a done run refreshes the row so `last_run_at` updates.
  useEffect(() => {
    const task = taskQ.data;
    if (taskId === null || !task || !TASK_TERMINAL[task.status]) return;
    if (task.status === "done") {
      void qc.invalidateQueries({ queryKey: ["datapage", "/scheduled-reports"] });
      setRunOutcome({ ok: true, text: "run finished -- last_run_at refreshes on the row" });
    } else {
      setRunOutcome({ ok: false, text: `run ${task.status}${task.error ? ` \u2014 ${task.error}` : ""}` });
    }
    setTaskId(null);
  }, [taskQ.data, taskId, qc]);

  const onTrigger = (): void => {
    setConfirmOpen(false);
    setTriggerError(null);
    setManualQueued(false);
    setRunOutcome(null);
    triggerMut.mutate();
  };

  const pollStatus = taskId !== null ? (taskQ.data?.status ?? "queued") : null;

  /* ---- parsed row fields ------------------------------------------------ */

  const recipientsRaw = String(row["recipient_emails_json"] ?? "");
  let recipientList: string[] | null = null;
  try {
    const parsed: unknown = JSON.parse(recipientsRaw);
    if (Array.isArray(parsed)) recipientList = parsed.map(String);
  } catch {
    recipientList = null;
  }

  const configRaw = row["config_json"];
  let configParsed: unknown = null;
  let configRawStr = "";
  if (configRaw !== undefined && configRaw !== null) {
    configRawStr = String(configRaw);
    try {
      configParsed = JSON.parse(configRawStr);
    } catch {
      configParsed = null;
    }
  }

  /* ---- render ----------------------------------------------------------- */

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <section className="flex flex-col gap-1 rounded-md border border-border bg-muted/30 p-3">
        <h3 className="text-xs uppercase tracking-[0.14em] text-muted-foreground">last run</h3>
        <span className="font-mono text-[13px]">{lastRunAt ?? "never"}</span>
      </section>

      <div className="flex flex-col items-start gap-2">
        <Button onClick={() => setConfirmOpen(true)} disabled={id === "" || triggerMut.isPending}>
          trigger now
        </Button>
        <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Trigger this report now?</AlertDialogTitle>
              <AlertDialogDescription>
                The report will be queued for immediate execution in addition to its cron schedule.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={onTrigger}>Trigger report</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        {triggerError ? <Alert variant="destructive"><AlertDescription>{triggerError}</AlertDescription></Alert> : null}
        {manualQueued ? (
          <Alert role="status"><AlertDescription>queued -- no worker attached; the run happens on the next worker cycle</AlertDescription></Alert>
        ) : null}
        {pollStatus !== null ? <Badge variant="outline" role="status">{pollStatus}</Badge> : null}
        {runOutcome ? (
          <Alert variant={runOutcome.ok ? "default" : "destructive"} role={runOutcome.ok ? "status" : "alert"}>
            <AlertDescription>{runOutcome.text}</AlertDescription>
          </Alert>
        ) : null}
      </div>

      <dl className="grid grid-cols-[140px_1fr] content-start gap-x-3 gap-y-1.5 text-[13px]">
        <dt className="text-xs text-muted-foreground">name</dt><dd className="min-w-0 break-words">{String(row["name"] ?? "—")}</dd>
        <dt className="text-xs text-muted-foreground">report type</dt><dd className="min-w-0 font-mono break-words">{reportType || "—"}</dd>
        <dt className="text-xs text-muted-foreground">recipients</dt>
        <dd className="flex min-w-0 flex-wrap items-center gap-1.5 break-words">
          {recipientList !== null ? recipientList.length > 0 ? recipientList.map((recipient) => <Badge key={recipient} variant="secondary">{recipient}</Badge>) : "—" : recipientsRaw}
        </dd>
        <dt className="text-xs text-muted-foreground">options</dt>
        <dd className="min-w-0 break-words">{configParsed !== null ? <StructuredValue value={configParsed} /> : configRawStr || "—"}</dd>
        <dt className="text-xs text-muted-foreground">cron</dt>
        <dd className="flex min-w-0 flex-wrap items-center gap-1.5 break-words">
          <span className="font-mono">{cronExpr || "—"}</span>
          {cronExpr ? <span className="text-xs text-muted-foreground">{humanizeCron(cronExpr)}</span> : null}
        </dd>
        <dt className="text-xs text-muted-foreground">active</dt><dd>{isActive ? "yes" : "no"}</dd>
        <dt className="text-xs text-muted-foreground">created</dt><dd className="break-words">{createdAt}</dd>
        <dt className="text-xs text-muted-foreground">updated</dt><dd className="break-words">{updatedAt}</dd>
      </dl>
    </div>
  );
}
