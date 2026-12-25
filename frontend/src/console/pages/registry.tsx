import { lazy, Suspense } from "react";
import type { JSX } from "react";

import type { ModulePageProps } from "../contract";
import { GOD_TIER_ADMIN_ITEMS } from "../nav";
import { Spinner } from "@/components/ui/spinner";
import type { ConfiguredPageKey } from "./ConfiguredDataPage";
const ConfiguredDataPage = lazy(() => import("./ConfiguredDataPage"));

export type PageRender = (p: ModulePageProps) => JSX.Element;
export interface PageEntry {
  title: string;
  render: PageRender;
}

// Every bespoke page is code-split: the registry is the shell's only eager
// dependency on them, so opening a window downloads just that page's chunk.
// Detail bodies used inside DataPage render props are lazy too; the shared
// Suspense fallback below covers both the page and its drill-down bodies.
const DocsPage = lazy(() => import("./DocsPage"));
const NotFoundPage = lazy(() => import("./NotFoundPage"));
const XRayPage = lazy(() => import("./XRayPage"));
const MalwareXRayPage = lazy(() => import("./MalwareXRayPage"));
const MalwareHealthPanel = lazy(() => import("./MalwareHealthPanel"));
const PlatformHealthStatus = lazy(() => import("./PlatformHealthStatus"));
const UploadForm = lazy(() => import("./UploadForm"));
const NdayProjectForm = lazy(() => import("./NdayProjectForm"));
const CveReproduceDetail = lazy(() => import("./NdayProjectForm").then((m) => ({ default: m.CveReproduceDetail })));
const VrPatternsPage = lazy(() => import("./VrPatternsPage"));
const VRProjectsPage = lazy(() => import("./VRProjectsPage"));
const VRDisclosuresPage = lazy(() => import("./VRDisclosuresPage"));
const VRFuzzCampaignsPage = lazy(() => import("./VRFuzzCampaignsPage"));
const ForensicsProjectPage = lazy(() => import("./forensics/ForensicsProjectPage"));
const PentestPage = lazy(() => import("./pentest/PentestPage"));
const CampaignsPage = lazy(() => import("./pentest/campaigns/CampaignsPage"));
const PentestLiveSettingsPage = lazy(() => import("./pentest/PentestLiveSettingsPage"));
const VulnerabilityPage = lazy(() => import("./VulnerabilityPage"));
const AdminDashboardPage = lazy(() => import("./AdminDashboardPage"));
const OpsWarRoom = lazy(() => import("./OpsWarRoom"));
const OperationsPage = lazy(() => import("./OperationsPage"));
const SystemsRegistryPage = lazy(() => import("./SystemsRegistryPage"));
const CostReportingPage = lazy(() => import("./cost/CostReportingPage"));
const AdminFindingStatesPage = lazy(() => import("./AdminFindingStatesPage"));
const AdminPlatformCorpusPage = lazy(() => import("./AdminPlatformCorpusPage"));
const KnowledgePage = lazy(() => import("./KnowledgePage"));
const SandboxPage = lazy(() => import("./SandboxPage"));
const OnboardingWizard = lazy(() => import("../wizards/OnboardingWizard"));
const WidgetLayoutPage = lazy(() => import("./WidgetLayoutPage"));
const PersonaModelRoutingPage = lazy(() => import("./PersonaModelRoutingPage"));
const AutomationWizard = lazy(() => import("./AutomationWizard"));
const AutomationActionDetail = lazy(() => import("./automation/AutomationActionDetail").then((m) => ({ default: m.AutomationActionDetail })));
const AutomationScheduleDetail = lazy(() => import("./automation/AutomationScheduleDetail").then((m) => ({ default: m.AutomationScheduleDetail })));
const ScheduledReportWizard = lazy(() => import("./ScheduledReportWizard"));
const ScheduledReportDetail = lazy(() => import("./scheduledReport/ScheduledReportDetail").then((m) => ({ default: m.ScheduledReportDetail })));
const McpInstanceToolsDetail = lazy(() => import("./McpInstanceToolsDetail").then((m) => ({ default: m.McpInstanceToolsDetail })));
const WorkflowTransitionsDetail = lazy(() => import("./WorkflowTransitionsDetail").then((m) => ({ default: m.WorkflowTransitionsDetail })));
const TaskQueuePage = lazy(() => import("./admin/TaskQueuePage"));
const FindingWorkflowDetail = lazy(() => import("./FindingWorkflowDetail").then((m) => ({ default: m.FindingWorkflowDetail })));
const TeamCrossDetail = lazy(() => import("./TeamCrossDetail").then((m) => ({ default: m.TeamCrossDetail })));
const WorkspaceTargets = lazy(() => import("./WorkspaceTargets"));
const VRTargetDetail = lazy(() => import("./VRTargetDetail"));
const MalwareTargetDetail = lazy(() => import("./MalwareTargetDetail"));
const LifecyclePage = lazy(() => import("./admin/LifecyclePage"));
const EvalBenchmarksPage = lazy(() => import("./admin/EvalBenchmarksPage"));
const EvalSuitesPage = lazy(() => import("./admin/EvalSuitesPage"));
const PromptAliasesPage = lazy(() => import("./admin/PromptAliasesPage"));
const ReconcilePage = lazy(() => import("./admin/ReconcilePage"));
const AuditSealsPage = lazy(() => import("./admin/AuditSealsPage"));
const GlobalSearchPage = lazy(() => import("./admin/GlobalSearchPage"));
const CrossTeamHeatmapPage = lazy(() => import("./admin/CrossTeamHeatmapPage"));
const PatchAttemptsPage = lazy(() => import("./admin/PatchAttemptsPage"));
const RetrievalEvaluationPage = lazy(() => import("./admin/RetrievalEvaluationPage"));
const JournalReplayPage = lazy(() => import("./admin/JournalReplayPage"));
const GodTierAdminGate = lazy(() => import("./admin/kit").then((m) => ({ default: m.GodTierAdminGate })));
const GOD_TIER_PAGE_KEYS: ReadonlySet<string> = new Set(
  GOD_TIER_ADMIN_ITEMS.map((item) => `admin:${item.replaceAll(" ", "-")}`),
);

