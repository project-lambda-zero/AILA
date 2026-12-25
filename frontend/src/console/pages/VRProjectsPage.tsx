/** VR N-day project browser: paginated list, target/finding drill-down, and
 * confirmed project deletion. The CVE reproduction wizard remains the create
 * surface and can open this page bound to the newly created project. */

import { useState } from "react";
import type { JSX, ReactNode } from "react";

import {
  useDeleteVrProject,
  useVrProject,
  useVrProjectFindings,
  useVrProjects,
  useVrProjectTarget,
} from "../../api/intake";
import type { VRProjectFinding, VRProjectSummary } from "../../api/intake";
import type { ModulePageProps } from "../contract";
import { ConsoleWindow } from "../window";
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
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { StatusBadge, WorkflowStateBadge } from "./badges";
import { DataPagination } from "./data/DataPagination";
import { RowTable } from "./data/RowTable";
import type { DataRow, PageColumn } from "./data/types";

const PAGE_SIZE = 20;
const FINDING_PAGE_SIZE = 20;
const COLUMNS: PageColumn[] = [
  { field: "name", label: "Project" },
  { field: "cve_id", label: "CVE" },
  { field: "status", label: "Status", kind: "status" },
  { field: "finding_count", label: "Findings", numeric: true },
  { field: "latest_disclosure_status", label: "Latest disclosure", kind: "status" },
  { field: "disclosure_submission_count", label: "Submissions", numeric: true },
  { field: "created_at", label: "Created", kind: "time" },
];
const NUMERIC_FIELDS = new Set(["finding_count", "disclosure_submission_count"]);
const EMPTY_SELECTION = new Set<string>();

function Loading({ label }: { label: string }): JSX.Element {
  return <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground" role="status"><Spinner aria-hidden="true" />{label}</div>;
}

function RequestError({ resource, error, onRetry }: { resource: string; error: unknown; onRetry: () => void }): JSX.Element {
  return (
    <Alert variant="destructive">
      <AlertTitle>Could not load {resource}</AlertTitle>
      <AlertDescription className="break-words">{error instanceof Error ? error.message : "The request failed."}</AlertDescription>
      <Button type="button" variant="outline" size="sm" className="mt-2" onClick={onRetry}>Retry {resource}</Button>
    </Alert>
  );
}

function DetailValue({ label, value }: { label: string; value: ReactNode }): JSX.Element {
  return <div className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 break-words text-sm">{value ?? "—"}</dd></div>;
}

function ProjectTarget({ label, targetId }: { label: string; targetId: string | null }): JSX.Element {
  const query = useVrProjectTarget(targetId);
  const target = query.data;
  return (
    <Card aria-label={`${label} target`}>
      <CardHeader><CardTitle className="text-sm">{label} target</CardTitle></CardHeader>
      <CardContent>
        {!targetId ? <p className="text-sm text-muted-foreground">Not configured</p> : null}
        {targetId && query.isLoading ? <Loading label={`Loading ${label.toLowerCase()} target…`} /> : null}
        {targetId && query.isError ? <RequestError resource={`${label.toLowerCase()} target`} error={query.error} onRetry={() => void query.refetch()} /> : null}
        {target ? (
          <dl className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-3">
            <DetailValue label="Name" value={target.display_name} />
            <DetailValue label="Kind" value={target.kind} />
            <DetailValue label="Status" value={<StatusBadge value={target.status ?? "unknown"} />} />
            <DetailValue label="Analysis" value={<StatusBadge value={target.analysis_state ?? "unknown"} />} />
            <DetailValue label="Target ID" value={<code className="break-all">{target.id}</code>} />
          </dl>
        ) : null}
      </CardContent>
    </Card>
  );
}

function FindingCard({ finding }: { finding: VRProjectFinding }): JSX.Element {
  const title = finding.crash_type || finding.vulnerable_function || "Finding";
  return (
    <li className="min-w-0 rounded-md border-l-2 border-primary bg-muted/40 p-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <strong className="text-sm text-foreground">{title}</strong>
        <WorkflowStateBadge value={finding.workflow_state} />
        <StatusBadge value={finding.disclosure_status} />
      </div>
      <p className="my-2 whitespace-pre-wrap break-words text-sm">{finding.root_cause || "No root cause recorded."}</p>
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-3">
        <DetailValue label="Vulnerable function" value={finding.vulnerable_function ? <code>{finding.vulnerable_function}</code> : "—"} />
        <DetailValue label="Finding ID" value={finding.id ? <code className="break-all">{finding.id}</code> : "—"} />
        <DetailValue label="CVSS" value={finding.cvss_score ?? "—"} />
        <DetailValue label="CWE" value={finding.cwe_id ?? "—"} />
        <DetailValue label="Evidence" value={`${finding.evidence_count} reference${finding.evidence_count === 1 ? "" : "s"}`} />
        <DetailValue label="Assigned CVE" value={finding.assigned_cve_id ?? "—"} />
      </dl>
    </li>
  );
}

