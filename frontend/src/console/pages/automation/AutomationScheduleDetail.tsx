import { useState } from "react";
import type { JSX } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import {
  getAutomationGovernanceExport,
  useAutomationActions,
  useAutomationScheduleRuns,
  useUpdateAutomationSchedule,
} from "../../../api/automation";
import type { AutomationSchedule } from "../../../api/automation";
import { requireCurrentIcuHubGrantId } from "../../../api/icuhubGrant";
import { getPentestAssessment, pentestKeys } from "../../../api/pentest";
import { readScheduleReviewedDraftBinding } from "../pentest/agentEndpoint/checksModel";
import { formatAgentEndpointAssessmentBinding } from "../pentest/agentEndpoint/route";
import { apiErrMessage } from "../../wizards";
import type { PageOpenerProps } from "../../contract";
import "./automation.css";

function LinkedAssessmentButton({
  assessmentId,
  scheduleId,
  onOpenPage,
}: {
  assessmentId: string;
  scheduleId: string;
  onOpenPage: NonNullable<PageOpenerProps["onOpenPage"]>;
}): JSX.Element {
  const assessmentQ = useQuery({
    queryKey: pentestKeys.assessment(assessmentId),
    queryFn: () => getPentestAssessment(assessmentId),
  });
  const assessment = assessmentQ.data;
  const scheduleDraft = readScheduleReviewedDraftBinding(scheduleId);
  const reviewedDraft = assessment && scheduleDraft?.targetId === assessment.target_id ? scheduleDraft : null;
  return (
    <div className="automation-assessment-link">
      <Button
        type="button"
        variant="ghost"
        disabled={!assessment}
        onClick={() => {
          if (!assessment) return;
          onOpenPage(
            "pentest",
            "assessments",
            `Assessment ${assessment.id}`,
            formatAgentEndpointAssessmentBinding({
              assessmentId: assessment.id,
              targetId: assessment.target_id,
              draftId: reviewedDraft?.draftId ?? null,
              integrationId: reviewedDraft?.integrationId ?? assessment.integration_id ?? null,
            }),
          );
        }}
      >
        {assessmentQ.isPending ? "Loading assessment…" : "Open linked assessment"}
      </Button>
      {assessment && !reviewedDraft ? (
        <Alert role="note">
          <AlertTitle>Original reviewed draft is unavailable in this browser session.</AlertTitle>
          <AlertDescription>Results remain available. Returning to Checks will require a new campaign review.</AlertDescription>
        </Alert>
      ) : null}
      {assessmentQ.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Unable to restore assessment workstream</AlertTitle>
          <AlertDescription>{apiErrMessage(assessmentQ.error)}</AlertDescription>
          <Button type="button" variant="ghost" onClick={() => void assessmentQ.refetch()}>Retry assessment</Button>
        </Alert>
      ) : null}
    </div>
  );
}