/** Shared lazy fallback: the console's standard centered loading note
 * (matches the DataPage empty/loading note style). */
function PageLoading(): JSX.Element {
  return (
    <div className="flex flex-1 items-center justify-center gap-2 p-5 text-center font-mono text-sm tracking-[0.04em] text-muted-foreground" aria-busy="true">
      <Spinner />
      <span>loading…</span>
    </div>
  );
}

// Bespoke pages: the rich per-investigation X-Rays (VR + malware), the guided
// target-upload wizards, the forensics project-detail window, and the designed
// Vulnerability sub-views. Everything else is a declarative DataPage.
const BESPOKE = {
  "platform:not-found": { title: "Page Not Found", render: (p) => <NotFoundPage {...p} /> },
  "platform:docs": { title: "docs", render: (p) => <DocsPage {...p} /> },
  xray: { title: "x-ray", render: (p) => <XRayPage {...p} /> },
  // Registry alias so `onOpenPage("vr", "xray", ...)` (row-activate from the
  // investigations/targets pages) resolves the same X-Ray renderer that the
  // left-rail bound-investigation open uses (bare "xray").
  "vr:xray": { title: "vr \u00b7 x-ray", render: (p) => <XRayPage {...p} /> },
  "malware:xray": { title: "malware \u00b7 x-ray", render: (p) => <MalwareXRayPage {...p} /> },
  "malware:health": { title: "malware \u00b7 health", render: (p) => <MalwareHealthPanel {...p} /> },
  "vr:new-target": { title: "vr \u00b7 upload target", render: (p) => <UploadForm module="vr" {...p} /> },
  // The n-day CVE reproduction surface: opened from the CVE registry ("+ new"
  // for a blank start, or a row's "reproduce" button prefilled with its cve).
  "vr:new-project": { title: "vr \u00b7 new n-day project", render: (p) => <NdayProjectForm {...p} /> },
  // CVE registry is the single CVE/reproduction surface: "+ new" opens a blank
  // reproduction, and a row's detail body carries a "reproduce" control that
  // opens the create flow prefilled with that cve_id.
  "vr:cves": {
    title: configuredPageTitle("vr:cves"),
    render: (p) => (
      <ConfiguredDataPage
        configKey="vr:cves"
        {...p}
        onNewClick={() => p.onOpenPage?.("vr", "new-project", "new n-day project")}
        detailBody={(row) => (
          <CveReproduceDetail
            row={row}
            onReproduce={() =>
              p.onOpenPage?.(
                "vr",
                "new-project",
                `reproduce ${String(row.cve_id ?? "")}`.trim(),
                String(row.cve_id ?? ""),
              )
            }
          />
        )}
      />
    ),
  },
  // Patterns get a bespoke wrapper: the declarative DataPage (list + detail +
  // edit + promote/archive review actions + kind/status/scope filters) plus a
  // "preview applicable" toolbar control that simulates the retrieval gate.
  "vr:patterns": { title: configuredPageTitle("vr:patterns"), render: (p) => <VrPatternsPage {...p} /> },
  "vr:projects": { title: "vr \u00b7 projects", render: (p) => <VRProjectsPage {...p} /> },
  "vr:disclosures": {
    title: configuredPageTitle("vr:disclosures"),
    render: (p) => <VRDisclosuresPage {...p} />,
  },
  "malware:new-target": { title: "malware \u00b7 upload target", render: (p) => <UploadForm module="malware" {...p} /> },
  "forensics:project": { title: "forensics \u00b7 project", render: (p) => <ForensicsProjectPage {...p} /> },
  "pentest:assessments": { title: "Agent Endpoint Tests", render: (p) => <PentestPage {...p} /> },
  "pentest:campaigns": { title: "pentest \u00b7 campaigns", render: (p) => <CampaignsPage {...p} /> },
  "pentest:live-settings": { title: "pentest \u00b7 live settings", render: (p) => <PentestLiveSettingsPage {...p} /> },
  "vulnerability:scan": { title: "vulnerability \u00b7 launch scan", render: (p) => <VulnerabilityPage {...p} section={p.section ?? "scan"} /> },
  "vulnerability:findings": { title: "vulnerability \u00b7 findings", render: (p) => <VulnerabilityPage {...p} section={p.section ?? "findings"} /> },
  "vulnerability:cves": { title: "vulnerability \u00b7 cve intelligence", render: (p) => <VulnerabilityPage {...p} section={p.section ?? "cves"} /> },
  "vulnerability:radar": { title: "vulnerability \u00b7 network radar", render: (p) => <VulnerabilityPage {...p} section={p.section ?? "radar"} /> },
  "vulnerability:topology": { title: "vulnerability \u00b7 network topology", render: (p) => <VulnerabilityPage {...p} section={p.section ?? "topology"} /> },
  "vulnerability:viz": { title: "vulnerability \u00b7 data visualization", render: (p) => <VulnerabilityPage {...p} section={p.section ?? "viz"} /> },
  "vulnerability:reports": { title: "vulnerability \u00b7 reports", render: (p) => <VulnerabilityPage {...p} section={p.section ?? "reports"} /> },
  "admin:health": {
    title: configuredPageTitle("admin:health"),
    render: (p) => (
      <ConfiguredDataPage
        configKey="admin:health"
        {...p}
        toolbarExtra={<PlatformHealthStatus />}
      />
    ),
  },
  "admin:dashboard": { title: "admin \u00b7 dashboard", render: (p) => <AdminDashboardPage {...p} /> },
  "admin:operations": { title: "admin \u00b7 operations", render: (p) => <OperationsPage {...p} /> },
  "admin:ops-war-room": { title: "admin \u00b7 ops war room", render: (p) => <OpsWarRoom {...p} /> },
  // God-tier operator consoles (#212): ML-Ops lifecycle, eval benchmarks and
  // runs, prompt alias deploy/rollback with version diff, task reconcile,
  // audit seal viewer + export, global search, and the cross-team heatmap.
  "admin:lifecycle": { title: "admin \u00b7 lifecycle", render: (p) => <LifecyclePage {...p} /> },
  "admin:eval-benchmarks": { title: "admin \u00b7 eval benchmarks", render: (p) => <EvalBenchmarksPage {...p} /> },
  "admin:eval-suites": { title: "admin \u00b7 eval suites", render: (p) => <EvalSuitesPage {...p} /> },
  "admin:prompt-aliases": { title: "admin \u00b7 prompt aliases", render: (p) => <PromptAliasesPage {...p} /> },
  "admin:reconcile": { title: "admin \u00b7 reconcile", render: (p) => <ReconcilePage {...p} /> },
  "admin:audit-seals": { title: "admin \u00b7 audit seals", render: (p) => <AuditSealsPage {...p} /> },
  "admin:global-search": { title: "admin \u00b7 global search", render: (p) => <GlobalSearchPage {...p} /> },
  "admin:cross-team-heatmap": { title: "admin · cross-team heatmap", render: (p) => <CrossTeamHeatmapPage {...p} /> },
  "admin:patch-attempts": { title: "admin · patch attempts", render: (p) => <PatchAttemptsPage {...p} /> },
  "admin:retrieval-evaluation": { title: "admin · retrieval evaluation", render: (p) => <RetrievalEvaluationPage {...p} /> },
  "admin:journal-replay": { title: "admin · journal replay", render: (p) => <JournalReplayPage {...p} /> },
  // Platform-owned SSH host registry (system-registry-platform.md req 11):
  // the only systems surface, re-homed off the vulnerability module.
  "admin:systems": { title: "admin \u00b7 systems", render: (p) => <SystemsRegistryPage {...p} /> },
  // Cost & reporting: the former cost / cost-roi / executive views merged into
  // one page with overview / detail / configs segments (req 47).
  "admin:cost": { title: "admin \u00b7 cost", render: (p) => <CostReportingPage {...p} /> },
  "admin:finding-states": { title: "admin \u00b7 finding states", render: (p) => <AdminFindingStatesPage {...p} /> },
  "admin:platform-corpus": {
    title: "admin \u00b7 platform corpus",
    render: (p) => <AdminPlatformCorpusPage {...p} />,
  },
  "admin:knowledge": { title: "admin \u00b7 knowledge", render: (p) => <KnowledgePage {...p} /> },
  "admin:sandbox": { title: "admin \u00b7 sandbox", render: (p) => <SandboxPage {...p} /> },
  // First-run platform onboarding (#246): auto-opened for god-tier admins
  // until onboarding_completed is set; re-openable from settings and here.
  "admin:onboarding": { title: "admin \u00b7 onboarding", render: (p) => <OnboardingWizard {...p} /> },
  "admin:widget-layout": { title: "admin \u00b7 widget layout", render: (p) => <WidgetLayoutPage {...p} /> },
  "admin:persona-routing": {
    title: "admin \u00b7 persona model routing",
    render: (p) => <PersonaModelRoutingPage {...p} />,
  },
  // Automation schedule creation is a stepped wizard rather than a raw
  // typed form: "+ new" on the automation list opens this window, and the
  // action catalog's "schedule this action" button opens it with step 1
  // pre-filled by threading the action_id through the shell's prefill slot.
  "admin:new-automation": {
    title: "admin \u00b7 new automation schedule",
    render: (p) => <AutomationWizard {...p} />,
  },
  "admin:automation": {
    title: configuredPageTitle("admin:automation"),
    render: (p) => (
      <ConfiguredDataPage
        configKey="admin:automation"
        {...p}
        onNewClick={() => p.onOpenPage?.("admin", "new-automation", "new automation schedule")}
        detailBody={(row) => <AutomationScheduleDetail row={row} onOpenPage={p.onOpenPage} />}
      />
    ),
  },
  // Scheduled-report creation is a bespoke wizard (kind catalog + typed
  // options + recipient chips + cron preset picker) instead of a raw typed
  // form: "+ new" on the scheduled-reports list opens it, and the detail
  // body owns triggering + task polling (the generic list-level trigger
  // action was removed so there is a single trigger path).
  "admin:new-scheduled-report": {
    title: "admin \u00b7 new scheduled report",
    render: (p) => <ScheduledReportWizard {...p} />,
  },
  "admin:scheduled-reports": {
    title: configuredPageTitle("admin:scheduled-reports"),
    render: (p) => (
      <ConfiguredDataPage
        configKey="admin:scheduled-reports"
        {...p}
        onNewClick={() => p.onOpenPage?.("admin", "new-scheduled-report", "new scheduled report")}
        detailBody={(row) => <ScheduledReportDetail key={String(row.id ?? "")} row={row} />}
      />
    ),
  },
  // The mcp-instances page gets a bespoke detail body so a row click
  // renders the live tools schema + drift chip from
  // GET /platform/mcp/instances/{id}/tools alongside the row's fields.
  "admin:mcp-instances": {
    title: configuredPageTitle("admin:mcp-instances"),
    render: (p) => (
      <ConfiguredDataPage
        configKey="admin:mcp-instances"
        {...p}
        detailBody={(row) => <McpInstanceToolsDetail row={row} />}
      />
    ),
  },
  "admin:automation-actions": {
    title: configuredPageTitle("admin:automation-actions"),
    render: (p) => (
      <ConfiguredDataPage
        configKey="admin:automation-actions"
        {...p}
        detailBody={(row) => (
          <AutomationActionDetail
            row={row}
            onSchedule={(actionId) =>
              p.onOpenPage?.(
                "admin",
                "new-automation",
                `schedule ${actionId}`.trim(),
                actionId,
              )
            }
          />
        )}
      />
    ),
  },
  "admin:task-queue": {
    title: configuredPageTitle("admin:task-queue"),
    render: (p) => <TaskQueuePage {...p} />,
  },
  // Workflows: the read-only cursor list (columns + run/definition/state/date
  // filters from configs.ts) plus a bespoke detail body that drills a row into
  // its full transition history via GET /admin/workflows/runs/{run_id}/
  // transitions -- an ordered timeline with repeat-retry runs collapsed. The
  // detail replaces the generic field grid, so the component owns the header.
  "admin:workflows": {
    title: configuredPageTitle("admin:workflows"),
    render: (p) => (
      <ConfiguredDataPage
        configKey="admin:workflows"
        {...p}
        detailBody={(row) => <WorkflowTransitionsDetail row={row} />}
      />
    ),
  },
  // Teams cross-view: a god-tier cross-tenant table (columns + text/count
  // filters from configs.ts) plus a bespoke detail body that drills a row into
  // that team's detail + member roster via GET /admin/teams/{team_id}, so the
  // operator moves from counts to one team's members without leaving the panel.
  "admin:teams-cross-view": {
    title: configuredPageTitle("admin:teams-cross-view"),
    render: (p) => (
      <ConfiguredDataPage
        configKey="admin:teams-cross-view"
        {...p}
        detailBody={(row) => <TeamCrossDetail row={row} />}
      />
    ),
  },
  "vr:findings": {
    title: configuredPageTitle("vr:findings"),
    render: (p) => (
      <ConfiguredDataPage
        configKey="vr:findings"
        {...p}
        detailBody={(row) => <FindingWorkflowDetail row={row} />}
      />
    ),
  },
  // Workspace-first drill (req 4 / vr-navigation-ia): a workspace row's detail
  // panel lists that workspace's targets; expanding a target reveals its
  // investigations, each opening the X-Ray -- Workspace -> Target ->
  // Investigation, without hopping out to the top-level targets list.
  "vr:workspaces": {
    title: configuredPageTitle("vr:workspaces"),
    render: (p) => (
      <ConfiguredDataPage
        configKey="vr:workspaces"
        {...p}
        detailBody={(row) => (
          <WorkspaceTargets
            workspaceId={String(row.id ?? "")}
            targetsEndpoint="/vr/targets"
            investigationsEndpoint="/vr/investigations"
            onOpenXray={(inv, section?: string) => p.onOpenPage?.("vr", `xray:${section ?? "overview"}`, "x-ray", inv.id)}
            onNewInvestigation={(targetId) => p.onOpenIntake?.({ moduleId: "vr", targetId })}
          />
        )}
      />
    ),
  },
  // Targets create is a multipart upload wizard, not a typed field form: the
  // "+ new" button opens the module's upload window instead.
  "vr:targets": {
    title: configuredPageTitle("vr:targets"),
    render: (p) => (
      <ConfiguredDataPage
        configKey="vr:targets"
        {...p}
        onNewClick={() => p.onOpenPage?.("vr", "new-target", "upload target")}
        detailBody={(row) => (
          <VRTargetDetail
            row={row}
            onOpenXray={(inv, section?: string) => p.onOpenPage?.("vr", `xray:${section ?? "overview"}`, "x-ray", inv.id)}
            onNewInvestigation={() => p.onOpenIntake?.({ moduleId: "vr", targetId: String(row.id ?? "") })}
          />
        )}
      />
    ),
  },
  // Fuzz campaigns own the merged detail: proposals for the campaign's target
  // + crashes for the campaign itself, in one collapsible drill-down.
  "vr:fuzz-campaigns": {
    title: configuredPageTitle("vr:fuzz-campaigns"),
    render: (p) => <VRFuzzCampaignsPage {...p} />,
  },
  // Row-activate: clicking an investigation raises its X-Ray window directly
  // (same drill-down the targets page offers, one less hop).
  "vr:investigations": {
    title: configuredPageTitle("vr:investigations"),
    render: (p) => (
      <ConfiguredDataPage
        configKey="vr:investigations"
        {...p}
        onNewClick={() => p.onOpenIntake?.({ moduleId: "vr" })}
        onRowActivate={(row) => p.onOpenPage?.("vr", "xray", "x-ray", String(row.id ?? ""))}
      />
    ),
  },
  "malware:findings": {
    title: configuredPageTitle("malware:findings"),
    render: (p) => (
      <ConfiguredDataPage
        configKey="malware:findings"
        {...p}
        detailBody={(row) => <FindingWorkflowDetail row={row} />}
      />
    ),
  },
  "malware:targets": {
    title: configuredPageTitle("malware:targets"),
    render: (p) => (
      <ConfiguredDataPage
        configKey="malware:targets"
        {...p}
        onNewClick={() => p.onOpenPage?.("malware", "new-target", "upload target")}
        detailBody={(row) => (
          <MalwareTargetDetail
            row={row}
            onOpenXray={(inv) => p.onOpenPage?.("malware", "xray", "x-ray", inv.id)}
          />
        )}
      />
    ),
  },
  "malware:investigations": {
    title: configuredPageTitle("malware:investigations"),
    render: (p) => (
      <ConfiguredDataPage
        configKey="malware:investigations"
        {...p}
        onRowActivate={(row) => p.onOpenPage?.("malware", "xray", "x-ray", String(row.id ?? ""))}
      />
    ),
  },
  // Forensics sub-resources are project-scoped: a project row opens the tabbed
  // detail window rather than an in-row detail panel.
  "forensics:projects": {
    title: configuredPageTitle("forensics:projects"),
    render: (p) => (
      <ConfiguredDataPage
        configKey="forensics:projects"
        {...p}
        onNewClick={() => p.onOpenIntake?.({ moduleId: "forensics" })}
        onRowActivate={(row) => p.onOpenPage?.("forensics", "project", String(row.name ?? row.id ?? ""), String(row.id ?? ""))}
      />
    ),
  },
} satisfies Record<string, PageEntry>;