function ProjectFindings({ projectId }: { projectId: string }): JSX.Element {
  const [offset, setOffset] = useState(0);
  const query = useVrProjectFindings(projectId, offset, FINDING_PAGE_SIZE);
  const findings = query.data?.data ?? [];
  const total = query.data?.meta.total ?? findings.length;
  const page = Math.floor(offset / FINDING_PAGE_SIZE) + 1;
  const pageCount = Math.max(1, Math.ceil(total / FINDING_PAGE_SIZE));

  return (
    <section aria-labelledby="vr-project-findings-heading" className="min-w-0">
      <div className="mb-2 flex items-baseline gap-2">
        <h3 id="vr-project-findings-heading" className="text-sm font-medium">Findings</h3>
        {query.data ? <span className="text-xs text-muted-foreground">{total} total</span> : null}
      </div>
      {query.isLoading && !query.data ? <Loading label="Loading findings…" /> : null}
      {query.isError && !query.data ? <RequestError resource="project findings" error={query.error} onRetry={() => void query.refetch()} /> : null}
      {query.isError && query.data ? <Alert variant="destructive"><AlertDescription>Refresh failed. Showing the last loaded findings.</AlertDescription></Alert> : null}
      {!query.isLoading && !query.isError && findings.length === 0 ? (
        <Empty><EmptyHeader><EmptyTitle>No findings yet</EmptyTitle><EmptyDescription>The investigation has not recorded a finding for this project.</EmptyDescription></EmptyHeader></Empty>
      ) : null}
      {findings.length > 0 ? <ul className="flex list-none flex-col gap-3 p-0">{findings.map((finding, index) => <FindingCard key={finding.id ?? `finding-${index}`} finding={finding} />)}</ul> : null}
      {total > FINDING_PAGE_SIZE ? <DataPagination label="Finding pages" page={page} pageCount={pageCount} pageSize={FINDING_PAGE_SIZE} total={total} setPage={(next) => setOffset((next - 1) * FINDING_PAGE_SIZE)} /> : null}
    </section>
  );
}

