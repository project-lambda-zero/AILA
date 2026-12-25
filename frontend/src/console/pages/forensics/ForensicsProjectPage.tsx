/**
 * Forensics project-detail window. Replaces the 15 flat forensics rail
 * sub-pages with one tabbed window scoped to a single project. Reuses the
 * WindowPanel chrome + status-bar patterns from XRayPage.tsx.
 *
 * Sub-routing: encoded through ModulePageProps.section so window identity
 * (minimize / fullscreen / dock) survives every navigation.
 *   - null / "" / "overview"  → default tab
 *   - <tab-id>                → that tab (e.g. "evidence", "artifacts")
 *   - "inv:<invId>"           → investigation drill-down sub-view
 *
 * The project id arrives via ModulePageProps.investigationId (reused as the
 * generic selected-entity id; NO change to contract.ts). When null, render
 * a placeholder that tells the analyst to open a project from the list.
 */
import type { JSX, RefObject } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Play, Plus, ShieldCheck, X } from "lucide-react";

import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { apiFetch } from "../../../api/client";
import { parseOne, parseProjectSummary } from "../../../api/forensics";
import type { ProjectSummary } from "../../../api/forensics";
import { fetchWorkerResult } from "../../../api/workerJobs";
import type { EntityBindingProps, SectionRouteProps, WindowChromeProps } from "../../contract";

import {
  CtlBtn,
  DataTable,
  StatusBadge,
  renderValue,
} from "./panels";
import type { TableColumn } from "./panels";
import { InvestigateForm } from "./forms";
import { AnswersTab } from "./tabs/answers";
import { ArtifactsTab } from "./tabs/artifacts";
import { DirectivesTab } from "./tabs/directives";
import { EvidenceTab } from "./tabs/evidence";
import { FindingsTab } from "./tabs/findings";
import { InvestigationsTab } from "./tabs/investigations";
import { LeadsTab } from "./tabs/leads";
import { OccurrencesTab } from "./tabs/occurrences";
import { OverviewTab } from "./tabs/overview";
import { DownloadBtn, forensicsErrorMessage } from "./tabs/shared";
import { SolidEvidenceTab } from "./tabs/solidEvidence";
import { NetworkAnalysisTab, RegistryAnalysisTab } from "./tabs/structuredAnalysis";
import { SuppressionsTab } from "./tabs/suppressions";
import { TimelineTab } from "./tabs/timeline";
import { WriteupsTab } from "./tabs/writeups";
import { InvestigationSubView } from "./InvestigationSubView";
import { ConsoleWindow } from "../../window";

const TAB_DEFS: { id: string; label: string }[] = [
  { id: "overview", label: "overview" },
  { id: "evidence", label: "evidence" },
  { id: "artifacts", label: "artifacts" },
  { id: "leads", label: "leads" },
  { id: "investigations", label: "investigations" },
  { id: "answers", label: "answers" },
  { id: "writeups", label: "write-ups" },
  { id: "timeline", label: "timeline" },
  { id: "occurrences", label: "occurrences" },
  { id: "directives", label: "directives" },
  { id: "solid-evidence", label: "solid evidence" },
  { id: "findings", label: "findings" },
  { id: "suppressions", label: "suppressions" },
  { id: "network-analysis", label: "network" },
  { id: "registry-analysis", label: "registry" },
];

const TAB_IDS: Record<string, true> = Object.fromEntries(TAB_DEFS.map((t) => [t.id, true as const]));

interface ReadinessResult {
  ready: boolean;
  system_id: number;
  system_name: string;
  analyzer_os: string;
  tools: { tool_name: string; required: boolean; status: string; version: string | null; message: string | null; install_method: string | null }[];
  message: string;
  already_queued: boolean;
  existing_task_id: string | null;
}

interface TaskDispatch {
  task_id: string;
  status: string;
}

interface ProjectViewState {
  error: unknown;
  loading: boolean;
  retry: () => void;
}

