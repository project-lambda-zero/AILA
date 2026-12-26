/** Forensics intake: configure, review, create and check readiness, then open. */

import { useEffect, useState } from "react";
import type { JSX } from "react";

import { apiFetch } from "../../api/client";
import type { IntakeWizardProps } from "../contract";
import { css } from "../css";
import {
  FieldError,
  WizardShell,
  WizardSummaryList,
  apiErrMessage,
  fieldCol,
  helpText,
  inputStyle,
  inputStyleRaw,
  labelStyle,
  selectStyle,
} from "../wizards";
import type { WizardFieldIssue, WizardStepDef, WizardSummaryItem } from "../wizards";
import type { ForensicsCfg } from "./config";
import { INTAKE } from "./config";

interface SystemOption { id: number; name: string; host: string; distro: string }
interface ReadinessTool { tool_name: string; required: boolean; status: string; version: string | null; message: string | null }
interface ReadinessResult {
  ready: boolean;
  system_name: string;
  analyzer_os: string;
  tools: ReadinessTool[];
  message: string;
}

const choiceButton = (active: boolean): string =>
  `min-height:44px;padding:10px 12px;text-align:left;font-family:var(--font-sans,system-ui,sans-serif);font-size:14px;color:var(--text-primary);background:${active ? "color-mix(in srgb,var(--accent) 10%,transparent)" : "var(--surface-card)"};border:1px solid ${active ? "var(--accent)" : "var(--border-soft)"};border-radius:4px;cursor:pointer;`;

function ToolChecks({ tools }: { tools: ReadinessTool[] }): JSX.Element {
  return (
    <section aria-label="Analyzer tool checks" style={css("display:flex;flex-direction:column;gap:8px;")}>
      <h4 style={css("margin:0;font-size:14px;")}>Tool checks</h4>
      {tools.map((tool) => {
        const available = tool.status === "ok" || tool.status === "present" || tool.status === "available";
        return (
          <div key={tool.tool_name} style={css("display:flex;align-items:center;flex-wrap:wrap;gap:10px;padding:10px;border:1px solid var(--border-soft);background:var(--surface-sunk);border-radius:4px;")}>
            <span style={css("display:flex;flex-direction:column;flex:1 1 220px;min-width:0;gap:4px;")}>
              <span style={css("font-size:14px;color:var(--text-primary);")}>{tool.tool_name}{tool.required ? "" : " (optional)"}</span>
              <span style={css("font-size:12px;color:var(--text-muted);overflow-wrap:anywhere;")}>{tool.version || tool.message || "No version detail"}</span>
            </span>
            <span style={css(`font-size:14px;color:${available ? "var(--status-ok)" : "var(--status-warn)"};`)}>{tool.status}</span>
          </div>
        );
      })}
    </section>
  );
}