const DATA_PAGE_KEYS = [
  "vr:workspaces", "vr:targets", "vr:investigations", "vr:patterns", "vr:findings", "vr:fuzz-campaigns", "vr:fuzz-proposals",
  "malware:workspaces", "malware:targets", "malware:projects", "malware:investigations", "malware:observations",
  "malware:patterns", "malware:findings", "malware:families", "malware:playbooks", "forensics:projects",
  "admin:users", "admin:teams", "admin:api-keys", "admin:oidc-providers", "admin:task-queue", "admin:dead-letter",
  "admin:health", "admin:automation", "admin:workflows", "admin:scheduled-reports", "admin:config", "admin:tools",
  "admin:audit-logs", "admin:llm-log", "admin:sessions", "admin:mcp-instances", "admin:mcp-servers", "admin:mcp-call-log",
  "admin:specialist-agents", "admin:prompts", "vr:cves", "vulnerability:cves", "vulnerability:reports",
  "admin:automation-actions", "admin:eval-calibrators", "admin:calibration-proposals", "admin:teams-cross-view", "admin:queue-depth",
] satisfies readonly ConfiguredPageKey[];

function configuredPageTitle(key: ConfiguredPageKey): string {
  return key.replace(":", " \u00b7 ").replaceAll("-", " ");
}

