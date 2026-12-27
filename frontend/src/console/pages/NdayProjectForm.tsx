/** N-day CVE reproduction project form and CVE detail action. */

import { useEffect, useMemo, useState } from "react";
import type { JSX, ReactNode } from "react";

import type {
  CreatedVRProject,
  TargetIngestionSpecPayload,
} from "../../api/intake";
import { useCreateVrProject, useVrCves, useWorkspaces } from "../../api/intake";
import type { IcuHubConnection } from "../../api/icuhub";
import {
  buildVRSourceDescriptor,
  repositorySemantics,
  useIcuHubSourceConnections,
  validateIcuHubRef,
  validateIcuHubRepository,
} from "../../api/sourceIntake";
import { useSystems } from "../../api/systems";
import type { EntityBindingProps, PageOpenerProps, WindowChromeProps } from "../contract";
import { Panel } from "../ui";
import { css } from "../css";
import { ConsoleWindow } from "../window";
import { StructuredValue } from "./StructuredValue";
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

type TargetMode = "binary" | "git_repo" | "icuhub" | "source_archive" | "http_url";

const MODE_LABELS: Array<[TargetMode, string]> = [
  ["binary", "Existing binary"],
  ["git_repo", "Git repository"],
  ["icuhub", "ICUHUB"],
  ["source_archive", "Source archive"],
  ["http_url", "Download URL"],
];

const TARGET_CLASSES = [
  "native", "kernel", "hypervisor", "jvm", "python", "javascript",
  "php", "go", "rust", "android", "ios", "dotnet",
] as const;

interface IngestState {
  mode: TargetMode;
  binaryId: string;
  repoUrl: string;
  connectionId: string;
  repository: string;
  archive: File | null;
  vulnerableRef: string;
  patchedRef: string;
  buildCommand: string;
  buildArtifact: string;
  downloadUrl: string;
}

const emptyIngest = (): IngestState => ({
  mode: "git_repo",
  binaryId: "",
  repoUrl: "",
  connectionId: "",
  repository: "",
  archive: null,
  vulnerableRef: "",
  patchedRef: "",
  buildCommand: "",
  buildArtifact: "",
  downloadUrl: "",
});

function ingestReady(state: IngestState, connections: IcuHubConnection[]): boolean {
  if (state.mode === "binary") return state.binaryId.trim() !== "";
  if (state.mode === "git_repo") return state.repoUrl.trim() !== "";
  if (state.mode === "source_archive") return state.archive !== null && state.buildArtifact.trim() !== "";
  if (state.mode === "icuhub") {
    const connection = connections.find((item) => item.id === state.connectionId);
    if (!connection || state.buildArtifact.trim() === "") return false;
    const ref = state.patchedRef || state.vulnerableRef;
    return validateIcuHubRepository(connection.kind, state.repository) === null && validateIcuHubRef(ref) === null;
  }
  return state.downloadUrl.trim() !== "";
}

function buildSpec(
  state: IngestState,
  targetClass: string,
  sourceAvailable: boolean,
  patched: boolean,
  connections: IcuHubConnection[],
): TargetIngestionSpecPayload {
  const base = { target_class: targetClass, source_available: sourceAvailable };
  if (state.mode === "binary") return { ...base, input_source: "upload", binary_id: state.binaryId.trim() };
  if (state.mode === "git_repo") {
    return {
      ...base,
      input_source: "git_repo",
      repo_url: state.repoUrl.trim(),
      vulnerable_ref: state.vulnerableRef.trim() || null,
      patched_ref: patched ? state.patchedRef.trim() || null : null,
      build_command: state.buildCommand.trim() || null,
      build_artifact: state.buildArtifact.trim() || null,
    };
  }
  if (state.mode === "icuhub") {
    const connection = connections.find((item) => item.id === state.connectionId);
    const ref = patched ? state.patchedRef : state.vulnerableRef;
    const descriptor = buildVRSourceDescriptor({
      sourceType: "icuhub",
      connection,
      repository: state.repository,
      ref,
    });
    return {
      ...base,
      input_source: "icuhub",
      icuhub_connection_id: String(descriptor.icuhub_connection_id),
      ...(descriptor.icuhub_repository ? { icuhub_repository: String(descriptor.icuhub_repository) } : {}),
      vulnerable_ref: patched ? null : ref || null,
      patched_ref: patched ? ref || null : null,
      build_command: state.buildCommand.trim() || null,
      build_artifact: state.buildArtifact.trim() || null,
    };
  }
  if (state.mode === "source_archive") {
    return {
      ...base,
      input_source: "source_archive",
      archive: state.archive,
      build_command: state.buildCommand.trim() || null,
      build_artifact: state.buildArtifact.trim() || null,
    };
  }
  return { ...base, input_source: "http_url", download_url: state.downloadUrl.trim() };
}

