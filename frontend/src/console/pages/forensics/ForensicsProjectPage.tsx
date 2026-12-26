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
import type { JSX } from "react";
import { useMemo, useState } from "react";

import { useMutation, useQuery } from "@tanstack/react-query";

import { apiFetch } from "../../../api/client";
import { parseOne, parseProjectSummary } from "../../../api/forensics";
import type { ProjectSummary } from "../../../api/forensics";
import type { EntityBindingProps, SectionRouteProps, WindowChromeProps } from "../../contract";
import { css } from "../../css";
import { Dialog } from "../../ui/Dialog";
import { QueryState } from "../../ui/QueryState";
import { Tabs } from "../../ui/Tabs";
import { StatusBadge } from "../badges";

import {
  CtlBtn,
  DataTable,
  KV,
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
import { DownloadBtn } from "./tabs/shared";
import { SolidEvidenceTab } from "./tabs/solidEvidence";
import { NetworkAnalysisTab, RegistryAnalysisTab } from "./tabs/structuredAnalysis";
import { SuppressionsTab } from "./tabs/suppressions";
import { TimelineTab } from "./tabs/timeline";
import { WriteupsTab } from "./tabs/writeups";
import { InvestigationSubView } from "./InvestigationSubView";
import { ConsoleWindow } from "../../window";

const TAB_DEFS: { id: string; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "evidence", label: "Evidence" },
  { id: "artifacts", label: "Artifacts" },
  { id: "leads", label: "Leads" },
  { id: "investigations", label: "Investigations" },
  { id: "answers", label: "Answers" },
  { id: "writeups", label: "Write-ups" },
  { id: "timeline", label: "Timeline" },
  { id: "occurrences", label: "Occurrences" },
  { id: "directives", label: "Directives" },
  { id: "solid-evidence", label: "Solid evidence" },
  { id: "findings", label: "Findings" },
  { id: "suppressions", label: "Suppressions" },
  { id: "network-analysis", label: "Network analysis" },
  { id: "registry-analysis", label: "Registry analysis" },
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

  const readiness = useMutation({
    mutationFn: () =>
      apiFetch<ReadinessResult>(`/forensics/projects/${projectId}/readiness-check`, { method: "POST" }),
    onSuccess: (res) => {
      setReadinessResult(res);
      setReadinessOpen(true);
      setNotice({ tone: "ok", msg: "readiness check completed successfully." });
    },
    onError: (e: unknown) => {
      setReadinessResult(null);
      setReadinessOpen(true);
      setNotice({ tone: "err", msg: `readiness-check failed: ${e instanceof Error ? e.message : "request failed"}` });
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
      setNotice({ tone: "err", msg: `full-analysis failed: ${e instanceof Error ? e.message : "request failed"}` });
    },
  });

  const openInvestigation = (invId: string): void => onNavigate(`inv:${invId}`);
  const backToTabs = (): void => onNavigate(tab === "overview" || !tab ? "overview" : tab);

  // BODY selector ----------------------------------------------------
  let body: JSX.Element;
  if (!projectId) {
    body = (
      <QueryState
        empty
        emptyTitle="No project selected"
        emptyText="Open a project from Forensics projects to inspect its evidence and investigations."
      />
    );
  } else if (invSubId) {
    body = (
      <InvestigationSubView
        projectId={projectId}
        investigationId={invSubId}
        onBackToTabs={backToTabs}
      />
    );
  } else {
    body = renderTab(tab, projectId, project.data ?? null, openInvestigation);
  }

  const activeTab = invSubId ? "investigations" : tab;
  const title = project.data?.name ?? (projectId ? `project ${projectId.slice(0, 8)}` : "no project selected");
  const kind = project.data?.project_kind ?? "";
  const isDiskEvidence = kind === "disk_evidence";
  const projectMissing = !projectId;
  const busy = readiness.isPending || fullAnalysis.isPending;

  const statusStrip = (
    <>
      <span
        style={{
          display: "flex",
          alignItems: "center",
          padding: "0 11px",
          background: "var(--status-ok)",
          color: "var(--text-on-accent)",
          fontWeight: 700,
          letterSpacing: "0.14em",
        }}
      >
        {"forensics project"}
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
        {invSubId ? `investigation ${invSubId.slice(0, 12)}` : `tab ${activeTab}`}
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
      {/* HEADER BAND ------------------------------------------------- */}
      <div
        style={css(
          "flex:0 0 auto;display:flex;flex-wrap:wrap;align-items:center;gap:12px;padding:12px 16px;background:var(--surface-chrome);border-bottom:1px solid var(--border);min-width:0;",
        )}
      >
        {invSubId ? <CtlBtn label="Back to project" onClick={backToTabs} /> : null}
        <div style={css("display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0;max-width:100%;")}>
          <span aria-hidden="true" style={css("width:9px;height:9px;background:var(--accent);border-radius:1px;box-shadow:0 0 8px var(--accent);flex:0 0 auto;")} />
          <span style={css("font-family:var(--font-sans,system-ui);font-size:var(--text-section,1rem);font-weight:600;line-height:1.4;color:var(--text-primary);white-space:normal;overflow-wrap:anywhere;min-width:0;")}>
            {title}
          </span>
          {project.data ? <StatusBadge value={project.data.status} /> : null}
          {kind ? (
            <span style={css("font-family:var(--font-sans,system-ui);font-size:var(--text-meta,0.75rem);line-height:1.4;color:var(--text-muted);padding:2px 6px;border:1px solid var(--border-soft);border-radius:var(--radius-md,3px);overflow-wrap:anywhere;")}>{kind}</span>
          ) : null}
        </div>
        <span style={css("flex:1;")} />
        {project.data ? (
          <div style={css("display:flex;flex-wrap:wrap;gap:8px 16px;font-family:var(--font-sans,system-ui);font-size:var(--text-body,0.875rem);line-height:1.4;color:var(--text-muted);")}>
            <Counter label="Evidence" n={project.data.evidence_count} />
            <Counter label="Artifacts" n={project.data.artifact_count} />
            <Counter label="Leads" n={project.data.lead_count} />
            <Counter label="Investigations" n={project.data.investigation_count} />
          </div>
        ) : null}
      </div>

      {/* PROJECT ACTION TOOLBAR ------------------------------------ */}
      <div
        style={css(
          "flex:0 0 auto;display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 16px;background:var(--surface-card);border-bottom:1px solid var(--border);",
        )}
      >
        <CtlBtn
          label="Run readiness check"
          tone="accent"
          onClick={() => readiness.mutate()}
          disabled={projectMissing || busy}
        />
        <CtlBtn
          label={isDiskEvidence ? "Run full analysis" : "Full analysis (disk evidence only)"}
          tone={isDiskEvidence ? "accent" : "muted"}
          onClick={() => fullAnalysis.mutate()}
          disabled={projectMissing || busy || !isDiskEvidence}
        />
        <CtlBtn
          label="New investigation"
          tone="accent"
          onClick={() => setInvestigateOpen(true)}
          disabled={projectMissing}
        />
        <DownloadBtn
          path={`/forensics/projects/${projectId}/writeups.md`}
          filename={`writeups-${(projectId ?? "").slice(0, 8)}.md`}
          label="Download write-ups"
          disabled={projectMissing}
        />
        <DownloadBtn
          path={`/forensics/projects/${projectId}/directives.md`}
          filename={`directives-${(projectId ?? "").slice(0, 8)}.md`}
          label="Download directives"
          disabled={projectMissing}
        />
        <span style={css("flex:1;")} />
        {fullAnalysisResult ? (
          <span style={css("font-size:var(--text-body,0.875rem);color:var(--text-faint);letter-spacing:0.05em;")}>
            last full-analysis task: {fullAnalysisResult.task_id} ({fullAnalysisResult.status})
          </span>
        ) : null}
        {notice ? (
          <div role={notice.tone === "err" ? "alert" : "status"} style={css(`width:100%;display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 12px;margin-top:4px;border-radius:var(--radius-md,3px);font-size:var(--text-body,0.875rem);line-height:1.5;background:color-mix(in srgb,${notice.tone === "ok" ? "var(--status-ok)" : notice.tone === "err" ? "var(--status-err)" : "var(--accent)"} 12%,transparent);border:1px solid ${notice.tone === "ok" ? "var(--status-ok)" : notice.tone === "err" ? "var(--status-err)" : "var(--accent)"};color:var(--text-primary);`)}>
            <span style={css("min-width:0;overflow-wrap:anywhere;")}>{notice.msg}</span>
            <span style={css("flex:1;")} />
            <button type="button" aria-label="Dismiss notification" onClick={() => setNotice(null)} style={css("background:transparent;border:0;color:inherit;cursor:pointer;min-width:32px;min-height:32px;display:inline-flex;align-items:center;justify-content:center;font-size:var(--text-body,0.875rem);")}>{"\u2715"}</button>
          </div>
        ) : null}
      </div>

      {/* Accessible, manually activated tab strip. Every route id is retained. */}
      {invSubId || projectMissing ? (
        <main style={{ flex: 1, minHeight: 0, minWidth: 0, display: "flex", flexDirection: "column", padding: 12, overflow: "auto" }}>{body}</main>
      ) : (
        <div className="forensics-tabs-frame">
          <Tabs
            idPrefix={`forensics-${projectId ?? "none"}`}
            items={TAB_DEFS}
            activeId={activeTab}
            onChange={onNavigate}
            ariaLabel="Forensics project sections"
            activation="manual"
          >
            <main style={{ flex: 1, minHeight: 0, minWidth: 0, display: "flex", flexDirection: "column", padding: 12, gap: 12 }}>{body}</main>
          </Tabs>
        </div>
      )}

      {/* Investigation form modal (opened from toolbar) ------------ */}
      {investigateOpen && projectId ? (
        <InvestigateForm
          projectId={projectId}
          onClose={() => setInvestigateOpen(false)}
          onCreated={openInvestigation}
        />
      ) : null}

      {/* Readiness-check result modal ------------------------------ */}
      {readinessOpen && readinessResult ? (
        <ReadinessModal result={readinessResult} onClose={() => setReadinessOpen(false)} />
      ) : null}
    </ConsoleWindow>
  );
}