const DATA: Record<string, PageEntry> = Object.fromEntries(
  DATA_PAGE_KEYS.map((key): [string, PageEntry] => [
    key,
    { title: configuredPageTitle(key), render: (p: ModulePageProps) => <ConfiguredDataPage configKey={key} {...p} /> },
  ]),
);

/** One Suspense boundary per rendered page. The admin items hidden by the
 * navigation policy use the same list and capability decision here, so a deep
 * link cannot mount a restricted page or its data-fetching controls. */
function registryEntry(key: string, entry: PageEntry): PageEntry {
  return {
    title: entry.title,
    render: (p: ModulePageProps) => (
      <Suspense fallback={<PageLoading />}>
        {GOD_TIER_PAGE_KEYS.has(key) ? (
          <GodTierAdminGate page={p}>{entry.render(p)}</GodTierAdminGate>
        ) : (
          entry.render(p)
        )}
      </Suspense>
    ),
  };
}

export const PAGE_REGISTRY: Record<string, PageEntry> = Object.fromEntries(
  [...Object.entries(DATA), ...Object.entries(BESPOKE)].map(([key, entry]): [string, PageEntry] => [
    key,
    registryEntry(key, entry),
  ]),
);

export function resolvePage(key: string): PageEntry | null {
  return PAGE_REGISTRY[key] ?? null;
}