const choiceButton = (active: boolean): string =>
  `min-height:44px;padding:10px 12px;text-align:left;font-family:var(--font-sans,system-ui,sans-serif);font-size:14px;color:var(--text-primary);background:${active ? "color-mix(in srgb,var(--accent) 10%,transparent)" : "var(--surface-card)"};border:1px solid ${active ? "var(--accent)" : "var(--border-soft)"};border-radius:4px;cursor:pointer;`;

function ingestFieldId(prefix: string, state: IngestState): string {
  if (state.mode === "binary") return `${prefix}-binary`;
  if (state.mode === "git_repo") return `${prefix}-repo`;
  if (state.mode === "icuhub") return `${prefix}-icuhub-connection`;
  if (state.mode === "source_archive") return `${prefix}-source-archive`;
  return `${prefix}-url`;
}

function ingestSourceLabel(state: IngestState, patched: boolean): string {
  const prefix = patched ? "Patched" : "Vulnerable";
  if (state.mode === "binary") return `${prefix} binary ID`;
  if (state.mode === "git_repo") return `${prefix} repository URL`;
  if (state.mode === "icuhub") return `${prefix} ICUHUB source`;
  if (state.mode === "source_archive") return `${prefix} source archive`;
  return `${prefix} download URL`;
}

function IngestBlock({
  state,
  set,
  patched = false,
  idPrefix,
  error,
  connections,
  connectionsLoading,
  connectionsError,
  onRetryConnections,
}: {
  state: IngestState;
  set: (patch: Partial<IngestState>) => void;
  patched?: boolean;
  idPrefix: string;
  error?: string;
  connections: IcuHubConnection[];
  connectionsLoading: boolean;
  connectionsError: boolean;
  onRetryConnections: () => void;
}): JSX.Element {
  const sourceFieldId = ingestFieldId(idPrefix, state);
  const connection = connections.find((item) => item.id === state.connectionId);
  const sourceBuild = state.mode === "git_repo" || state.mode === "icuhub" || state.mode === "source_archive";
  const ref = patched ? state.patchedRef : state.vulnerableRef;
  const repositoryError = state.mode === "icuhub" && connection
    ? validateIcuHubRepository(connection.kind, state.repository)
    : null;
  const refError = state.mode === "icuhub" ? validateIcuHubRef(ref) : null;
  const sourceError = error ? <FieldError fieldId={sourceFieldId} message={error} /> : null;
  return (
    <div style={css("display:flex;flex-direction:column;gap:14px;")}>
      <div role="group" aria-label={patched ? "Patched target source" : "Vulnerable target source"} style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:8px;")}>
        {MODE_LABELS.map(([mode, label]) => (
          <button key={mode} type="button" aria-pressed={state.mode === mode} onClick={() => set({ mode })} style={css(choiceButton(state.mode === mode))}>{label}</button>
        ))}
      </div>
      {state.mode === "binary" ? (
        <div style={fieldCol}>
          <label htmlFor={sourceFieldId} style={labelStyle}>Binary ID</label>
          <input id={sourceFieldId} style={inputStyle} value={state.binaryId} placeholder="Already-ingested MCP binary ID" aria-invalid={Boolean(error)} aria-describedby={error ? `${sourceFieldId}-error` : undefined} onChange={(event) => set({ binaryId: event.target.value })} />
          {sourceError}
        </div>
      ) : null}
      {state.mode === "git_repo" ? (
        <div style={fieldCol}>
          <label htmlFor={sourceFieldId} style={labelStyle}>Repository URL</label>
          <input id={sourceFieldId} style={inputStyle} value={state.repoUrl} placeholder="https://github.com/org/proj" aria-invalid={Boolean(error)} aria-describedby={error ? `${sourceFieldId}-error` : undefined} onChange={(event) => set({ repoUrl: event.target.value })} />
          {sourceError}
        </div>
      ) : null}
      {state.mode === "icuhub" ? (
        <>
          <div style={fieldCol}>
            <label htmlFor={sourceFieldId} style={labelStyle}>{patched ? "Patched" : "Vulnerable"} grant-selected connection</label>
            <select
              id={sourceFieldId}
              aria-label={`${patched ? "patched" : "vulnerable"} ICUHUB connection`}
              style={selectStyle}
              value={state.connectionId}
              disabled={connectionsLoading || connectionsError}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? `${sourceFieldId}-error` : undefined}
              onChange={(event) => set({ connectionId: event.target.value, repository: "" })}
            >
              <option value="">{connectionsLoading ? "Loading connections…" : "Select a connection"}</option>
              {connections.map((item) => <option key={item.id} value={item.id}>{item.displayName}, {item.kind}</option>)}
            </select>
            {connectionsError ? <span role="alert" style={helpText}>Could not load source-control connections. <button type="button" onClick={onRetryConnections}>Retry connections</button></span> : null}
            {!connectionsLoading && !connectionsError && connections.length === 0 ? <span role="alert" style={helpText}>No active grant-selected source-control connections.</span> : null}
            {sourceError}
          </div>
          {connection && connection.kind !== "generic_git" ? (
            <div style={fieldCol}>
              <label htmlFor={`${idPrefix}-icuhub-repository`} style={labelStyle}>{repositorySemantics(connection.kind).label}</label>
              <input id={`${idPrefix}-icuhub-repository`} style={inputStyle} value={state.repository} placeholder={repositorySemantics(connection.kind).placeholder} aria-invalid={Boolean(repositoryError)} onChange={(event) => set({ repository: event.target.value })} />
              {repositoryError ? <span role="alert" style={helpText}>{repositoryError}</span> : null}
            </div>
          ) : null}
        </>
      ) : null}
      {state.mode === "source_archive" ? (
        <div style={fieldCol}>
          <label htmlFor={sourceFieldId} style={labelStyle}>Source archive</label>
          <input
            id={sourceFieldId}
            style={inputStyle}
            type="file"
            accept=".zip,.tar,.tar.gz,.tgz"
            aria-invalid={Boolean(error)}
            aria-describedby={error ? `${sourceFieldId}-error` : undefined}
            onChange={(event) => set({ archive: event.target.files?.[0] ?? null })}
          />
          {sourceError}
        </div>
      ) : null}
      {state.mode === "git_repo" || state.mode === "icuhub" ? (
        <div style={fieldCol}>
          <label htmlFor={`${idPrefix}-ref`} style={labelStyle}>{patched ? "Patched ref" : "Vulnerable ref"}</label>
          <input id={`${idPrefix}-ref`} style={inputStyle} value={ref} placeholder="Tag, branch, or commit" aria-invalid={Boolean(refError)} onChange={(event) => set(patched ? { patchedRef: event.target.value } : { vulnerableRef: event.target.value })} />
          {refError ? <span role="alert" style={helpText}>{refError}</span> : null}
        </div>
      ) : null}
      {sourceBuild ? (
        <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:12px;")}>
          <div style={fieldCol}>
            <label htmlFor={`${idPrefix}-build-command`} style={labelStyle}>Build command (optional)</label>
            <input id={`${idPrefix}-build-command`} style={inputStyle} value={state.buildCommand} onChange={(event) => set({ buildCommand: event.target.value })} />
          </div>
          <div style={fieldCol}>
            <label htmlFor={`${idPrefix}-build-artifact`} style={labelStyle}>Build artifact{state.mode === "git_repo" ? " (optional)" : " (required)"}</label>
            <input id={`${idPrefix}-build-artifact`} style={inputStyle} value={state.buildArtifact} placeholder="Relative path to the expected artifact" onChange={(event) => set({ buildArtifact: event.target.value })} />
          </div>
        </div>
      ) : null}
      {state.mode === "http_url" ? (
        <div style={fieldCol}>
          <label htmlFor={sourceFieldId} style={labelStyle}>Download URL</label>
          <input id={sourceFieldId} style={inputStyle} value={state.downloadUrl} placeholder="https://example.test/target" aria-invalid={Boolean(error)} aria-describedby={error ? `${sourceFieldId}-error` : undefined} onChange={(event) => set({ downloadUrl: event.target.value })} />
          {sourceError}
        </div>
      ) : null}
    </div>
  );
}