export default function ForensicsProjectPage(props: WindowChromeProps & SectionRouteProps & EntityBindingProps): JSX.Element {
  const { investigationId: projectId, section, onBack, onMinimize, onNavigate, isFullscreen, onToggleFullscreen, windowId, title: windowTitle, isFocused, onFocus } = props;

  const { tab, invSubId } = useMemo(() => parseSection(section), [section]);

  const project = useQuery({
    queryKey: ["forensics", projectId ?? "", "project"],
    queryFn: async () => parseOne(await apiFetch<unknown>(`/forensics/projects/${projectId}`), parseProjectSummary),
    enabled: Boolean(projectId),
    retry: false,
  });

  const [investigateOpen, setInvestigateOpen] = useState(false);
  const [readinessOpen, setReadinessOpen] = useState(false);
  const [readinessResult, setReadinessResult] = useState<ReadinessResult | null>(null);
  const [fullAnalysisResult, setFullAnalysisResult] = useState<TaskDispatch | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "err" | "info"; msg: string } | null>(null);
  const readinessTriggerRef = useRef<HTMLButtonElement>(null);
  const tabListRef = useRef<HTMLDivElement>(null);
  const [tabScroll, setTabScroll] = useState({ overflow: false, left: false, right: false });

  const syncTabScroll = useCallback((): void => {
    const list = tabListRef.current;
    if (!list) return;
    const left = list.scrollLeft > 1;
    const right = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
    setTabScroll((current) => {
      const next = { overflow: list.scrollWidth > list.clientWidth + 1, left, right };
      return current.overflow === next.overflow && current.left === left && current.right === right ? current : next;
    });
  }, []);

  useEffect(() => {
    const list = tabListRef.current;
    if (!list) return;
    syncTabScroll();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(syncTabScroll);
    observer?.observe(list);
    window.addEventListener("resize", syncTabScroll);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", syncTabScroll);
    };
  }, [project.data, syncTabScroll]);

  useEffect(() => {
    const selected = tabListRef.current?.querySelector<HTMLElement>("[data-active]");
    if (typeof selected?.scrollIntoView === "function") selected.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [tab, invSubId]);

  const scrollProjectTabs = (direction: -1 | 1): void => {
    const list = tabListRef.current;
    if (!list) return;
    const left = direction * Math.max(160, list.clientWidth * 0.75);
    if (typeof list.scrollBy === "function") list.scrollBy({ left, behavior: "smooth" });
    else list.scrollLeft += left;
  };

  const readiness = useMutation({
    mutationFn: async () => {
      const task = await apiFetch<TaskDispatch>(`/forensics/projects/${projectId}/readiness-check`, { method: "POST" });
      return fetchWorkerResult<ReadinessResult>(task.task_id);
    },
    onSuccess: (res) => {
      setReadinessResult(res);
      setReadinessOpen(true);
      setNotice({ tone: "ok", msg: "readiness check completed successfully." });
    },
    onError: (e: unknown) => {
      setReadinessResult(null);
      setReadinessOpen(true);
      setNotice({ tone: "err", msg: `readiness-check failed: ${forensicsErrorMessage(e)}` });
    },
  });

  const fullAnalysis = useMutation({
    mutationFn: () =>
      apiFetch<TaskDispatch>(`/forensics/projects/${projectId}/full-analysis`, { method: "POST" }),
    onSuccess: (res) => {
      setFullAnalysisResult(res);
      setNotice({ tone: "ok", msg: `full-analysis queued: task ${res.task_id} (${res.status}).` });
    },
    onError: (e: unknown) => {
      setNotice({ tone: "err", msg: `full-analysis failed: ${forensicsErrorMessage(e)}` });
    },
  });

  const openInvestigation = (invId: string): void => onNavigate(`inv:${invId}`);
  const backToTabs = (): void => onNavigate(tab === "overview" || !tab ? "overview" : tab);
  const projectData: ProjectSummary | undefined = project.data;
  const loadedProject: ProjectSummary | null = projectData !== undefined && projectData.id === projectId ? projectData : null;
  const projectState = {
    error: project.isError ? project.error : null,
    loading: project.isLoading,
    retry: () => void project.refetch(),
  };

  // BODY selector ----------------------------------------------------
  let body: JSX.Element;
  if (!projectId) {
    body = (
      <Empty className="forensics-empty-note border-0">
        <EmptyHeader>
          <EmptyTitle>{"no project selected. open one from the forensics · projects list."}</EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  } else if (loadedProject === null) {
    body = <ProjectUnavailable state={projectState} />;
  } else if (invSubId) {
    body = (
      <InvestigationSubView
        projectId={projectId}
        investigationId={invSubId}
        onBackToTabs={backToTabs}
      />
    );
  } else {
    body = renderTab(tab, projectId, loadedProject, openInvestigation, projectState);
  }

  const activeTab = invSubId ? "investigations" : tab;
  const title = loadedProject?.name ?? (projectId ? `project ${projectId.slice(0, 8)}` : "no project selected");
  const kind = loadedProject?.project_kind ?? "";
  const isDiskEvidence = kind === "disk_evidence";
  const projectUnavailable = loadedProject === null;
  const busy = readiness.isPending || fullAnalysis.isPending;
  const readinessDisabledReason = projectUnavailable
    ? "Open a project before running a readiness check."
    : busy ? "Wait for the current project action to finish." : undefined;
  const fullAnalysisDisabledReason = projectUnavailable
    ? "Open a project before starting full analysis."
    : busy ? "Wait for the current project action to finish."
      : !isDiskEvidence ? "Full analysis is available only for Disk Evidence projects. Raw Directory projects use investigations." : undefined;

  const statusStrip = (
    <>
      <span className="forensics-status-kind">{"forensics \u00b7 project"}</span>
      <span className="forensics-status-location">
        {invSubId ? `investigation ${invSubId.slice(0, 12)}` : `tab \u00b7 ${activeTab}`}
      </span>
      <span className="forensics-panel-spacer" />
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
      <div className="forensics-project">
      {/* HEADER BAND ------------------------------------------------- */}
      <div className="forensics-project-header">
        {invSubId ? (
          <Button type="button" variant="ghost" size="sm" className="forensics-back-button" aria-label="‹ project" onClick={backToTabs}>
            <ChevronLeft aria-hidden="true" />
            project
          </Button>
        ) : null}
        <div className="forensics-project-identity">
          <span className="forensics-project-mark" aria-hidden="true" />
          <span className="forensics-project-title">{title}</span>
          {loadedProject ? <StatusBadge value={loadedProject.status} /> : null}
          {kind ? <Badge variant="outline" className="forensics-project-kind">{kind}</Badge> : null}
        </div>
        {loadedProject ? (
          <div className="forensics-project-counters">
            <Counter label="evidence" n={loadedProject.evidence_count} />
            <Counter label="artifacts" n={loadedProject.artifact_count} />
            <Counter label="leads" n={loadedProject.lead_count} />
            <Counter label="investigations" n={loadedProject.investigation_count} />
          </div>
        ) : null}
      </div>

      {/* PROJECT ACTION TOOLBAR ------------------------------------ */}
      <div className="forensics-project-toolbar">
        <CtlBtn
          label={<><ShieldCheck aria-hidden="true" />readiness check</>}
          buttonRef={readinessTriggerRef}
          tone={readinessDisabledReason ? "muted" : "accent"}
          title={readinessDisabledReason}
          onClick={() => readiness.mutate()}
          disabled={projectUnavailable || busy}
        />
        <CtlBtn
          label={<><Play aria-hidden="true" />{isDiskEvidence ? "full analysis" : "full analysis (disk_evidence only)"}</>}
          tone={fullAnalysisDisabledReason ? "muted" : "accent"}
          title={fullAnalysisDisabledReason}
          onClick={() => fullAnalysis.mutate()}
          disabled={projectUnavailable || busy || !isDiskEvidence}
        />
        <CtlBtn
          label={<><Plus aria-hidden="true" />new investigation</>}
          ariaLabel="+ new investigation"
          tone={projectUnavailable ? "muted" : "accent"}
          title={projectUnavailable ? "Open a project before creating an investigation." : undefined}
          onClick={() => setInvestigateOpen(true)}
          disabled={projectUnavailable}
        />
        <DownloadBtn
          path={`/forensics/projects/${projectId}/writeups.md`}
          filename={`writeups-${(projectId ?? "").slice(0, 8)}.md`}
          label="download writeups.md"
          disabled={projectUnavailable}
          disabledReason="Open a project before downloading its write-ups."
        />
        <DownloadBtn
          path={`/forensics/projects/${projectId}/directives.md`}
          filename={`directives-${(projectId ?? "").slice(0, 8)}.md`}
          label="download directives.md"
          disabled={projectUnavailable}
          disabledReason="Open a project before downloading its directives."
        />
        <span className="forensics-panel-spacer" />
        {!projectUnavailable && !isDiskEvidence ? (
          <span className="forensics-disabled-reason">Full analysis needs Disk Evidence; Raw Directory cases use investigations.</span>
        ) : null}
        {busy ? <span className="forensics-disabled-reason" role="status">Project action in progress; other actions are temporarily unavailable.</span> : null}
        {fullAnalysisResult ? (
          <span className="forensics-task-result">
            last full-analysis task: {fullAnalysisResult.task_id} ({fullAnalysisResult.status})
          </span>
        ) : null}
        {notice ? (
          <Alert
            variant={notice.tone === "err" ? "destructive" : "default"}
            className={`forensics-notice forensics-tone-${notice.tone} mt-1`}
            role={notice.tone === "err" ? "alert" : "status"}
            aria-live={notice.tone === "err" ? "assertive" : "polite"}
          >
            <AlertDescription className="forensics-notice-message">{notice.msg}</AlertDescription>
            <AlertAction>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Dismiss notification"
                onClick={() => setNotice(null)}
              >
                <X aria-hidden="true" />
              </Button>
            </AlertAction>
          </Alert>
        ) : null}
      </div>

      {/* HORIZONTAL TAB STRIP + BODY ------------------------------- */}
      <Tabs
        value={activeTab}
        onValueChange={(next) => onNavigate(String(next))}
        className="contents"
      >
        <div
          className="forensics-project-tabs-shell"
          data-can-scroll-left={tabScroll.left}
          data-can-scroll-right={tabScroll.right}
        >
          {tabScroll.overflow ? (
            <CtlBtn
              label={<ChevronLeft aria-hidden="true" />}
              ariaLabel="Scroll project sections left"
              title={tabScroll.left ? "Show earlier project sections" : "Already at the first project section"}
              onClick={() => scrollProjectTabs(-1)}
              disabled={!tabScroll.left}
            />
          ) : null}
          <TabsList
            ref={tabListRef}
            variant="line"
            aria-label="Project sections"
            className="forensics-project-tabs h-auto min-h-10 w-full max-w-full justify-start"
            onScroll={syncTabScroll}
          >
            {TAB_DEFS.map((tabDef) => (
              <TabsTrigger
                key={tabDef.id}
                value={tabDef.id}
                className="forensics-project-tab min-h-8 flex-none"
                disabled={projectUnavailable}
                title={projectUnavailable ? "Project sections become available after the project loads." : undefined}
              >
                {tabDef.label}
              </TabsTrigger>
            ))}
          </TabsList>
          {tabScroll.overflow ? (
            <CtlBtn
              label={<ChevronRight aria-hidden="true" />}
              ariaLabel="Scroll project sections right"
              title={tabScroll.right ? "Show later project sections" : "Already at the last project section"}
              onClick={() => scrollProjectTabs(1)}
              disabled={!tabScroll.right}
            />
          ) : null}
        </div>
        <TabsContent value={activeTab} className="contents">
          <main className="forensics-project-main">{body}</main>
        </TabsContent>
      </Tabs>

      {/* Investigation form modal (opened from toolbar) ------------ */}
      {investigateOpen && loadedProject ? (
        <InvestigateForm
          projectId={loadedProject.id}
          onClose={() => setInvestigateOpen(false)}
          onCreated={openInvestigation}
        />
      ) : null}

      {/* Readiness-check result modal ------------------------------ */}
      {readinessOpen && readinessResult ? (
        <ReadinessModal result={readinessResult} onClose={() => setReadinessOpen(false)} invokerRef={readinessTriggerRef} />
      ) : null}
      </div>
    </ConsoleWindow>
  );
}

function Counter({ label, n }: { label: string; n: number }): JSX.Element {
  return (
    <span className="forensics-counter">
      <span className="forensics-counter-label">{label}</span>
      <span className="forensics-counter-value">{n}</span>
    </span>
  );
}

function ProjectUnavailable({ state }: { state: ProjectViewState }): JSX.Element {
  if (state.loading) {
    return (
      <div className="forensics-empty-note gap-2" role="status">
        <Spinner aria-hidden="true" />
        <span>{"loading project…"}</span>
      </div>
    );
  }
  const detail = state.error === null
    ? "project identity could not be verified."
    : forensicsErrorMessage(state.error);
  return (
    <Alert variant="destructive" className="forensics-empty-note forensics-query-error tone-err">
      <AlertDescription className="forensics-query-error-message">could not load project: {detail}</AlertDescription>
      <AlertAction className="static">
        <CtlBtn label="Retry" ariaLabel="Retry project" tone="accent" onClick={state.retry} />
      </AlertAction>
    </Alert>
  );
}

function parseSection(section: string | null | undefined): { tab: string; invSubId: string | null } {
  if (!section) return { tab: "overview", invSubId: null };
  if (section.startsWith("inv:")) return { tab: "investigations", invSubId: section.slice(4) };
  if (TAB_IDS[section]) return { tab: section, invSubId: null };
  return { tab: "overview", invSubId: null };
}

function renderTab(
  tab: string,
  projectId: string,
  project: ProjectSummary | null,
  onOpenInvestigation: (id: string) => void,
  projectState: ProjectViewState,
): JSX.Element {
  const p = { projectId, onOpenInvestigation };
  switch (tab) {
    case "overview":
      return (
        <OverviewTab
          projectId={projectId}
          project={project}
          projectError={projectState.error}
          projectLoading={projectState.loading}
          onRetryProject={projectState.retry}
          onOpenInvestigation={onOpenInvestigation}
        />
      );
    case "evidence":
      return <EvidenceTab {...p} project={project} />;
    case "artifacts":
      return <ArtifactsTab {...p} />;
    case "leads":
      return <LeadsTab {...p} />;
    case "investigations":
      return <InvestigationsTab {...p} />;
    case "answers":
      return <AnswersTab {...p} />;
    case "writeups":
      return <WriteupsTab {...p} />;
    case "timeline":
      return <TimelineTab {...p} />;
    case "occurrences":
      return <OccurrencesTab {...p} />;
    case "directives":
      return <DirectivesTab {...p} />;
    case "solid-evidence":
      return <SolidEvidenceTab {...p} />;
    case "findings":
      return <FindingsTab {...p} project={project} />;
    case "suppressions":
      return <SuppressionsTab {...p} />;
    case "network-analysis":
      return <NetworkAnalysisTab {...p} />;
    case "registry-analysis":
      return <RegistryAnalysisTab {...p} />;
    default:
      return (
        <OverviewTab
          projectId={projectId}
          project={project}
          projectError={projectState.error}
          projectLoading={projectState.loading}
          onRetryProject={projectState.retry}
          onOpenInvestigation={onOpenInvestigation}
        />
      );
  }
}

/* --- Readiness-check result modal --------------------------------- */

function ReadinessModal({
  result,
  onClose,
  invokerRef,
}: {
  result: ReadinessResult;
  onClose: () => void;
  invokerRef: RefObject<HTMLElement | null>;
}): JSX.Element {
  const closeRef = useRef<HTMLButtonElement>(null);
  const details: [string, string][] = [
    ["ready", result.ready ? "yes" : "no"],
    ["system", `${result.system_name} (#${result.system_id})`],
    ["os", result.analyzer_os],
    ["message", result.message || "Not recorded"],
    ["already queued", result.already_queued ? `yes (task ${result.existing_task_id ?? "Not recorded"})` : "no"],
  ];

  return (
    <Dialog
      open
      modal
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        aria-modal="true"
        initialFocus={closeRef}
        finalFocus={invokerRef}
        showCloseButton={false}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-3xl"
      >
        <DialogHeader className="border-b border-border pb-3 pr-8">
          <DialogTitle className="flex items-center gap-2">
            <span
              className={`inline-block size-2 rounded-sm ${result.ready ? "bg-[var(--status-ok)]" : "bg-[var(--status-warn)]"}`}
              aria-hidden="true"
            />
            machine readiness
          </DialogTitle>
          <DialogClose
            ref={closeRef}
            render={<Button variant="ghost" size="icon" />}
            className="forensics-dialog-close absolute top-2 right-2"
            aria-label="close readiness results"
          >
            <X aria-hidden="true" />
          </DialogClose>
        </DialogHeader>
        <dl className="forensics-readiness-details">
          {details.map(([label, value]) => (
            <div key={label} className="forensics-readiness-detail">
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <div className="forensics-readiness-tools px-0 pb-0">
          <div className="forensics-readiness-tools-caption">tool checks ({result.tools.length})</div>
          <ToolsTable tools={result.tools} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

type ReadinessTool = ReadinessResult["tools"][number];

const TOOL_COLUMNS: TableColumn<ReadinessTool>[] = [
  { field: "tool_name", label: "Tool" },
  { field: "required", label: "Required", render: (tool) => tool.required ? "yes" : "no" },
  { field: "status", label: "Status", render: (tool) => <StatusBadge value={tool.status} /> },
  { field: "version", label: "Version", render: (tool) => renderValue(tool.version) },
  { field: "install_method", label: "Install method", render: (tool) => renderValue(tool.install_method) },
  {
    field: "message",
    label: "Message",
    render: (tool) => <span className="forensics-readiness-message">{renderValue(tool.message)}</span>,
  },
];

export function ToolsTable({ tools }: { tools: ReadinessResult["tools"] }): JSX.Element {
  return (
    <DataTable
      rows={tools}
      columns={TOOL_COLUMNS}
      idOf={(tool) => tool.tool_name}
      empty="no tool checks recorded."
      caption="Readiness tool checks"
      className="forensics-readiness-table"
      sortable={false}
    />
  );
}
