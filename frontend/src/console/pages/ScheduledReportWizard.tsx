/**
 * ScheduledReportWizard -- the bespoke create surface for admin scheduled
 * reports (the detail-panel body the `admin:scheduled-reports` DataPage uses
 * lives in ./scheduledReport/ScheduledReportDetail). The scheduled-reports
 * slice owns its whole bespoke frontend across the ./scheduledReport/ files.
 *
 * The wizard opens as a registry window and drives `POST /scheduled-reports`
 * (routers/scheduled_reports.py) over five steps:
 *
 *   1. name the report + pick a report kind from the live catalog
 *      (GET /scheduled-reports/kinds -- today exactly one kind, fleet_health,
 *      but the step renders whatever the registry returns)
 *   2. configure the kind's options (typed form when `config_schema` is
 *      declared, key/value editor otherwise)
 *   3. recipients (one valid email per chip)
 *   4. schedule (shared preset picker + custom-cron + live "next 3 runs" preview)
 *   5. review + submit, then show the created report
 */

import { useEffect, useMemo, useState } from "react";
import type { ChangeEvent, JSX } from "react";

import type { ScheduledReportCreate, ScheduledReportRow } from "../../api/scheduledReports";
import { useCreateScheduledReport, useScheduledReportKinds } from "../../api/scheduledReports";
import type { WindowChromeProps } from "../contract";
import { css } from "../css";
import { ConsoleWindow } from "../window";
import {
  apiErrMessage,
  fieldCol,
  inputStyle,
  labelStyle,
  SchedulePicker,
  WizardShell,
  KeyValueEditor,
  FieldError,
  kvRowsToObject,
  cronFromSchedule,
  initialSchedule,
} from "../wizards";
import type { KVRow, ScheduleState, WizardFieldIssue, WizardStepDef, WizardSummaryItem } from "../wizards";
import { nextRuns } from "./cronPreview";
import { KindCatalog, TypedOptionsForm, optionInitialValue, scheduledReportOptionId } from "./scheduledReport/fields";
import { RecipientsEditor } from "./scheduledReport/RecipientsEditor";
import { CreatedPanel, ReportReview } from "./scheduledReport/review";

/* -------------------------------------------------------------------------- *
 * step chrome -- the five steps as WizardStepDefs the shared WizardShell reads
 * for its `step N of M` strip, purpose line, and progress segments.
 * -------------------------------------------------------------------------- */

const WIZARD_STEPS: WizardStepDef[] = [
  { id: "kind", title: "Choose a report", purpose: "Name the report and choose the generator it uses." },
  { id: "options", title: "Configure options", purpose: "Set the generator options using typed fields when a schema is available." },
  { id: "recipients", title: "Add recipients", purpose: "Add every email address that should receive the generated report." },
  { id: "schedule", title: "Set the schedule", purpose: "Choose when the report runs, using a preset or a custom cron in UTC." },
  { id: "review", title: "Review and create", purpose: "Check the report, recipients, and delivery schedule before creating it." },
];