/** Schedule detail keeps dispatch occurrences distinct from actual assessments. */
export function AutomationScheduleDetail({
  row,
  onOpenPage,
}: {
  row: Record<string, unknown>;
  onOpenPage?: PageOpenerProps["onOpenPage"];
}): JSX.Element {
  const schedule = row as unknown as AutomationSchedule;
  const scheduleId = typeof row.id === "string" ? row.id : "";
  const runsQ = useAutomationScheduleRuns(scheduleId, scheduleId !== "");
  const actionsQ = useAutomationActions();
  const update = useUpdateAutomationSchedule();
  const [actionError, setActionError] = useState<unknown>(null);
  const action = actionsQ.data?.find((candidate) => candidate.action_id === schedule.action_id) ?? null;
  const tombstoned = Boolean(schedule.deleted_at);
  const exportGovernance = useMutation({
    mutationFn: getAutomationGovernanceExport,
    onSuccess: (value) => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "aila-automation-governance-export.json";
      anchor.click();
      URL.revokeObjectURL(url);
    },
  });

  async function setEnabled(enabled: boolean): Promise<void> {
    setActionError(null);
    try {
      const grantId = enabled && action?.requires_icuhub_grant
        ? await requireCurrentIcuHubGrantId()
        : undefined;
      await update.mutateAsync({
        id: scheduleId,
        body: { enabled, ...(grantId ? { icuhub_grant_id: grantId } : {}) },
      });
    } catch (error) {
      setActionError(error);
    }
  }

  return (
    <div className="automation-schedule-detail">
      {tombstoned ? (
        <Alert>
          <AlertTitle>Schedule deleted</AlertTitle>
          <AlertDescription>
            Future dispatch is blocked. Occurrence history and assessment links are retained. Deleting the schedule did not cancel active local or remote work.
          </AlertDescription>
        </Alert>
      ) : null}
      <dl className="automation-detail-facts">
        <div><dt>Schedule</dt><dd>{scheduleId || "Not recorded"}</dd></div>
        <div><dt>Action</dt><dd>{schedule.action_id}</dd></div>
        <div><dt>Target</dt><dd>{schedule.target_name}</dd></div>
        <div><dt>Cron</dt><dd>{schedule.cron_expression} · {schedule.cron_timezone}</dd></div>
        <div><dt>State</dt><dd>{tombstoned ? "Deleted" : schedule.enabled ? "Enabled" : "Paused"}</dd></div>
        <div><dt>Revision</dt><dd>{schedule.revision}</dd></div>
        <div><dt>Creator</dt><dd>{schedule.created_by}</dd></div>
        <div><dt>Current owner</dt><dd>{schedule.owner_user_id ?? "Not recorded"}</dd></div>
        <div><dt>Executor</dt><dd>{schedule.execution_user_id ?? "Not recorded"}</dd></div>
        <div><dt>Last modifier</dt><dd>{schedule.modified_by ?? "Not recorded"}</dd></div>
        {schedule.disable_reason ? <div><dt>Disabled reason</dt><dd>{schedule.disable_reason}</dd></div> : null}
        {tombstoned ? <div><dt>Deleted by</dt><dd>{schedule.deleted_by ?? "Not recorded"}</dd></div> : null}
        {tombstoned ? <div><dt>Deleted at</dt><dd>{schedule.deleted_at}</dd></div> : null}
        {schedule.deleted_reason ? <div><dt>Deletion reason</dt><dd>{schedule.deleted_reason}</dd></div> : null}
      </dl>
      <div className="automation-detail-actions">
        {!tombstoned ? (
          <Button
            type="button"
            variant="outline"
            disabled={update.isPending || scheduleId === ""}
            onClick={() => void setEnabled(!schedule.enabled)}
          >
            {update.isPending ? "Updating…" : schedule.enabled ? "Pause schedule" : "Enable schedule"}
          </Button>
        ) : null}
        <Button type="button" variant="ghost" disabled={exportGovernance.isPending} onClick={() => exportGovernance.mutate()}>
          {exportGovernance.isPending ? "Exporting…" : "Export governance history"}
        </Button>
      </div>
      {actionError !== null ? <Alert variant="destructive"><AlertTitle>Unable to update schedule</AlertTitle><AlertDescription>{apiErrMessage(actionError)}</AlertDescription></Alert> : null}
      {exportGovernance.isError ? <Alert variant="destructive"><AlertTitle>Unable to export governance history</AlertTitle><AlertDescription>{apiErrMessage(exportGovernance.error)}</AlertDescription></Alert> : null}

      <section className="automation-run-history" aria-labelledby={`automation-runs-${scheduleId}`}>
        <h3 id={`automation-runs-${scheduleId}`}>Occurrence history</h3>
        <p>Dispatch outcomes are not assessment verdicts. Open a linked assessment to inspect actual evidence.</p>
        {runsQ.isPending ? <div role="status"><Spinner aria-hidden="true" /> Loading occurrence history…</div> : null}
        {runsQ.isError ? (
          <div>
            <Alert variant="destructive"><AlertTitle>Unable to load occurrence history</AlertTitle><AlertDescription>{apiErrMessage(runsQ.error)}</AlertDescription></Alert>
            <Button type="button" variant="ghost" onClick={() => void runsQ.refetch()}>Retry occurrences</Button>
          </div>
        ) : null}
        {runsQ.isSuccess && runsQ.data.length === 0 ? <Alert><AlertTitle>No occurrences recorded for this schedule.</AlertTitle></Alert> : null}
        {runsQ.isSuccess && runsQ.data.length > 0 ? (
          <ul className="automation-run-list" aria-label="Automation occurrences">
            {runsQ.data.map((run) => (
              <li key={run.id} className="automation-run-item">
                <div className="automation-run-heading"><strong>{run.outcome.replaceAll("_", " ")}</strong><span>Revision {run.schedule_revision}</span></div>
                <dl className="automation-detail-facts">
                  <div><dt>Occurrence UTC</dt><dd>{run.occurrence_at}</dd></div>
                  <div><dt>Started</dt><dd>{run.started_at}</dd></div>
                  <div><dt>Finished</dt><dd>{run.finished_at ?? "Not finished"}</dd></div>
                  <div><dt>Task</dt><dd>{run.task_id ?? "No task submitted"}</dd></div>
                  {run.coalesced_into_run_id ? <div><dt>Combined with occurrence</dt><dd>{run.coalesced_into_run_id}</dd></div> : null}
                  {run.detail ? <div><dt>Dispatch detail</dt><dd>{run.detail}</dd></div> : null}
                </dl>
                {run.linked_assessment_id && onOpenPage ? (
                  <LinkedAssessmentButton assessmentId={run.linked_assessment_id} scheduleId={scheduleId} onOpenPage={onOpenPage} />
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}