const STEPS: WizardStepDef[] = [
  { id: "project", title: "Name the project", purpose: "Choose the reproduction name and owning VR workspace." },
  { id: "cve", title: "Choose the CVE", purpose: "Select a registry CVE or enter its identifier manually." },
  { id: "targets", title: "Configure targets", purpose: "Bind the vulnerable target and, optionally, a patched build for differential validation." },
  { id: "execution", title: "Configure execution", purpose: "Choose the analysis workstation, optional PoC executor, and context notes." },
  { id: "review", title: "Review and start", purpose: "Check the complete project and target specifications before starting reproduction." },
];

export default function NdayProjectForm(props: WindowChromeProps & EntityBindingProps & Pick<PageOpenerProps, "onOpenPage">): JSX.Element {
  const { investigationId, onBack, onMinimize, isFullscreen, onToggleFullscreen, windowId, title: windowTitle, isFocused, onFocus, onOpenPage } = props;
  const prefillCve = (investigationId ?? "").trim();
  const workspaces = useWorkspaces("vr");
  const systems = useSystems(1, 200);
  const cves = useVrCves();
  const createProject = useCreateVrProject();

  const [step, setStep] = useState(0);
  const [name, setName] = useState(prefillCve);
  const [workspaceId, setWorkspaceId] = useState("");
  const [cveMode, setCveMode] = useState<"registry" | "manual">("registry");
  const [cveId, setCveId] = useState(prefillCve);
  const [targetClass, setTargetClass] = useState("native");
  const [sourceAvailable, setSourceAvailable] = useState(false);
  const [target, setTarget] = useState<IngestState>(emptyIngest);
  const [patchedEnabled, setPatchedEnabled] = useState(false);
  const [patched, setPatched] = useState<IngestState>(emptyIngest);
  const [analysisSystemId, setAnalysisSystemId] = useState("");
  const [pocSystemId, setPocSystemId] = useState("");
  const [notes, setNotes] = useState("");
  const [created, setCreated] = useState<CreatedVRProject | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sourceConnections = useIcuHubSourceConnections(
    target.mode === "icuhub" || (patchedEnabled && patched.mode === "icuhub"),
  );
  const sourceConnectionRows = sourceConnections.data ?? [];

  const systemRows = systems.data?.items ?? [];
  const workspaceRows = workspaces.data ?? [];
  const cveRows = cves.data ?? [];
  const busy = createProject.isPending;
  const noSystems = !systems.isLoading && !systems.isError && systemRows.length === 0;
  const noPocExecutor = pocSystemId === "";

  useEffect(() => {
    if (workspaceRows.length > 0 && workspaceId === "") setWorkspaceId(workspaceRows[0].id);
  }, [workspaceRows, workspaceId]);
  useEffect(() => {
    if (systemRows.length > 0 && analysisSystemId === "") setAnalysisSystemId(String(systemRows[0].id));
  }, [systemRows, analysisSystemId]);

  const cveOptions = useMemo(() => {
    const options = cveRows.map((row) => ({ value: row.cve_id, label: row.title ? `${row.cve_id}, ${row.title}` : row.cve_id }));
    if (prefillCve && !cveRows.some((row) => row.cve_id === prefillCve)) options.unshift({ value: prefillCve, label: prefillCve });
    return options;
  }, [cveRows, prefillCve]);

  const issues: WizardFieldIssue[] = [];
  if (step === 0) {
    if (name.trim() === "") issues.push({ label: "Project name", reason: "enter a reproduction name", fieldId: "nday-project-name" });
    if (workspaces.isError) issues.push({ label: "Workspace", reason: "could not load; retry the workspace request", fieldId: "nday-workspace" });
    else if (workspaceId.trim() === "") issues.push({ label: "Workspace", reason: workspaceRows.length === 0 && !workspaces.isLoading ? "create a VR workspace first" : "choose a workspace", fieldId: "nday-workspace" });
  } else if (step === 2) {
    if (!ingestReady(target, sourceConnectionRows)) {
      issues.push({ label: ingestSourceLabel(target, false), reason: "provide the vulnerable target source and its required build details", fieldId: ingestFieldId("vulnerable", target) });
    }
    if (patchedEnabled && !ingestReady(patched, sourceConnectionRows)) {
      issues.push({ label: ingestSourceLabel(patched, true), reason: "provide the patched target source and required build details, or turn off differential validation", fieldId: ingestFieldId("patched", patched) });
    }
  } else if (step === 3) {
    if (systems.isError) issues.push({ label: "Analysis workstation", reason: "could not load systems; retry the request", fieldId: "nday-analysis-system" });
    else if (analysisSystemId.trim() === "") issues.push({ label: "Analysis workstation", reason: noSystems ? "register a system first" : "choose an analysis workstation", fieldId: "nday-analysis-system" });
  }

  const canSubmit = step === 4 && !busy && !created && !noSystems && workspaceId.trim() !== "" && name.trim() !== "" && analysisSystemId.trim() !== "" && ingestReady(target, sourceConnectionRows) && (!patchedEnabled || ingestReady(patched, sourceConnectionRows));

  async function onSubmit(): Promise<void> {
    if (!canSubmit) return;
    setError(null);
    try {
      const result = await createProject.mutateAsync({
        name: name.trim(),
        workspace_id: workspaceId,
        cve_id: cveId.trim() || null,
        target: buildSpec(target, targetClass, sourceAvailable, false, sourceConnectionRows),
        patched_target: patchedEnabled ? buildSpec(patched, targetClass, sourceAvailable, true, sourceConnectionRows) : null,
        context_notes: notes.trim(),
        analysis_system_id: Number(analysisSystemId),
        poc_system_id: pocSystemId === "" ? null : Number(pocSystemId),
      });
      setCreated(result);
    } catch (requestError) {
      setError(`Could not start the N-day reproduction: ${apiErrMessage(requestError)}. Your project and target entries are preserved.`);
    }
  }

  const issueFor = (fieldId: string): string | undefined => issues.find((issue) => issue.fieldId === fieldId)?.reason;
  const systemSelect = (value: string, onChange: (value: string) => void, allowNone: boolean, id: string): ReactNode => (
    <select id={id} value={value} onChange={(event) => onChange(event.target.value)} aria-invalid={Boolean(issueFor(id))} aria-describedby={issueFor(id) ? `${id}-error` : undefined} style={selectStyle}>
      {allowNone ? <option value="">None, use the analysis workstation</option> : null}
      {systemRows.map((system) => <option key={system.id} value={String(system.id)}>{system.name}, {system.host}</option>)}
    </select>
  );

  const projectBody = (
    <div style={css("display:flex;flex-direction:column;gap:16px;")}>
      <div style={fieldCol}>
        <label htmlFor="nday-project-name" style={labelStyle}>Project name</label>
        <input id="nday-project-name" style={inputStyle} value={name} placeholder="Reproduction name" aria-invalid={Boolean(issueFor("nday-project-name"))} aria-describedby={issueFor("nday-project-name") ? "nday-project-name-error" : undefined} onChange={(event) => setName(event.target.value)} />
        <FieldError fieldId="nday-project-name" message={issueFor("nday-project-name")} />
      </div>
      <div style={fieldCol}>
        <label htmlFor="nday-workspace" style={labelStyle}>Workspace</label>
        <select id="nday-workspace" value={workspaceId} disabled={workspaces.isLoading || workspaces.isError || workspaceRows.length === 0} aria-invalid={Boolean(issueFor("nday-workspace"))} aria-describedby={issueFor("nday-workspace") ? "nday-workspace-error" : undefined} onChange={(event) => setWorkspaceId(event.target.value)} style={selectStyle}>
          {workspaceRows.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}{workspace.slug ? `, ${workspace.slug}` : ""}</option>)}
        </select>
        {workspaces.isLoading ? <span role="status" style={helpText}>Loading workspaces…</span> : null}
        {workspaces.isError ? <span role="alert" style={css("font-size:14px;color:var(--status-warn);")}>Could not load workspaces. <button type="button" onClick={() => void workspaces.refetch()} style={css("min-height:32px;border:0;background:transparent;color:inherit;font-size:14px;text-decoration:underline;cursor:pointer;")}>Retry workspaces</button></span> : null}
        {!workspaces.isLoading && !workspaces.isError && workspaceRows.length === 0 ? <span style={helpText}>No workspaces exist. Create one before starting a reproduction. {onOpenPage ? <button type="button" onClick={() => onOpenPage("vr", "workspaces", "vr · workspaces")} style={css("min-height:32px;border:0;background:transparent;color:inherit;font-size:14px;text-decoration:underline;cursor:pointer;")}>Create workspace</button> : null}</span> : null}
        <FieldError fieldId="nday-workspace" message={issueFor("nday-workspace")} />
      </div>
    </div>
  );

  const cveBody = (
    <div style={css("display:flex;flex-direction:column;gap:16px;")}>
      <div role="group" aria-label="CVE source" style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(160px,100%),1fr));gap:8px;")}>
        <button type="button" aria-pressed={cveMode === "registry"} onClick={() => setCveMode("registry")} style={css(choiceButton(cveMode === "registry"))}>From registry</button>
        <button type="button" aria-pressed={cveMode === "manual"} onClick={() => setCveMode("manual")} style={css(choiceButton(cveMode === "manual"))}>Manual entry</button>
      </div>
      {cveMode === "registry" ? (
        <div style={fieldCol}>
          <label htmlFor="nday-cve-registry" style={labelStyle}>Registry CVE (optional)</label>
          <select id="nday-cve-registry" value={cveId} onChange={(event) => setCveId(event.target.value)} style={selectStyle}>
            <option value="">No CVE selected</option>
            {cveOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
          {cves.isLoading ? <span role="status" style={helpText}>Loading CVEs…</span> : null}
          {cves.isError ? <span role="alert" style={css("font-size:14px;color:var(--status-warn);")}>Could not load the CVE registry. Manual entry remains available. <button type="button" onClick={() => void cves.refetch()} style={css("min-height:32px;border:0;background:transparent;color:inherit;font-size:14px;text-decoration:underline;cursor:pointer;")}>Retry CVEs</button></span> : null}
        </div>
      ) : (
        <div style={fieldCol}>
          <label htmlFor="nday-cve-manual" style={labelStyle}>CVE identifier (optional)</label>
          <input id="nday-cve-manual" style={inputStyle} value={cveId} placeholder="CVE-2026-1234" onChange={(event) => setCveId(event.target.value)} />
        </div>
      )}
    </div>
  );

  const targetBody = (
    <div style={css("display:flex;flex-direction:column;gap:20px;")}>
      <section aria-labelledby="nday-vulnerable-heading" style={css("display:flex;flex-direction:column;gap:12px;")}>
        <h4 id="nday-vulnerable-heading" style={css("margin:0;font-size:14px;")}>Vulnerable target</h4>
        <IngestBlock
          state={target}
          set={(patch) => setTarget((current) => ({ ...current, ...patch }))}
          idPrefix="vulnerable"
          error={issueFor(ingestFieldId("vulnerable", target))}
          connections={sourceConnectionRows}
          connectionsLoading={sourceConnections.isLoading}
          connectionsError={sourceConnections.isError}
          onRetryConnections={() => { void sourceConnections.refetch(); }}
        />
        <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr));gap:12px;align-items:end;")}>
          <div style={fieldCol}>
            <label htmlFor="nday-target-class" style={labelStyle}>Target class</label>
            <select id="nday-target-class" value={targetClass} onChange={(event) => setTargetClass(event.target.value)} style={selectStyle}>{TARGET_CLASSES.map((targetClassName) => <option key={targetClassName} value={targetClassName}>{targetClassName}</option>)}</select>
          </div>
          <label htmlFor="nday-source-available" style={css("display:flex;align-items:center;gap:10px;min-height:44px;font-size:14px;cursor:pointer;")}>
            <input id="nday-source-available" type="checkbox" checked={sourceAvailable} onChange={(event) => setSourceAvailable(event.target.checked)} style={css("width:24px;height:24px;accent-color:var(--accent);")} />Source available
          </label>
        </div>
      </section>
      <section aria-labelledby="nday-patched-heading" style={css("display:flex;flex-direction:column;gap:12px;")}>
        <h4 id="nday-patched-heading" style={css("margin:0;font-size:14px;")}>Patched target</h4>
        <label htmlFor="nday-patched-enabled" style={css("display:flex;align-items:center;gap:10px;min-height:44px;font-size:14px;cursor:pointer;")}>
          <input id="nday-patched-enabled" type="checkbox" checked={patchedEnabled} onChange={(event) => setPatchedEnabled(event.target.checked)} style={css("width:24px;height:24px;accent-color:var(--accent);")} />Bind a patched build for differential PoC validation
        </label>
        {patchedEnabled ? (
          <IngestBlock
            state={patched}
            set={(patch) => setPatched((current) => ({ ...current, ...patch }))}
            patched
            idPrefix="patched"
            error={issueFor(ingestFieldId("patched", patched))}
            connections={sourceConnectionRows}
            connectionsLoading={sourceConnections.isLoading}
            connectionsError={sourceConnections.isError}
            onRetryConnections={() => { void sourceConnections.refetch(); }}
          />
        ) : null}
      </section>
    </div>
  );

  const executionBody = (
    <div style={css("display:flex;flex-direction:column;gap:16px;")}>
      {systems.isLoading ? <p role="status" style={helpText}>Loading registered systems…</p> : null}
      {systems.isError ? <p role="alert" style={css("font-size:14px;color:var(--status-warn);")}>Could not load execution systems. <button type="button" onClick={() => void systems.refetch()} style={css("min-height:32px;border:0;background:transparent;color:inherit;font-size:14px;text-decoration:underline;cursor:pointer;")}>Retry systems</button></p> : null}
      {noSystems && !systems.isError ? <p style={css("font-size:14px;color:var(--status-warn);")}>No systems are registered. Add one from Platform → Systems first.</p> : null}
      <div style={fieldCol}>
        <label htmlFor="nday-analysis-system" style={labelStyle}>Analysis workstation (required)</label>
        {systemSelect(analysisSystemId, setAnalysisSystemId, false, "nday-analysis-system")}
        <FieldError fieldId="nday-analysis-system" message={issueFor("nday-analysis-system")} />
      </div>
      <div style={fieldCol}>
        <label htmlFor="nday-poc-system" style={labelStyle}>PoC executor host (optional)</label>
        {systemSelect(pocSystemId, setPocSystemId, true, "nday-poc-system")}
      </div>
      {noPocExecutor && !noSystems ? <p style={css("margin:0;font-size:14px;color:var(--status-warn);")}>No PoC executor is selected. PoC runs fall back to the analysis workstation.</p> : null}
      <div style={fieldCol}>
        <label htmlFor="nday-notes" style={labelStyle}>Context notes (optional)</label>
        <textarea id="nday-notes" style={css(`${inputStyleRaw}min-height:96px;resize:vertical;`)} value={notes} placeholder="Anything the agent should know about this target" onChange={(event) => setNotes(event.target.value)} />
      </div>
    </div>
  );

  const targetSpec = ingestReady(target, sourceConnectionRows)
    ? buildSpec(target, targetClass, sourceAvailable, false, sourceConnectionRows)
    : null;
  const patchedSpec = patchedEnabled && ingestReady(patched, sourceConnectionRows)
    ? buildSpec(patched, targetClass, sourceAvailable, true, sourceConnectionRows)
    : null;
  const reviewItems: WizardSummaryItem[] = [
    { label: "Project name", value: name },
    { label: "Workspace", value: workspaceRows.find((workspace) => workspace.id === workspaceId)?.name ?? workspaceId },
    { label: "CVE", value: cveId || "None" },
    { label: "Target class", value: targetClass },
    { label: "Source available", value: sourceAvailable ? "Yes" : "No" },
    { label: "Analysis workstation", value: systemRows.find((system) => String(system.id) === analysisSystemId)?.name ?? analysisSystemId },
    { label: "PoC executor", value: pocSystemId ? systemRows.find((system) => String(system.id) === pocSystemId)?.name ?? pocSystemId : "Analysis workstation" },
    { label: "Context notes", value: notes || "None" },
  ];
  const reviewBody = (
    <div style={css("display:flex;flex-direction:column;gap:16px;min-width:0;")}>
      <p style={helpText}>Starting creates the project and launches the VR investigation hub with these exact values. Use Back to change any field.</p>
      <WizardSummaryList title="N-day project review" items={reviewItems} />
      <section aria-labelledby="nday-target-spec-review">
        <h4 id="nday-target-spec-review" style={css("font-size:14px;")}>Vulnerable target specification</h4>
        <StructuredValue value={targetSpec} />
      </section>
      <section aria-labelledby="nday-patched-spec-review">
        <h4 id="nday-patched-spec-review" style={css("font-size:14px;")}>Patched target specification</h4>
        {patchedSpec ? <StructuredValue value={patchedSpec} /> : <span style={css("font-size:14px;color:var(--text-muted);")}>Not configured</span>}
      </section>
    </div>
  );

  const summary: WizardSummaryItem[] = [];
  if (step >= 1) summary.push({ label: "Project", value: name }, { label: "Workspace", value: workspaceRows.find((workspace) => workspace.id === workspaceId)?.name ?? workspaceId });
  if (step >= 2) summary.push({ label: "CVE", value: cveId || "None" });
  if (step >= 3) summary.push({ label: "Vulnerable source", value: MODE_LABELS.find(([mode]) => mode === target.mode)?.[1] ?? target.mode }, { label: "Patched build", value: patchedEnabled ? "Configured" : "None" });
  if (step >= 4) summary.push({ label: "Analysis workstation", value: systemRows.find((system) => String(system.id) === analysisSystemId)?.name ?? analysisSystemId }, { label: "PoC executor", value: pocSystemId || "Analysis workstation" });

  const statusStrip = (
    <>
      <span style={{ display: "flex", alignItems: "center", padding: "0 11px", background: "var(--accent)", color: "var(--text-on-accent)", fontWeight: 700, fontSize: "var(--text-label, 14px)" }}>VR, N-day project</span>
      <span style={{ display: "flex", alignItems: "center", padding: "0 11px", color: "var(--text-muted)", fontSize: "var(--text-label, 14px)" }}>{target.archive || patched.archive ? "POST /vr/projects/upload → VR_INVESTIGATE_HUB" : "POST /vr/projects → VR_INVESTIGATE_HUB"}</span>
      <span style={{ flex: 1 }} />
    </>
  );

  return (
    <ConsoleWindow id={windowId} kind="page" title={windowTitle} isFullscreen={isFullscreen} isFocused={isFocused} onFocus={onFocus} onClose={onBack} onMinimize={onMinimize} onToggleFullscreen={onToggleFullscreen} footerExtras={statusStrip}>
      {created ? (
        <main style={{ flex: 1, minHeight: 0, overflow: "auto", padding: 20 }}>
          <Panel title="N-day project created" status={<span style={css("font-size:14px;color:var(--status-ok);")}>VR_INVESTIGATE_HUB started</span>}>
            <WizardSummaryList title="Created project" items={[{ label: "ID", value: created.id }, { label: "Name", value: created.name }, { label: "Status", value: created.status }, { label: "CVE", value: created.cve_id ?? "None" }]} />
            {noPocExecutor ? <p style={css("font-size:14px;color:var(--status-warn);")}>No PoC executor host was bound. PoC runs fall back to the analysis workstation.</p> : null}
            {onOpenPage ? <button type="button" onClick={() => onOpenPage("vr", "projects", created.name, created.id)} style={css("min-height:44px;margin-top:16px;padding:8px 16px;border:1px solid var(--accent);background:var(--accent);color:var(--text-on-accent);font-size:14px;cursor:pointer;")}>Open project</button> : null}
            <button type="button" onClick={onBack} style={css("min-height:44px;margin-top:16px;margin-left:8px;padding:8px 16px;border:1px solid var(--border-soft);background:transparent;color:var(--text-primary);font-size:14px;cursor:pointer;")}>Close</button>
          </Panel>
        </main>
      ) : (
        <main style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
          <WizardShell
            heading="Reproduce a known CVE"
            steps={STEPS}
            current={step}
            issues={issues}
            summary={summary}
            onBack={() => { setError(null); setStep((current) => Math.max(0, current - 1)); }}
            onNext={() => { setError(null); setStep((current) => Math.min(4, current + 1)); }}
            onFinish={() => void onSubmit()}
            finishLabel="Start reproduction"
            busy={busy}
            error={error}
            onRetry={() => void onSubmit()}
            retryLabel="Retry start reproduction"
          >
            {[projectBody, cveBody, targetBody, executionBody, reviewBody][step]}
          </WizardShell>
        </main>
      )}
    </ConsoleWindow>
  );
}

/** CVE DataPage detail body with a direct reproduction action. */
export function CveReproduceDetail({ row, onReproduce }: { row: Record<string, unknown>; onReproduce: () => void }): JSX.Element {
  const cveId = String(row["cve_id"] ?? "CVE");
  const detail = {
    Title: row["title"],
    Source: row["source"],
    "CVSS score": row["cvss_score"],
    "Published at": row["published_at"],
    "CWE IDs": row["cwe_ids"],
    "Affected components": row["affected_components"],
  };
  return (
    <Panel
      title={cveId}
      eyebrow="CVE reproduction"
      actions={<button type="button" onClick={onReproduce} style={css("min-height:44px;padding:8px 14px;border:1px solid var(--accent);background:var(--accent);color:var(--text-on-accent);font-size:14px;cursor:pointer;")}>Start N-day project</button>}
    >
      <StructuredValue value={detail} />
      {row["description"] ? <p style={css("max-width:80ch;margin:16px 0 0;font-size:16px;line-height:1.5;color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;")}>{String(row["description"])}</p> : null}
    </Panel>
  );
}