export default function ScheduledReportWizard(props: WindowChromeProps): JSX.Element {
  const {
    onBack,
    onMinimize,
    isFullscreen,
    onToggleFullscreen,
    windowId,
    title: windowTitle,
    isFocused,
    onFocus,
  } = props;

  const kindsQ = useScheduledReportKinds();
  const createReport = useCreateScheduledReport();

  const kindsRows = kindsQ.data ?? [];
  const kindsErr = kindsQ.error ? apiErrMessage(kindsQ.error) : null;

  const [step, setStep] = useState<number>(1);
  const [name, setName] = useState<string>("");
  const [reportType, setReportType] = useState<string>("");
  const [typedOptions, setTypedOptions] = useState<Record<string, string | boolean>>({});
  const [kvRows, setKvRows] = useState<KVRow[]>([]);
  const [recipients, setRecipients] = useState<string[]>([]);
  const [schedule, setSchedule] = useState<ScheduleState>(initialSchedule);
  const [isActive, setIsActive] = useState<boolean>(true);
  const [created, setCreated] = useState<ScheduledReportRow | null>(null);
  const [error, setError] = useState<string | null>(null);

  const selectedKind = useMemo(
    () => kindsRows.find((k) => k.report_type === reportType) ?? null,
    [kindsRows, reportType],
  );

  // Seed the typed options from the selected kind's schema (defaults / first
  // option) and reset the key/value rows whenever the kind changes, so option
  // values from kind A never leak into a POST for kind B.
  useEffect(() => {
    const schema = selectedKind?.config_schema ?? [];
    const next: Record<string, string | boolean> = {};
    for (const opt of schema) next[opt.key] = optionInitialValue(opt);
    setTypedOptions(next);
    setKvRows([]);
  }, [selectedKind]);

  const cronExpr = cronFromSchedule(schedule);
  const cronRuns = nextRuns(cronExpr, 3);

  // Per-step validation as the WizardShell contract wants it: an empty list
  // enables the shell's primary control; a non-empty list disables it AND the
  // shell renders each issue by label + reason (no silent disables).
  const stepIssues = (n: number): WizardFieldIssue[] => {
    if (n === 1) {
      const out: WizardFieldIssue[] = [];
      if (name.trim() === "") out.push({ label: "Report name", reason: "enter a name", fieldId: "scheduled-report-name" });
      if (kindsQ.isLoading) out.push({ label: "Report kinds", reason: "wait for the catalog to load", fieldId: "scheduled-report-kind-catalog" });
      if (kindsQ.isError) out.push({ label: "Report kinds", reason: "could not load; retry the catalog request", fieldId: "scheduled-report-kind-catalog" });
      if (reportType.trim() === "" && !kindsQ.isLoading && !kindsQ.isError) out.push({ label: "Report kind", reason: "choose one to continue", fieldId: "scheduled-report-kind-catalog" });
      return out;
    }
    if (n === 2 && selectedKind && selectedKind.config_schema.length > 0) {
      const out: WizardFieldIssue[] = [];
      for (const option of selectedKind.config_schema) {
        if (!option.required) continue;
        const currentValue = typedOptions[option.key];
        if (currentValue === undefined || String(currentValue).trim() === "") {
          out.push({ label: option.label, reason: "enter a value", fieldId: scheduledReportOptionId(option.key) });
        }
      }
      return out;
    }
    if (n === 3) {
      return recipients.length === 0
        ? [{ label: "Recipients", reason: "add at least one valid email address", fieldId: "scheduled-report-recipients" }]
        : [];
    }
    if (n === 4) {
      const fieldId = schedule.presetId === "custom" ? "scheduled-report-schedule-expression" : "scheduled-report-schedule-preset";
      if (cronExpr.trim() === "") {
        return [{ label: "Schedule", reason: "enter a valid cron expression", fieldId }];
      }
      if (cronRuns.length === 0) {
        return [{ label: "Schedule", reason: "no fire time in the next 370 days; adjust the expression", fieldId }];
      }
      return [];
    }
    return [];
  };

  const issues = stepIssues(step);
  const canAdvance = issues.length === 0;

  const goNext = (): void => {
    if (!canAdvance) return;
    setError(null);
    setStep(Math.min(step + 1, 5));
  };
  const goBack = (): void => {
    setError(null);
    setStep(Math.max(step - 1, 1));
  };

  const configForSubmit = useMemo<Record<string, unknown>>(() => {
    if (selectedKind && selectedKind.config_schema.length > 0) {
      const out: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(typedOptions)) out[key] = val;
      return out;
    }
    return kvRowsToObject(kvRows);
  }, [selectedKind, typedOptions, kvRows]);

  const canSubmit =
    step === 5 &&
    !created &&
    !createReport.isPending &&
    name.trim() !== "" &&
    reportType.trim() !== "" &&
    cronExpr.trim() !== "" &&
    recipients.length > 0;

  async function onSubmit(): Promise<void> {
    if (!canSubmit) return;
    setError(null);
    const body: ScheduledReportCreate = {
      name: name.trim(),
      report_type: reportType.trim(),
      cron_expression: cronExpr.trim(),
      recipient_emails_json: JSON.stringify(recipients),
      config_json: JSON.stringify(configForSubmit),
      is_active: isActive,
    };
    try {
      const result = await createReport.mutateAsync(body);
      setCreated(result);
    } catch (err) {
      setError(`Could not create the scheduled report: ${apiErrMessage(err)}`);
    }
  }

  /* ---- per-step body ---------------------------------------------------- */

  const step1 = (
    <div style={css("display:flex;flex-direction:column;gap:16px;")}>
      <div style={fieldCol}>
        <label htmlFor="scheduled-report-name" style={labelStyle}>Report name</label>
        <input
          id="scheduled-report-name"
          style={inputStyle}
          value={name}
          placeholder="Fleet weekly summary"
          aria-invalid={Boolean(issues.find((issue) => issue.fieldId === "scheduled-report-name"))}
          aria-describedby={issues.some((issue) => issue.fieldId === "scheduled-report-name") ? "scheduled-report-name-error" : undefined}
          onChange={(event: ChangeEvent<HTMLInputElement>): void => setName(event.target.value)}
        />
        <FieldError fieldId="scheduled-report-name" message={issues.find((issue) => issue.fieldId === "scheduled-report-name")?.reason} />
      </div>
      <KindCatalog
        kinds={kindsRows}
        loading={kindsQ.isLoading}
        error={kindsErr}
        selectedType={reportType}
        onPick={(type) => setReportType(type)}
        onRetry={(): void => void kindsQ.refetch()}
      />
    </div>
  );

  const step2 = (
    <div style={css("display:flex;flex-direction:column;gap:12px;")}>
      {selectedKind && selectedKind.config_schema.length > 0 ? (
        <TypedOptionsForm
          schema={selectedKind.config_schema}
          values={typedOptions}
          issues={issues}
          onChange={(key, value) => setTypedOptions((currentValues) => ({ ...currentValues, [key]: value }))}
        />
      ) : (
        <>
          <p style={css("margin:0;font-size:14px;color:var(--text-muted);")}>This report kind has no typed options. Add only the key/value options its generator accepts.</p>
          <KeyValueEditor idPrefix="scheduled-report-options" rows={kvRows} onChange={setKvRows} />
        </>
      )}
    </div>
  );

  const step3 = (
    <RecipientsEditor
      recipients={recipients}
      onChange={setRecipients}
      error={issues.find((issue) => issue.fieldId === "scheduled-report-recipients")?.reason}
    />
  );

  const step4 = (
    <SchedulePicker
      idPrefix="scheduled-report-schedule"
      st={schedule}
      error={issues.find((issue) => issue.label === "Schedule")?.reason}
      onChange={(patch) => setSchedule((currentSchedule) => ({ ...currentSchedule, ...patch }))}
    />
  );

  const step5 = (
    <ReportReview
      name={name}
      selectedKind={selectedKind}
      config={configForSubmit}
      recipients={recipients}
      cronExpr={cronExpr}
      cronRuns={cronRuns}
      isActive={isActive}
      onToggleActive={setIsActive}
    />
  );

  const stepBodies = [step1, step2, step3, step4, step5];
  const summary: WizardSummaryItem[] = [];
  if (step >= 2) {
    summary.push({ label: "Report name", value: name });
    summary.push({ label: "Report kind", value: selectedKind?.name ?? reportType });
  }
  if (step >= 3) {
    const optionCount = Object.keys(configForSubmit).length;
    summary.push({ label: "Options", value: optionCount === 0 ? "None" : `${optionCount} configured` });
  }
  if (step >= 4) summary.push({ label: "Recipients", value: recipients.join(", ") });
  if (step >= 5) summary.push({ label: "Schedule", value: cronExpr });

  /* ---- render ----------------------------------------------------------- */

  const statusStrip = (
    <>
      <span
        style={{
          display: "flex",
          alignItems: "center",
          padding: "0 11px",
          background: "var(--accent)",
          color: "var(--text-on-accent)",
          fontWeight: 700,
          letterSpacing: "0.14em",
        }}
      >
        {"admin \u00b7 new scheduled report"}
      </span>
      <span
        style={{
          display: "flex",
          alignItems: "center",
          padding: "0 11px",
          textTransform: "none",
          letterSpacing: "0.03em",
          color: "var(--text-muted)",
        }}
      >
        POST /scheduled-reports
      </span>
      <span style={{ flex: 1 }} />
    </>
  );

  return (
    <ConsoleWindow
      id={windowId}
      kind="page"
      title={windowTitle}
      isFullscreen={isFullscreen}
      isFocused={isFocused}
      onFocus={onFocus}
      onClose={onBack}
      onMinimize={onMinimize}
      onToggleFullscreen={onToggleFullscreen}
      footerExtras={statusStrip}
    >
      {created ? (
        <main
          style={{
            flex: 1,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
            gap: 14,
            overflow: "auto",
            padding: 18,
          }}
        >
          <CreatedPanel created={created} recipients={recipients} />
          <div>
            <button
              type="button"
              onClick={onBack}
              style={css(
                "padding:8px 14px;min-height:44px;font-family:var(--font-sans,system-ui,sans-serif);font-size:14px;color:var(--text-primary);background:transparent;border:1px solid var(--border-soft);border-radius:4px;cursor:pointer;",
              )}
            >
              Close
            </button>
          </div>
        </main>
      ) : (
        <main style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
          <div style={{ flex: 1, minHeight: 0 }}>
            <WizardShell
              heading="New scheduled report"
              steps={WIZARD_STEPS}
              current={step - 1}
              issues={issues}
              summary={summary}
              onBack={goBack}
              onNext={goNext}
              onFinish={(): void => void onSubmit()}
              finishLabel="create report"
              busy={createReport.isPending}
              error={error}
              onRetry={(): void => void onSubmit()}
              retryLabel="Retry create report"
            >
              {stepBodies[step - 1]}
            </WizardShell>
          </div>
        </main>
      )}
    </ConsoleWindow>
  );
}