function Counter({ label, n }: { label: string; n: number }): JSX.Element {
  return (
    <span style={css("display:inline-flex;gap:5px;")}>
      <span style={css("color:var(--text-muted);")}>{label}</span>
      <span style={css("color:var(--text-primary);font-weight:700;")}>{n}</span>
    </span>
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
): JSX.Element {
  const p = { projectId, onOpenInvestigation };
  switch (tab) {
    case "overview":
      return <OverviewTab projectId={projectId} project={project} onOpenInvestigation={onOpenInvestigation} />;
    case "evidence":
      return <EvidenceTab {...p} />;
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
      return <FindingsTab {...p} />;
    case "suppressions":
      return <SuppressionsTab {...p} />;
    case "network-analysis":
      return <NetworkAnalysisTab {...p} />;
    case "registry-analysis":
      return <RegistryAnalysisTab {...p} />;
    default:
      return <OverviewTab projectId={projectId} project={project} onOpenInvestigation={onOpenInvestigation} />;
  }
}

/* --- Readiness-check result modal --------------------------------- */

function ReadinessModal({ result, onClose }: { result: ReadinessResult; onClose: () => void }): JSX.Element {
  return (
    <Dialog title="Machine readiness" onClose={onClose} wide>
      <KV
        entries={[
          ["Ready", result.ready ? "Yes" : "No"],
          ["System", `${result.system_name} (#${result.system_id})`],
          ["Analyzer OS", result.analyzer_os],
          ["Message", result.message || "Unavailable"],
          ["Already queued", result.already_queued ? `Yes (task ${result.existing_task_id ?? "unknown"})` : "No"],
        ]}
      />
      <section aria-labelledby="readiness-tools-heading" style={css("margin-top:16px;min-width:0;")}>
        <h2 id="readiness-tools-heading" style={css("margin:0 0 8px;font-size:var(--text-body,0.875rem);color:var(--text-primary);")}>
          Tool checks ({result.tools.length})
        </h2>
        <ToolsTable tools={result.tools} />
      </section>
    </Dialog>
  );
}

type ReadinessTool = ReadinessResult["tools"][number];

const TOOL_COLUMNS: TableColumn<ReadinessTool>[] = [
  { field: "tool_name", label: "Tool" },
  { field: "required", label: "Required", render: (tool) => tool.required ? "Yes" : "No" },
  { field: "status", label: "Status", render: (tool) => <StatusBadge value={tool.status} /> },
  { field: "version", label: "Version" },
  { field: "install_method", label: "Install method" },
  { field: "message", label: "Message" },
];

function ToolsTable({ tools }: { tools: ReadinessResult["tools"] }): JSX.Element {
  if (tools.length === 0) return <QueryState empty emptyTitle="No tool checks recorded" />;
  return <DataTable rows={tools} columns={TOOL_COLUMNS} idOf={(tool) => tool.tool_name} />;
}
