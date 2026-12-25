/**
 * NdayProjectForm -- the n-day CVE reproduction surface. Opens as a bespoke
 * registry page (`vr:new-project`) from the CVE registry ("reproduce" on a row
 * or "+ new") and drives POST /vr/projects, which submits a VR_INVESTIGATE_HUB
 * investigation (run_vr_investigate) seeded with the CVE.
 *
 * The operator binds a workspace, the vulnerable target (an already-ingested
 * binary, a git repo, or a download url), an optional patched build for
 * differential validation, a CVE (picked from the /vr/cves registry or
 * entered manually), the analysis workstation, and -- optionally -- a PoC
 * executor host. Without an executor host, PoC runs fall back to the analysis
 * workstation. Every field maps 1:1 to a declared field on VRProjectCreate;
 * there is no fabricated payload.
 */

import { Fragment, useEffect, useMemo, useState } from "react";
import type { JSX, ReactNode } from "react";

import type { ApiError } from "../../api/client";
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
import { ConsoleWindow } from "../window";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

/* -------------------------------------------------------------------------- *
 * Ingestion sub-form
 * -------------------------------------------------------------------------- */

type TargetMode = "binary" | "git_repo" | "icuhub" | "source_archive" | "http_url";

const MODE_LABELS: Array<[TargetMode, string]> = [
  ["binary", "existing binary"],
  ["git_repo", "Direct Git"],
  ["icuhub", "ICUHUB"],
  ["source_archive", "archive"],
  ["http_url", "download url"],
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

function QueryError({ resource, error, onRetry }: { resource: string; error: unknown; onRetry: () => void }): JSX.Element {
  return (
    <Alert variant="destructive">
      <AlertTitle>Could not load {resource}</AlertTitle>
      <AlertDescription className="break-words">{error instanceof Error ? error.message : "The request failed."}</AlertDescription>
      <Button type="button" variant="outline" size="sm" className="mt-2" onClick={onRetry}>Retry {resource}</Button>
    </Alert>
  );
}

function ingestReady(st: IngestState, connections: IcuHubConnection[]): boolean {
  if (st.mode === "binary") return st.binaryId.trim() !== "";
  if (st.mode === "git_repo") return st.repoUrl.trim() !== "";
  if (st.mode === "source_archive") return st.archive !== null && st.buildArtifact.trim() !== "";
  if (st.mode === "icuhub") {
    const connection = connections.find((item) => item.id === st.connectionId);
    if (!connection || st.buildArtifact.trim() === "") return false;
    const ref = st.patchedRef || st.vulnerableRef;
    return validateIcuHubRepository(connection.kind, st.repository) === null && validateIcuHubRef(ref) === null;
  }
  return st.downloadUrl.trim() !== "";
}

/** Materialize one IngestState into the TargetIngestionSpec the API expects.
 * `patched` routes the git ref field to `patched_ref` for the differential
 * build; the primary target carries `vulnerable_ref`. */
function buildSpec(
  st: IngestState,
  targetClass: string,
  sourceAvailable: boolean,
  patched: boolean,
  connections: IcuHubConnection[],
): TargetIngestionSpecPayload {
  const base = { target_class: targetClass, source_available: sourceAvailable };
  if (st.mode === "binary") {
    return { ...base, input_source: "upload", binary_id: st.binaryId.trim() };
  }
  if (st.mode === "git_repo") {
    return {
      ...base,
      input_source: "git_repo",
      repo_url: st.repoUrl.trim(),
      vulnerable_ref: st.vulnerableRef.trim() || null,
      patched_ref: patched ? st.patchedRef.trim() || null : null,
      build_command: st.buildCommand.trim() || null,
      build_artifact: st.buildArtifact.trim() || null,
    };
  }
  if (st.mode === "icuhub") {
    const connection = connections.find((item) => item.id === st.connectionId);
    const ref = patched ? st.patchedRef : st.vulnerableRef;
    const descriptor = buildVRSourceDescriptor({
      sourceType: "icuhub",
      connection,
      repository: st.repository,
      ref,
    });
    return {
      ...base,
      input_source: "icuhub",
      icuhub_connection_id: String(descriptor.icuhub_connection_id),
      ...(descriptor.icuhub_repository ? { icuhub_repository: String(descriptor.icuhub_repository) } : {}),
      vulnerable_ref: patched ? null : ref || null,
      patched_ref: patched ? ref || null : null,
      build_command: st.buildCommand.trim() || null,
      build_artifact: st.buildArtifact.trim() || null,
    };
  }
  if (st.mode === "source_archive") {
    return {
      ...base,
      input_source: "source_archive",
      archive: st.archive,
      build_command: st.buildCommand.trim() || null,
      build_artifact: st.buildArtifact.trim() || null,
    };
  }
  return { ...base, input_source: "http_url", download_url: st.downloadUrl.trim() };
}

/* -------------------------------------------------------------------------- *
 * Ingestion block (target + optional patched build)
 * -------------------------------------------------------------------------- */

function IngestBlock({
  st,
  set,
  patched,
  connections,
  connectionsLoading,
}: {
  st: IngestState;
  set: (patch: Partial<IngestState>) => void;
  patched?: boolean;
  connections: IcuHubConnection[];
  connectionsLoading: boolean;
}): JSX.Element {
  const prefix = patched ? "patched" : "vulnerable";
  const connection = connections.find((item) => item.id === st.connectionId);
  const sourceBuild = st.mode === "git_repo" || st.mode === "icuhub" || st.mode === "source_archive";
  const ref = patched ? st.patchedRef : st.vulnerableRef;
  const repositoryError = st.mode === "icuhub" && connection
    ? validateIcuHubRepository(connection.kind, st.repository)
    : null;
  const refError = st.mode === "icuhub" ? validateIcuHubRef(ref) : null;
  return (
    <FieldGroup>
      <div className="grid grid-cols-3 gap-1.5">
        {MODE_LABELS.map(([m, lbl]) => (
          <Button
            key={m}
            type="button"
            variant={st.mode === m ? "default" : "outline"}
            aria-pressed={st.mode === m}
            className="h-auto justify-start px-2 py-2 text-left font-mono text-[13px]"
            onClick={(): void => set({ mode: m })}
          >
            {lbl}
          </Button>
        ))}
      </div>
      {st.mode === "binary" ? (
        <Field>
          <FieldLabel htmlFor={`${prefix}-binary-id`}>binary id</FieldLabel>
          <Input id={`${prefix}-binary-id`} value={st.binaryId} placeholder="already-ingested mcp binary id" onChange={(event) => set({ binaryId: event.target.value })} />
        </Field>
      ) : null}
      {st.mode === "git_repo" ? (
        <Field>
          <FieldLabel htmlFor={`${prefix}-repo-url`}>repo url</FieldLabel>
          <Input id={`${prefix}-repo-url`} value={st.repoUrl} placeholder="https://github.com/org/proj" onChange={(event) => set({ repoUrl: event.target.value })} />
        </Field>
      ) : null}
      {st.mode === "icuhub" ? (
        <>
          <Field>
            <FieldLabel htmlFor={`${prefix}-icuhub-connection`}>grant-selected connection</FieldLabel>
            <Select
              items={connections.map((connection) => ({
                value: connection.id,
                label: `${connection.displayName} · ${connection.kind}`,
              }))}
              value={st.connectionId || null}
              onValueChange={(value) => set({ connectionId: value ?? "", repository: "" })}
            >
              <SelectTrigger id={`${prefix}-icuhub-connection`} aria-label={`${prefix} ICUHUB connection`}><SelectValue placeholder={connectionsLoading ? "loading connections…" : "select a connection"} /></SelectTrigger>
              <SelectContent>
                {connections.map((item) => <SelectItem key={item.id} value={item.id}>{item.displayName} · {item.kind}</SelectItem>)}
              </SelectContent>
            </Select>
            {!connectionsLoading && connections.length === 0 ? <span className="text-[13px] text-destructive">no active grant-selected source-control connections</span> : null}
          </Field>
          {connection && connection.kind !== "generic_git" ? (
            <Field>
              <FieldLabel htmlFor={`${prefix}-icuhub-repository`}>{repositorySemantics(connection.kind).label}</FieldLabel>
              <Input id={`${prefix}-icuhub-repository`} value={st.repository} placeholder={repositorySemantics(connection.kind).placeholder} onChange={(event) => set({ repository: event.target.value })} />
              {repositoryError ? <span className="text-[13px] text-destructive">{repositoryError}</span> : null}
            </Field>
          ) : null}
        </>
      ) : null}
      {st.mode === "source_archive" ? (
        <Field>
          <FieldLabel htmlFor={`${prefix}-source-archive`}>source archive</FieldLabel>
          <Input
            id={`${prefix}-source-archive`}
            type="file"
            accept=".zip,.tar,.tar.gz,.tgz"
            onChange={(event) => set({ archive: event.target.files?.[0] ?? null })}
          />
        </Field>
      ) : null}
      {st.mode === "git_repo" || st.mode === "icuhub" ? (
        <Field>
          <FieldLabel htmlFor={`${prefix}-git-ref`}>{patched ? "patched ref" : "vulnerable ref"}</FieldLabel>
          <Input
            id={`${prefix}-git-ref`}
            value={ref}
            placeholder="tag / branch / commit"
            onChange={(event) => set(patched ? { patchedRef: event.target.value } : { vulnerableRef: event.target.value })}
          />
          {refError ? <span className="text-[13px] text-destructive">{refError}</span> : null}
        </Field>
      ) : null}
      {sourceBuild ? (
        <div className="grid grid-cols-2 gap-2">
          <Field>
            <FieldLabel htmlFor={`${prefix}-build-command`}>build command</FieldLabel>
            <Input id={`${prefix}-build-command`} value={st.buildCommand} placeholder="optional" onChange={(event) => set({ buildCommand: event.target.value })} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${prefix}-build-artifact`}>build artifact{st.mode !== "git_repo" ? " · required" : ""}</FieldLabel>
            <Input id={`${prefix}-build-artifact`} value={st.buildArtifact} placeholder="relative binary path" onChange={(event) => set({ buildArtifact: event.target.value })} />
          </Field>
        </div>
      ) : null}
      {st.mode === "http_url" ? (
        <Field>
          <FieldLabel htmlFor={`${prefix}-download-url`}>download url</FieldLabel>
          <Input id={`${prefix}-download-url`} value={st.downloadUrl} placeholder="https://.../target" onChange={(event) => set({ downloadUrl: event.target.value })} />
        </Field>
      ) : null}
    </FieldGroup>
  );
}

/* -------------------------------------------------------------------------- *
 * Component
 * -------------------------------------------------------------------------- */

export default function NdayProjectForm(props: WindowChromeProps & EntityBindingProps & Pick<PageOpenerProps, "onOpenPage">): JSX.Element {
  const {
    investigationId,
    onBack,
    onMinimize,
    isFullscreen,
    onToggleFullscreen,
    windowId,
    title: windowTitle,
    isFocused,
    onFocus,
    onOpenPage,
  } = props;

  const prefillCve = (investigationId ?? "").trim();

  const workspaces = useWorkspaces("vr");
  const systems = useSystems(1, 200);
  const cves = useVrCves();
  const createProject = useCreateVrProject();

  const [name, setName] = useState<string>(prefillCve);
  const [workspaceId, setWorkspaceId] = useState<string>("");
  const [cveMode, setCveMode] = useState<"registry" | "manual">("registry");
  const [cveId, setCveId] = useState<string>(prefillCve);
  const [targetClass, setTargetClass] = useState<string>("native");
  const [sourceAvailable, setSourceAvailable] = useState<boolean>(false);
  const [target, setTarget] = useState<IngestState>(emptyIngest);
  const [patchedEnabled, setPatchedEnabled] = useState<boolean>(false);
  const [patched, setPatched] = useState<IngestState>(emptyIngest);
  const [analysisSystemId, setAnalysisSystemId] = useState<string>("");
  const [pocSystemId, setPocSystemId] = useState<string>("");
  const [notes, setNotes] = useState<string>("");
  const [created, setCreated] = useState<CreatedVRProject | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sourceConnections = useIcuHubSourceConnections(
    target.mode === "icuhub" || (patchedEnabled && patched.mode === "icuhub"),
  );
  const sourceConnectionRows = sourceConnections.data ?? [];

  const systemRows = systems.data?.items ?? [];
  const wsRows = workspaces.data ?? [];
  const cveRows = cves.data ?? [];
  const busy = createProject.isPending;
  const noSystems = !systems.isLoading && !systems.isError && systemRows.length === 0;
  const noPocExecutor = pocSystemId === "";

  // Idempotent defaults once the lists arrive.
  useEffect(() => {
    if (wsRows.length > 0 && workspaceId === "") setWorkspaceId(wsRows[0].id);
  }, [wsRows, workspaceId]);
  useEffect(() => {
    if (systemRows.length > 0 && analysisSystemId === "") {
      setAnalysisSystemId(String(systemRows[0].id));
    }
  }, [systemRows, analysisSystemId]);

  // Registry options include the prefilled CVE even before the list loads (or
  // when it isn't in the registry), so the prefill is always selectable.
  const cveOptions = useMemo(() => {
    const opts = cveRows.map((r) => ({
      value: r.cve_id,
      label: r.title ? `${r.cve_id} \u00b7 ${r.title}` : r.cve_id,
    }));
    if (prefillCve && !cveRows.some((r) => r.cve_id === prefillCve)) {
      opts.unshift({ value: prefillCve, label: prefillCve });
    }
    return opts;
  }, [cveRows, prefillCve]);

  const setTargetField = (patch: Partial<IngestState>): void => setTarget((s) => ({ ...s, ...patch }));
  const setPatchedField = (patch: Partial<IngestState>): void => setPatched((s) => ({ ...s, ...patch }));

  const canSubmit =
    !busy &&
    !created &&
    !noSystems &&
    workspaceId.trim() !== "" &&
    name.trim() !== "" &&
    analysisSystemId.trim() !== "" &&
    ingestReady(target, sourceConnectionRows) &&
    (!patchedEnabled || ingestReady(patched, sourceConnectionRows));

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
    } catch (err) {
      const msg =
        err && typeof err === "object" && "message" in err
          ? String((err as ApiError).message || "").slice(0, 400)
          : "unknown error";
      setError(msg);
    }
  }

  /* ---- render blocks --------------------------------------------------- */

  const systemSelect = (
    value: string,
    onChange: (v: string) => void,
    allowNone: boolean,
  ): ReactNode => {
    if (systems.isLoading) {
      return <div className="flex items-center gap-2 text-[13px] text-muted-foreground" role="status"><Spinner aria-label="Loading systems" /><span>loading systems…</span></div>;
    }
    if (systems.isError) {
      return <QueryError resource="systems" error={systems.error} onRetry={() => void systems.refetch()} />;
    }
    if (noSystems) {
      return <Empty className="gap-0 border-0 p-3"><EmptyDescription>No systems registered. Add an analysis workstation from Platform · Systems first.</EmptyDescription></Empty>;
    }
    const key = allowNone ? "poc-system" : "analysis-system";
    return (
      <Select value={value || null} onValueChange={(selected) => onChange(selected ?? "")}>
        <SelectTrigger id={key} className="w-full" aria-label={allowNone ? "poc executor host" : "analysis workstation"}><SelectValue placeholder={allowNone ? "Use analysis workstation" : "Select a system"} /></SelectTrigger>
        <SelectContent>
          {allowNone || value === "" ? <SelectItem value={null}>{allowNone ? "Use analysis workstation" : "Select a system"}</SelectItem> : null}
          {systemRows.map((s) => <SelectItem key={s.id} value={String(s.id)}>{s.name} · {s.host}</SelectItem>)}
        </SelectContent>
      </Select>
    );
  };

  const statusStrip = (
    <>
      <span className="flex items-center bg-primary px-3 font-bold tracking-widest text-primary-foreground">
        vr · n-day project
      </span>
      <span className="flex items-center px-3 tracking-wide text-muted-foreground normal-case">
        {target.archive || patched.archive ? "POST /vr/projects/upload → VR_INVESTIGATE_HUB" : "POST /vr/projects → VR_INVESTIGATE_HUB"}
      </span>
      <span className="flex-1" />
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
      <main className="flex min-h-0 flex-1 p-3">
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground">
          <div className="flex h-9 shrink-0 items-center gap-2.5 border-b border-border bg-muted/50 px-3 font-mono text-xs uppercase tracking-widest text-muted-foreground">
            <span className="text-foreground">{created ? "created" : "reproduce a known cve"}</span>
            <span className="flex-1" />
            <span className="normal-case tracking-wide text-muted-foreground">n-day</span>
          </div>
          <div className="flex min-h-0 max-w-[760px] flex-1 flex-col gap-4 overflow-auto p-3.5">
            {created ? (
              <Alert>
                <AlertTitle>n-day project created · VR_INVESTIGATE_HUB started</AlertTitle>
                <AlertDescription>
                  <div className="grid grid-cols-[130px_1fr] gap-x-3 gap-y-1 text-[13px]">
                    <span className="text-muted-foreground">id</span><span className="break-all text-foreground">{created.id}</span>
                    <span className="text-muted-foreground">name</span><span className="text-foreground">{created.name}</span>
                    <span className="text-muted-foreground">status</span><span className="text-foreground">{created.status}</span>
                    {created.cve_id ? <><span className="text-muted-foreground">cve</span><span className="text-foreground">{created.cve_id}</span></> : null}
                  </div>
                  {noPocExecutor ? <div className="mt-2 break-words text-destructive">no poc executor host was bound: poc runs fall back to the analysis workstation.</div> : null}
                </AlertDescription>
              </Alert>
            ) : (
              <>
                {/* project */}
                <FieldGroup>
                  <span className="font-mono text-xs uppercase tracking-widest text-muted-foreground">project</span>
                  <Field>
                    <FieldLabel htmlFor="nday-project-name">name</FieldLabel>
                    <Input id="nday-project-name" value={name} placeholder="reproduction name" onChange={(event) => setName(event.target.value)} />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="nday-workspace">workspace</FieldLabel>
                    {workspaces.isLoading ? (
                      <div className="flex items-center gap-2 text-[13px] text-muted-foreground" role="status"><Spinner aria-label="Loading workspaces" /><span>loading workspaces…</span></div>
                    ) : workspaces.isError ? (
                      <QueryError resource="workspaces" error={workspaces.error} onRetry={() => void workspaces.refetch()} />
                    ) : wsRows.length === 0 ? (
                      <Empty className="gap-1 border-0 p-3">
                        <EmptyDescription>No workspaces available. Create a workspace before starting a reproduction.</EmptyDescription>
                        {onOpenPage ? <Button type="button" variant="outline" size="sm" onClick={() => onOpenPage("vr", "workspaces", "vr · workspaces")}>Create workspace</Button> : null}
                      </Empty>
                    ) : (
                      <Select value={workspaceId || null} onValueChange={(value) => setWorkspaceId(value ?? "")}>
                        <SelectTrigger id="nday-workspace" className="w-full" aria-label="workspace"><SelectValue placeholder="Select a workspace" /></SelectTrigger>
                        <SelectContent>
                          {workspaceId === "" ? <SelectItem value={null}>Select a workspace</SelectItem> : null}
                          {wsRows.map((w) => <SelectItem key={w.id} value={w.id}>{w.name}{w.slug ? ` · ${w.slug}` : ""}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    )}
                  </Field>
                </FieldGroup>

                {/* cve */}
                <FieldGroup>
                  <span className="font-mono text-xs uppercase tracking-widest text-muted-foreground">cve</span>
                  <div className="grid grid-cols-2 gap-1.5">
                    <Button type="button" variant={cveMode === "registry" ? "default" : "outline"} aria-pressed={cveMode === "registry"} onClick={() => setCveMode("registry")}>from registry</Button>
                    <Button type="button" variant={cveMode === "manual" ? "default" : "outline"} aria-pressed={cveMode === "manual"} onClick={() => setCveMode("manual")}>manual entry</Button>
                  </div>
                  {cveMode === "registry" ? (
                    cves.isLoading ? (
                      <div className="flex items-center gap-2 text-[13px] text-muted-foreground" role="status"><Spinner aria-label="Loading CVEs" /><span>loading cves…</span></div>
                    ) : cves.isError ? (
                      <QueryError resource="CVEs" error={cves.error} onRetry={() => void cves.refetch()} />
                    ) : cveOptions.length === 0 ? (
                      <Empty className="gap-0 border-0 p-3"><EmptyDescription>No CVEs are registered. Switch to manual entry or ingest a CVE from VR · CVEs.</EmptyDescription></Empty>
                    ) : (
                      <Select value={cveId || null} onValueChange={(value) => setCveId(value ?? "")}>
                        <SelectTrigger id="nday-cve" className="w-full" aria-label="CVE"><SelectValue placeholder="Select a CVE" /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value={null}>Select a CVE</SelectItem>
                          {cveOptions.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    )
                  ) : (
                    <Input id="nday-cve" aria-label="CVE" value={cveId} placeholder="CVE-2026-1234" onChange={(event) => setCveId(event.target.value)} />
                  )}
                </FieldGroup>

                {/* target ingestion */}
                <FieldGroup>
                  <span className="font-mono text-xs uppercase tracking-widest text-muted-foreground">vulnerable target</span>
                  <IngestBlock st={target} set={setTargetField} connections={sourceConnectionRows} connectionsLoading={sourceConnections.isLoading} />
                  <div className="grid grid-cols-[1fr_auto] items-end gap-2.5">
                    <Field>
                      <FieldLabel htmlFor="nday-target-class">target class</FieldLabel>
                      <Select value={targetClass} onValueChange={(value) => { if (value !== null) setTargetClass(value); }}>
                        <SelectTrigger id="nday-target-class" className="w-full" aria-label="target class"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {TARGET_CLASSES.map((tc) => <SelectItem key={tc} value={tc}>{tc}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </Field>
                    <div className="flex items-center gap-2 pb-2">
                      <Checkbox id="nday-source-available" checked={sourceAvailable} onCheckedChange={setSourceAvailable} />
                      <Label htmlFor="nday-source-available" className="text-[13px]">source available</Label>
                    </div>
                  </div>
                </FieldGroup>

                {/* patched */}
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-center gap-2">
                    <Checkbox id="nday-patched-enabled" checked={patchedEnabled} onCheckedChange={setPatchedEnabled} />
                    <Label htmlFor="nday-patched-enabled" className="text-xs uppercase tracking-widest">bind patched build (differential poc)</Label>
                  </div>
                  {patchedEnabled ? <IngestBlock st={patched} set={setPatchedField} patched connections={sourceConnectionRows} connectionsLoading={sourceConnections.isLoading} /> : null}
                </div>

                {/* execution hosts */}
                <FieldGroup>
                  <span className="font-mono text-xs uppercase tracking-widest text-muted-foreground">execution hosts</span>
                  <Field>
                    <FieldLabel htmlFor="analysis-system">analysis workstation (required)</FieldLabel>
                    {systemSelect(analysisSystemId, setAnalysisSystemId, false)}
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="poc-system">poc executor host (optional)</FieldLabel>
                    {systemSelect(pocSystemId, setPocSystemId, true)}
                  </Field>
                  {noPocExecutor && !noSystems ? (
                    <Alert><AlertDescription>no poc executor host selected: poc runs fall back to the analysis workstation.</AlertDescription></Alert>
                  ) : null}
                </FieldGroup>

                {/* notes */}
                <Field>
                  <FieldLabel htmlFor="nday-context-notes">context notes (optional)</FieldLabel>
                  <Textarea
                    id="nday-context-notes"
                    className="min-h-16 resize-y"
                    value={notes}
                    placeholder="anything the agent should know about this target"
                    onChange={(event) => setNotes(event.target.value)}
                  />
                </Field>
              </>
            )}

            {error ? (
              <Alert variant="destructive"><AlertTitle>Could not create project</AlertTitle><AlertDescription className="whitespace-pre-wrap break-words">{error}</AlertDescription></Alert>
            ) : null}

            <div className="flex items-center gap-2 border-t border-border pt-2.5">
              <Button type="button" variant="outline" onClick={onBack}>
                {created ? "close" : "cancel"}
              </Button>
              {created && onOpenPage ? (
                <Button type="button" onClick={() => onOpenPage("vr", "projects", created.name, created.id)}>
                  open project
                </Button>
              ) : null}
              <span className="flex-1" />
              {busy ? <span className="flex items-center gap-2 text-[13px] text-primary" role="status"><Spinner aria-label="Submitting project" /><span>submitting…</span></span> : null}
              {!created ? (
                <Button type="button" onClick={(): void => void onSubmit()} disabled={!canSubmit}>
                  start reproduction ▸
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      </main>
    </ConsoleWindow>
  );
}

/* -------------------------------------------------------------------------- *
 * CVE detail body (the "reproduce" affordance in the /vr/cves detail panel)
 * -------------------------------------------------------------------------- */

/** Rendered as the DataPage detail body for a selected CVE row: the row's key
 * fields plus a prominent "reproduce" control that opens NdayProjectForm
 * prefilled with this CVE. */
export function CveReproduceDetail({
  row,
  onReproduce,
}: {
  row: Record<string, unknown>;
  onReproduce: () => void;
}): JSX.Element {
  const val = (k: string): string => {
    const v = row[k];
    return v === null || v === undefined ? "" : String(v);
  };
  const list = (k: string): string => {
    const v = row[k];
    return Array.isArray(v) ? v.map(String).join(", ") : "";
  };
  const fields: Array<[string, string]> = [
    ["cve", val("cve_id")],
    ["source", val("source")],
    ["cvss", val("cvss_score")],
    ["published", val("published_at")],
    ["cwe", list("cwe_ids")],
    ["components", list("affected_components")],
    ["title", val("title")],
  ];
  return (
    <div className="flex flex-col gap-3">
      <Button type="button" className="self-start" onClick={onReproduce}>
        reproduce ▸ start n-day project
      </Button>
      <div className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1 text-[13px]">
        {fields
          .filter(([, v]) => v !== "")
          .map(([k, v]) => (
            <Fragment key={k}>
              <span className="text-muted-foreground">{k}</span>
              <span className="break-words text-foreground">{v}</span>
            </Fragment>
          ))}
      </div>
      {val("description") ? (
        <div className="flex flex-col gap-1">
          <span className="font-mono text-xs uppercase tracking-widest text-muted-foreground">description</span>
          <p className="m-0 whitespace-pre-wrap break-words text-[13px] text-foreground">
            {val("description")}
          </p>
        </div>
      ) : null}
    </div>
  );
}