export function ForensicsWizard({ onBind }: { onBind: IntakeWizardProps["onBind"] }): JSX.Element {
  const cfg: ForensicsCfg = INTAKE.forensics;
  const [step, setStep] = useState(0);
  const [kind, setKind] = useState("disk_evidence");
  const [desc, setDesc] = useState<Record<string, string>>({ analyzer_os: "linux" });
  const [systems, setSystems] = useState<SystemOption[]>([]);
  const [systemsLoading, setSystemsLoading] = useState(true);
  const [systemsError, setSystemsError] = useState<string | null>(null);
  const [systemsReload, setSystemsReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [result, setResult] = useState<ReadinessResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setSystemsLoading(true);
    setSystemsError(null);
    apiFetch<{ items?: SystemOption[] }>("/systems?page_size=100")
      .then((data) => { if (live) setSystems(data.items ?? []); })
      .catch((requestError: unknown) => {
        if (live) setSystemsError(apiErrMessage(requestError));
      })
      .finally(() => { if (live) setSystemsLoading(false); });
    return () => { live = false; };
  }, [systemsReload]);

  const clearCreatedAttempt = (): void => {
    if (projectId === null) return;
    setProjectId(null);
    setResult(null);
    setError(null);
  };

  const setDescField = (name: string, value: string): void => {
    clearCreatedAttempt();
    setDesc((current) => ({ ...current, [name]: value }));
  };

  const projectName = desc["project_name"] ?? "";
  const description = desc["description"] ?? "";
  const machineId = desc["analyzer_machine"] ?? "";
  const evidenceDirectory = desc["evidence_directory"] ?? "";
  const analyzerOs = desc["analyzer_os"] ?? "linux";
  const currentKind = kind ?? "disk_evidence";
  const activeKind = cfg.projectKinds.find((item) => item.k === currentKind) ?? cfg.projectKinds[0];
  const activeOs = cfg.osKinds.find((item) => item.k === analyzerOs) ?? cfg.osKinds[0];
  const readyToCheck = projectName.trim() !== "" && machineId.trim() !== "" && evidenceDirectory.trim() !== "";

  const onCheck = async (): Promise<void> => {
    if (!readyToCheck || busy) return;
    const systemId = Number(machineId);
    if (!Number.isFinite(systemId) || systemId <= 0) {
      setError("Choose a valid analyzer system before running the readiness check.");
      return;
    }
    setBusy(true);
    setError(null);
    setStep(2);
    const existingProjectId = projectId;
    try {
      let checkedProjectId = existingProjectId;
      if (checkedProjectId === null) {
        const created = await apiFetch<{ id: string; name: string }>("/forensics/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: projectName,
            description,
            system_id: systemId,
            evidence_directory: evidenceDirectory,
            analyzer_os: analyzerOs,
            project_kind: currentKind,
          }),
        });
        checkedProjectId = created.id;
        setProjectId(created.id);
      }
      const readiness = await apiFetch<ReadinessResult>(`/forensics/projects/${checkedProjectId}/readiness-check`, { method: "POST" });
      setResult(readiness);
      if (readiness.ready) {
        setStep(3);
      } else {
        setError(`Analyzer readiness check failed: ${readiness.message || "a required tool is unavailable"}. Fix the analyzer and retry the check.`);
        setStep(2);
      }
    } catch (requestError) {
      const operation = existingProjectId ? "check analyzer readiness" : "create the project and check readiness";
      setError(`Could not ${operation}: ${apiErrMessage(requestError)}. Your entries are preserved.`);
      setStep(2);
    } finally {
      setBusy(false);
    }
  };

  const onConfirm = (): void => {
    if (projectId && result?.ready === true) onBind({ id: projectId, title: projectName });
  };

  const steps: WizardStepDef[] = [
    { id: "configure", title: "Configure evidence", purpose: "Choose the project, analyzer system, evidence directory, and operating system." },
    { id: "review", title: "Review configuration", purpose: "Check every value before the backend creates the project." },
    { id: "readiness", title: "Check analyzer readiness", purpose: "The backend creates the project once and checks every required tool." },
    { id: "confirm", title: "Review and open", purpose: "Confirm the readiness result and open the case." },
  ];

  const issues: WizardFieldIssue[] = [];
  if (step === 0) {
    if (projectName.trim() === "") issues.push({ label: "Project name", reason: "enter a project name", fieldId: "fx-project-name" });
    if (evidenceDirectory.trim() === "") issues.push({ label: "Evidence directory", reason: "enter an absolute path on the analyzer", fieldId: "fx-evidence-directory" });
    if (machineId.trim() === "") issues.push({ label: "Analyzer system", reason: "choose a registered system", fieldId: "fx-analyzer-system" });
    else if (!Number.isFinite(Number(machineId)) || Number(machineId) <= 0) issues.push({ label: "Analyzer system", reason: "choose a valid registered system", fieldId: "fx-analyzer-system" });
  } else if (step === 3 && result?.ready !== true) {
    issues.push({ label: "Readiness", reason: "go back and run a successful analyzer check" });
  }

  const summary: WizardSummaryItem[] = [];
  if (step >= 1) {
    summary.push(
      { label: "Project", value: projectName },
      { label: "Project kind", value: activeKind?.l ?? currentKind },
      { label: "Analyzer", value: systems.find((system) => String(system.id) === machineId)?.name ?? machineId },
      { label: "Analyzer OS", value: activeOs?.l ?? analyzerOs },
      { label: "Evidence directory", value: evidenceDirectory },
    );
  }
  if (step >= 3) summary.push({ label: "Readiness", value: result?.ready ? "Passed" : "Not passed" });

  const issueFor = (fieldId: string): string | undefined => issues.find((issue) => issue.fieldId === fieldId)?.reason;
  const configure = (
    <div style={css("display:flex;flex-direction:column;gap:16px;")}>
      <div style={fieldCol}>
        <label htmlFor="fx-project-name" style={labelStyle}>Project name</label>
        <input id="fx-project-name" value={projectName} onChange={(event) => setDescField("project_name", event.target.value)} placeholder="Project name" aria-invalid={Boolean(issueFor("fx-project-name"))} aria-describedby={issueFor("fx-project-name") ? "fx-project-name-error" : undefined} style={inputStyle} />
        <FieldError fieldId="fx-project-name" message={issueFor("fx-project-name")} />
      </div>
      <div style={fieldCol}>
        <label htmlFor="fx-description" style={labelStyle}>Description (optional)</label>
        <textarea id="fx-description" value={description} onChange={(event) => setDescField("description", event.target.value)} placeholder="Brief description of the investigation" rows={3} style={css(`${inputStyleRaw}min-height:88px;resize:vertical;`)} />
      </div>
      <div style={fieldCol}>
        <label htmlFor="fx-analyzer-system" style={labelStyle}>Analyzer system</label>
        <select id="fx-analyzer-system" value={machineId} disabled={systemsLoading || systemsError !== null} onChange={(event) => setDescField("analyzer_machine", event.target.value)} aria-invalid={Boolean(issueFor("fx-analyzer-system"))} aria-describedby={issueFor("fx-analyzer-system") ? "fx-analyzer-system-error" : undefined} style={selectStyle}>
          <option value="">Select a system…</option>
          {systems.map((system) => <option key={system.id} value={String(system.id)}>{system.name} · {system.distro || system.host}</option>)}
        </select>
        {systemsLoading ? <span role="status" style={helpText}>Loading registered systems…</span> : null}
        {systemsError ? (
          <span role="alert" style={css("font-size:14px;color:var(--status-warn);")}>Could not load analyzer systems: {systemsError}. <button type="button" onClick={() => setSystemsReload((value) => value + 1)} style={css("min-height:32px;font-size:14px;text-decoration:underline;background:transparent;border:0;color:inherit;cursor:pointer;")}>Retry loading systems</button></span>
        ) : null}
        {!systemsLoading && !systemsError && systems.length === 0 ? <span style={helpText}>No systems are registered. Add one on the Systems page first.</span> : null}
        <FieldError fieldId="fx-analyzer-system" message={issueFor("fx-analyzer-system")} />
      </div>
      <fieldset style={css("margin:0;padding:0;border:0;")}>
        <legend style={labelStyle}>Project kind</legend>
        <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:8px;margin-top:8px;")}>
          {cfg.projectKinds.map((projectKind) => (
            <button key={projectKind.k} type="button" aria-pressed={currentKind === projectKind.k} onClick={() => { clearCreatedAttempt(); setKind(projectKind.k); }} style={css(`${choiceButton(currentKind === projectKind.k)}display:flex;flex-direction:column;gap:6px;`)}>
              <span>{projectKind.l}</span><span style={css("font-size:12px;color:var(--text-muted);")}>{projectKind.sub}</span>
            </button>
          ))}
        </div>
        <p style={helpText}>{activeKind?.explain ?? ""}</p>
      </fieldset>
      <fieldset style={css("margin:0;padding:0;border:0;")}>
        <legend style={labelStyle}>Analyzer operating system</legend>
        <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(140px,100%),1fr));gap:8px;margin-top:8px;")}>
          {cfg.osKinds.map((os) => <button key={os.k} type="button" aria-pressed={analyzerOs === os.k} onClick={() => setDescField("analyzer_os", os.k)} style={css(choiceButton(analyzerOs === os.k))}>{os.l}</button>)}
        </div>
        <p style={helpText}>{activeOs?.explain ?? ""}</p>
      </fieldset>
      <div style={fieldCol}>
        <label htmlFor="fx-evidence-directory" style={labelStyle}>Evidence directory</label>
        <input id="fx-evidence-directory" value={evidenceDirectory} onChange={(event) => setDescField("evidence_directory", event.target.value)} placeholder="Absolute path on the analyzer" aria-invalid={Boolean(issueFor("fx-evidence-directory"))} aria-describedby={issueFor("fx-evidence-directory") ? "fx-evidence-directory-error" : undefined} style={inputStyle} />
        <FieldError fieldId="fx-evidence-directory" message={issueFor("fx-evidence-directory")} />
      </div>
    </div>
  );

  const reviewItems: WizardSummaryItem[] = [
    { label: "Project name", value: projectName },
    { label: "Description", value: description || "None" },
    { label: "Project kind", value: activeKind?.l ?? currentKind },
    { label: "Analyzer system", value: systems.find((system) => String(system.id) === machineId)?.name ?? machineId },
    { label: "Analyzer OS", value: activeOs?.l ?? analyzerOs },
    { label: "Evidence directory", value: evidenceDirectory },
  ];

  let body: JSX.Element;
  if (step === 0) body = configure;
  else if (step === 1) body = (
    <div style={css("display:flex;flex-direction:column;gap:16px;")}>
      <p style={helpText}>The next step creates this project and runs its readiness check. Use Back to change any value.</p>
      <WizardSummaryList title="Forensics project review" items={reviewItems} />
    </div>
  );
  else if (step === 2) body = (
    <div style={css("display:flex;flex-direction:column;gap:12px;")}>
      <p role="status" style={css("margin:0;font-size:14px;color:var(--text-muted);")}>{busy ? `Creating the project if needed and checking ${evidenceDirectory} on the selected analyzer.` : "The readiness check has stopped. Review the result and use the specific retry action below."}</p>
      {result?.message ? <p style={css("margin:0;font-size:14px;")}>{result.message}</p> : null}
      {result ? <ToolChecks tools={result.tools} /> : null}
    </div>
  );
  else body = (
    <div style={css("display:flex;flex-direction:column;gap:16px;")}>
      <p style={css("margin:0;padding:12px;border:1px solid var(--status-ok);font-size:14px;color:var(--text-primary);")}>{result?.message || "The analyzer is ready. Open the case to continue."}</p>
      <WizardSummaryList title="Ready case" items={[...reviewItems, { label: "Readiness", value: "Passed" }]} />
      {result ? <ToolChecks tools={result.tools} /> : null}
    </div>
  );

  return (
    <WizardShell
      heading={cfg.title}
      steps={steps}
      current={step}
      issues={issues}
      summary={summary}
      onBack={() => setStep((current) => Math.max(0, current - 1))}
      onNext={() => { if (step === 0) setStep(1); else if (step === 1) void onCheck(); }}
      onFinish={onConfirm}
      nextLabel={step === 0 ? "Review configuration" : "Create and check"}
      finishLabel="Open case"
      busy={busy}
      error={step === 2 ? error : null}
      onRetry={() => void onCheck()}
      retryLabel={projectId ? "Retry readiness check" : "Retry create and check"}
      showPrimary={step !== 2}
    >
      {body}
    </WizardShell>
  );
}