function ProjectDetail({ projectId, onClose, onDeleted }: { projectId: string; onClose: () => void; onDeleted: () => void }): JSX.Element {
  const query = useVrProject(projectId);
  const deleteProject = useDeleteVrProject();
  const [confirming, setConfirming] = useState(false);
  const project = query.data;

  async function confirmDelete(): Promise<void> {
    if (!project) return;
    try {
      await deleteProject.mutateAsync(project.id);
      setConfirming(false);
      onDeleted();
    } catch {
      // Keep the dialog open so the mutation error remains visible.
    }
  }

  return (
    <>
      <section aria-labelledby="vr-project-detail-heading" className="min-w-0 rounded-lg border border-border bg-card text-card-foreground">
        <header className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <div className="min-w-0 flex-1">
            <div className="text-xs text-muted-foreground">Project <code>{projectId}</code></div>
            <h2 id="vr-project-detail-heading" className="break-words text-lg font-medium">{project?.name ?? "N-day project"}</h2>
          </div>
          {project ? <StatusBadge value={project.status} /> : null}
          <Button type="button" variant="outline" size="sm" onClick={onClose}>Back to projects</Button>
          {project ? <Button type="button" variant="destructive" size="sm" onClick={() => setConfirming(true)}>Delete project</Button> : null}
        </header>
        <div className="flex flex-col gap-4 p-3">
          {query.isLoading ? <Loading label="Loading project…" /> : null}
          {query.isError ? <RequestError resource="project detail" error={query.error} onRetry={() => void query.refetch()} /> : null}
          {project ? (
            <>
              <dl className="grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-3">
                <DetailValue label="CVE" value={project.cve_id ?? "—"} />
                <DetailValue label="Findings" value={project.finding_count} />
                <DetailValue label="Latest disclosure" value={project.latest_disclosure_status ? <StatusBadge value={project.latest_disclosure_status} /> : "—"} />
                <DetailValue label="Disclosure submissions" value={project.disclosure_submission_count} />
                <DetailValue label="Workspace ID" value={project.workspace_id ? <code>{project.workspace_id}</code> : "—"} />
                <DetailValue label="Created" value={project.created_at ? new Date(project.created_at).toLocaleString() : "—"} />
                <DetailValue label="Analysis system" value={project.analysis_system_id ?? "—"} />
                <DetailValue label="PoC system" value={project.poc_system_id ?? "Analysis system"} />
              </dl>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))] gap-3">
                <ProjectTarget label="Vulnerable" targetId={project.target_id ?? null} />
                <ProjectTarget label="Patched" targetId={project.patched_target_id ?? null} />
              </div>
              <ProjectFindings projectId={project.id} />
            </>
          ) : null}
        </div>
      </section>
      <AlertDialog open={confirming} onOpenChange={(open) => { if (!deleteProject.isPending) setConfirming(open); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {project?.name ?? "project"}?</AlertDialogTitle>
            <AlertDialogDescription>This permanently deletes the project and all of its findings. Its vulnerable and patched targets remain in the workspace.</AlertDialogDescription>
          </AlertDialogHeader>
          {deleteProject.isError ? <Alert variant="destructive"><AlertTitle>Could not delete project</AlertTitle><AlertDescription>{deleteProject.error instanceof Error ? deleteProject.error.message : "The request failed."}</AlertDescription></Alert> : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteProject.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={deleteProject.isPending} onClick={() => void confirmDelete()}>{deleteProject.isPending ? "Deleting…" : "Delete project"}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export default function VRProjectsPage(props: ModulePageProps): JSX.Element {
  const {
    investigationId,
    onBack,
    onMinimize,
    isFullscreen,
    onToggleFullscreen,
    windowId,
    title,
    isFocused,
    onFocus,
    onOpenPage,
  } = props;
  const [selectedId, setSelectedId] = useState<string | null>(investigationId ?? null);
  const [offset, setOffset] = useState(0);
  const query = useVrProjects(offset, PAGE_SIZE);
  const projects = query.data?.data ?? [];
  const total = query.data?.meta.total ?? projects.length;
  const page = Math.floor(offset / PAGE_SIZE) + 1;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const selectedRow = projects.find((project) => project.id === selectedId) ?? null;

  function selectRow(row: DataRow | null): void {
    setSelectedId(row ? String(row.id) : null);
  }

  return (
    <ConsoleWindow
      id={windowId}
      kind="page"
      title={title}
      isFullscreen={isFullscreen}
      isFocused={isFocused}
      onFocus={onFocus}
      onClose={onBack}
      onMinimize={onMinimize}
      onToggleFullscreen={onToggleFullscreen}
    >
      <main className="min-h-0 flex-1 overflow-auto p-3">
        <div className="flex min-w-0 flex-col gap-4">
          <section aria-labelledby="vr-project-list-heading" className="min-w-0 rounded-lg border border-border bg-card text-card-foreground">
            <header className="flex flex-wrap items-center gap-2 border-b border-border p-3">
              <div className="flex-1">
                <div className="text-xs uppercase tracking-widest text-muted-foreground">Vulnerability research</div>
                <h2 id="vr-project-list-heading" className="text-lg font-medium">N-day projects</h2>
              </div>
              {onOpenPage ? <Button type="button" onClick={() => onOpenPage("vr", "new-project", "new n-day project")}>New N-day project</Button> : null}
            </header>
            <div className="p-3">
              {query.isLoading && !query.data ? <Loading label="Loading projects…" /> : null}
              {query.isError && !query.data ? <RequestError resource="projects" error={query.error} onRetry={() => void query.refetch()} /> : null}
              {query.isError && query.data ? <Alert variant="destructive"><AlertDescription>Refresh failed. Showing the last loaded projects.</AlertDescription></Alert> : null}
              {!query.isLoading && !query.isError && projects.length === 0 ? (
                <Empty><EmptyHeader><EmptyTitle>No N-day projects yet</EmptyTitle><EmptyDescription>Start a CVE reproduction to create the first project.</EmptyDescription></EmptyHeader></Empty>
              ) : null}
              {projects.length > 0 ? (
                <RowTable
                  rows={projects}
                  columns={COLUMNS}
                  numericFields={NUMERIC_FIELDS}
                  idField="id"
                  caption="N-day projects on the current result page"
                  sel={selectedRow}
                  setSel={selectRow}
                  selected={EMPTY_SELECTION}
                  toggleRow={(row) => selectRow(row)}
                  toggleAll={() => selectRow(null)}
                  bulkEnabled={false}
                  onRowActivate={(row) => selectRow(row)}
                />
              ) : null}
              {total > PAGE_SIZE ? <DataPagination label="Project pages" page={page} pageCount={pageCount} pageSize={PAGE_SIZE} total={total} setPage={(next) => { setOffset((next - 1) * PAGE_SIZE); setSelectedId(null); }} /> : null}
            </div>
          </section>
          {selectedId ? <ProjectDetail key={selectedId} projectId={selectedId} onClose={() => setSelectedId(null)} onDeleted={() => { setSelectedId(null); setOffset(0); }} /> : null}
        </div>
      </main>
    </ConsoleWindow>
  );
}
