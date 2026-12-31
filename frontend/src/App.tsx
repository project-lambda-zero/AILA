import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ArrowLeft, BookOpen, Maximize2, Menu, Minimize2, Search, Shield, User, X } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import "./styles/workstream-shell.css";
import { useAuth } from "./api/auth";
import { useTeamScope } from "./api/admin";
import { useCostRoi } from "./api/cost";
import { LiveEventsProvider } from "./api/liveEvents";
import { usePlatformSchema } from "./api/onboarding";
import { useSessions } from "./api/sessions";
import type { BoundInvestigation, ModulePageProps, UserSettingsSection } from "./console/contract";
import type { WindowState } from "./console/window";
import { shortCaseId } from "./console/ids";
import { canAccessAdminItem, moduleLabel } from "./console/nav";
import { inertOutside } from "./console/useDialogFocus";
import LeftRail from "./console/LeftRail";
import Login from "./console/Login";
import NotificationsCenter from "./console/NotificationsCenter";
import {
  consolePageRouteForWindow,
  formatConsolePageUrl,
  parseConsolePageRoute,
  parseConsoleSurfaceRoute,
} from "./console/pageHistory";
import type { ConsolePageRoute } from "./console/pageHistory";
import { resolvePage } from "./console/pages/registry";
import { ToastViewport } from "./console/toast";
import { useNavigationGeometry } from "./console/useNavigationGeometry";
import WidgetHost from "./console/widgets/WidgetHost";
import { ConsoleWindow } from "./console/window";
import { resolveWizard } from "./console/wizards";
import { WorkstreamTabs, useWorkstreams } from "./console/workstreams";
import type { Workstream, WorkstreamPage } from "./console/workstreams";

const WorkstreamChat = lazy(() => import("./console/workstreams/WorkstreamChat"));
const SettingsOverlay = lazy(() => import("./console/SettingsOverlay"));
const IntakeWizard = lazy(() => import("./console/IntakeWizard"));
const CommandPalette = lazy(() => import("./console/CommandPalette"));

function AsyncStatus({ children, fixed = false }: { children: ReactNode; fixed?: boolean }) {
  return (
    <Alert
      role="status"
      className={`async-overlay-loading${fixed ? " async-overlay-loading--fixed" : ""} flex items-center justify-center gap-2`}
    >
      <Spinner role="presentation" aria-hidden="true" />
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

export default function App() {
  const status = useAuth((state) => state.status);
  if (status === "restoring") return null;
  if (status !== "authed") return <Login />;
  return (
    <LiveEventsProvider>
      <Console />
    </LiveEventsProvider>
  );
}

function newWorkstreamTitle(moduleId: string): string {
  return `New · ${moduleLabel(moduleId)}`;
}

function pageTitle(route: ConsolePageRoute): string | null {
  const entry = resolvePage(route.registryKey);
  if (!entry) return null;
  const fallback = route.registryKey.split(":").pop() ?? route.registryKey;
  const base = entry.title || fallback;
  if (route.investigationId && (route.registryKey === "xray" || route.registryKey.endsWith(":xray"))) {
    return `${route.module}: ${shortCaseId(route.module, route.investigationId)} x-ray`;
  }
  return base.startsWith(`${route.module} · `) ? base : `${route.module} · ${base}`;
}

function pageWindow(page: WorkstreamPage): WindowState {
  return {
    id: page.id,
    kind: page.windowKind,
    title: page.title,
    module: page.moduleId,
    registryKey: page.registryKey,
    section: page.section,
    investigationId: page.investigationId,
    minimized: false,
    fullscreen: page.fullscreen,
  };
}

interface ConsoleHistoryState {
  ailaConsoleWindowId?: unknown;
  ailaWorkstreamId?: unknown;
}

function Console() {
  const user = useAuth((state) => state.user);
  const teamScope = useTeamScope();
  const roiQuery = useCostRoi(1);
  const userId = user?.id ?? "pending";
  const workstreams = useWorkstreams(userId);
  const activeWorkstream = workstreams.activeWorkstream;
  const initialRoute = useMemo(() => parseConsolePageRoute(window.location), []);
  const initialSurface = useMemo(() => parseConsoleSurfaceRoute(window.location), []);
  const [pagesOpen, setPagesOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<UserSettingsSection>("profile");
  const [commandPaletteRequest, setCommandPaletteRequest] = useState(0);

  // Keep emailed verify/recover links intact. Other ICUHUB callbacks open the
  // same settings surface and remove only their one-shot settings marker.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const linkMarker = params.get("icuhub");
    const vendorMarker = params.get("icuhub_oauth");
    const authMarker = params.get("icuhub_auth");
    if (params.get("settings") === "icuhub" && ["verify", "recover"].includes(authMarker ?? "")) {
      setSettingsSection("connectors");
      setSettingsOpen(true);
      return;
    }
    if (
      params.get("settings") === "icuhub"
      && (["linked", "link_failed"].includes(linkMarker ?? "")
        || ["authorized", "failed", "cancelled"].includes(vendorMarker ?? ""))
    ) {
      setSettingsSection("connectors");
      setSettingsOpen(true);
      params.delete("settings");
      const query = params.toString();
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
      );
    }
  }, []);

  const [compactNav, setCompactNav] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(max-width: 900px)").matches,
  );
  const navigation = useNavigationGeometry({ userId, compact: compactNav });
  const sessionInventory = useSessions();
  const sessionTurnStatuses = useMemo(() => new Map(
    (sessionInventory.data?.items ?? []).map((session) => [session.session_id, session.active_turn_status ?? null] as const),
  ), [sessionInventory.data]);
  const [railDialog, setRailDialog] = useState<HTMLDivElement | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const userSettingsButtonRef = useRef<HTMLButtonElement>(null);
  const railReturnFocus = useRef(true);
  const railModal = navigation.isModal;

  useEffect(() => {
    const query = window.matchMedia("(max-width: 900px)");
    const update = () => setCompactNav(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  const openRail = useCallback(() => {
    railReturnFocus.current = true;
    navigation.openDrawer();
  }, [navigation.openDrawer]);

  const closeRail = useCallback((returnFocus = true) => {
    railReturnFocus.current = returnFocus;
    navigation.closeDrawer();
  }, [navigation.closeDrawer]);

  useEffect(() => {
    if (!railModal || !railDialog) return;
    const portal = railDialog.closest<HTMLElement>("[data-base-ui-portal]") ?? railDialog;
    const invoker = menuButtonRef.current
      ?? document.getElementById("console-navigation-trigger") as HTMLButtonElement | null;
    const restoreInert = inertOutside(portal);
    return () => {
      restoreInert();
      if (railReturnFocus.current && invoker?.isConnected) invoker.focus({ preventScroll: true });
    };
  }, [railModal, railDialog]);

  const moduleId = activeWorkstream?.moduleId ?? initialRoute?.module ?? "vr";
  const bound = activeWorkstream?.bound ?? null;
  const activePage = activeWorkstream?.activeSurface === "page" ? activeWorkstream.page : null;
  const activeSpecialist = activeWorkstream?.activeSurface === "specialist" ? activeWorkstream.specialist : null;
  useEffect(() => {
    const title = activePage?.title ?? activeSpecialist?.title ?? activeWorkstream?.title;
    document.title = title ? `${title} · AILA` : "AILA Console";
  }, [activePage?.title, activeSpecialist?.title, activeWorkstream?.title]);
  const initializedUser = useRef<string | null>(null);

  const writeRouteHistory = (
    route: ConsolePageRoute | null,
    workstreamId: string | null,
    pageId: string | null,
    mode: "push" | "replace" = "push",
  ) => {
    const historyState: ConsoleHistoryState | null = route && workstreamId && pageId
      ? { ailaConsoleWindowId: pageId, ailaWorkstreamId: workstreamId }
      : null;
    const target = workstreamId ? workstreams.getWorkstream(workstreamId) : null;
    const specialist = !route && target?.activeSurface === "specialist" ? target.specialist : null;
    const nextUrl = formatConsolePageUrl(window.location, route, {
      moduleId: target?.moduleId ?? route?.module ?? null,
      workstreamId,
      sessionId: !route && target?.activeSurface === "chat" ? target.sessionId : null,
      specialistModuleId: specialist?.moduleId ?? null,
      investigationId: specialist?.investigationId ?? null,
      branchId: specialist?.branchId ?? null,
    });
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextUrl === currentUrl || mode === "replace") {
      window.history.replaceState(historyState, "", nextUrl);
    } else {
      window.history.pushState(historyState, "", nextUrl);
    }
  };

  const writeWorkstreamHistory = (target: Workstream | null, mode: "push" | "replace" = "push") => {
    const page = target?.activeSurface === "page" ? target.page : null;
    const route = page && resolvePage(page.registryKey) ? consolePageRouteForWindow(pageWindow(page)) : null;
    writeRouteHistory(route, target?.id ?? null, page?.id ?? null, mode);
  };

  // Canonicalization follows the active workstream and never creates entries.
  useEffect(() => {
    if (!activeWorkstream || initializedUser.current !== userId) return;
    writeWorkstreamHistory(activeWorkstream, "replace");
  }, [activeWorkstream, userId]);

  const selectWorkstreamTab = (workstreamId: string) => {
    const target = workstreams.getWorkstream(workstreamId);
    if (!target) return;
    workstreams.selectWorkstream(workstreamId);
    writeWorkstreamHistory(target);
  };

  const restoreWorkstreamPage = (workstreamId: string) => {
    const target = workstreams.getWorkstream(workstreamId);
    if (!target?.page) return;
    workstreams.selectWorkstream(workstreamId);
    workstreams.focusSurface(workstreamId, "page");
    if (navigation.isModal) closeRail(false);
    writeWorkstreamHistory({ ...target, activeSurface: "page" });
  };

  const createWorkstreamTab = () => {
    const created = workstreams.createNewWorkstream(moduleId, newWorkstreamTitle(moduleId));
    writeRouteHistory(null, created.id, null);
  };

  const closeWorkstreamTab = (workstreamId: string) => {
    const closing = workstreams.getWorkstream(workstreamId);
    if (!closing) return;
    const index = workstreams.workstreams.findIndex((workstream) => workstream.id === workstreamId);
    const remaining = workstreams.workstreams.filter((workstream) => workstream.id !== workstreamId);
    workstreams.closeWorkstream(workstreamId);
    if (workstreams.activeWorkstreamId === workstreamId) {
      writeWorkstreamHistory(remaining[index] ?? remaining[index - 1] ?? null);
    }
  };

  const openWindow = (
    spec: {
      kind: "page" | "overlay";
      module: string;
      registryKey: string;
      title: string;
      section: string | null;
      investigationId: string | null;
    },
    targetWorkstreamId = activeWorkstream?.id ?? null,
    historyMode: "push" | "replace" | "none" = "push",
  ): WorkstreamPage | null => {
    if (!targetWorkstreamId || !workstreams.getWorkstream(targetWorkstreamId)) return null;
    if (navigation.isModal) closeRail(false);
    const page: WorkstreamPage = {
      id: `${targetWorkstreamId}:page`,
      title: spec.title,
      moduleId: spec.module,
      registryKey: spec.registryKey,
      section: spec.section,
      investigationId: spec.investigationId,
      windowKind: spec.kind,
      fullscreen: false,
    };
    workstreams.openPage(targetWorkstreamId, page);
    if (historyMode !== "none") {
      writeRouteHistory({
        module: page.moduleId,
        registryKey: page.registryKey,
        section: page.section,
        investigationId: page.investigationId,
      }, targetWorkstreamId, page.id, historyMode);
    }
    return page;
  };

  const openNamedPage = (
    moduleKey: string,
    section: string,
    label: string,
    investigationId: string | null = null,
    targetWorkstreamId?: string,
    historyMode: "push" | "replace" | "none" = "push",
  ) => {
    const colon = section.indexOf(":");
    const baseSection = colon >= 0 ? section.slice(0, colon) : section;
    const key = `${moduleKey}:${baseSection}`;
    if (!resolvePage(key)) return null;
    const prefix = `${moduleKey} · `;
    let cleanLabel = label;
    while (cleanLabel.startsWith(prefix)) cleanLabel = cleanLabel.slice(prefix.length);
    const title = investigationId && (cleanLabel === "x-ray" || cleanLabel.endsWith("· x-ray"))
      ? `${moduleKey}: ${shortCaseId(moduleKey, investigationId)} x-ray`
      : `${moduleKey} · ${cleanLabel}`;
    const destinationWorkstreamId = targetWorkstreamId
      ?? (activeWorkstream?.moduleId === moduleKey
        ? activeWorkstream.id
        : workstreams.selectModule(moduleKey, newWorkstreamTitle(moduleKey)).id);
    return openWindow(
      { kind: "page", module: moduleKey, registryKey: key, title, section, investigationId },
      destinationWorkstreamId,
      historyMode,
    );
  };

  const openRoute = (
    route: ConsolePageRoute,
    targetWorkstreamId: string,
    historyMode: "push" | "replace" | "none" = "push",
  ) => {
    const title = pageTitle(route);
    if (!title) return null;
    return openWindow({
      kind: "page",
      module: route.module,
      registryKey: route.registryKey,
      title,
      section: route.section,
      investigationId: route.investigationId,
    }, targetWorkstreamId, historyMode);
  };

  useEffect(() => {
    if (initializedUser.current === userId || !user) return;
    initializedUser.current = userId;
    const route = initialRoute && resolvePage(initialRoute.registryKey) ? initialRoute : null;
    const historyState = window.history.state as ConsoleHistoryState | null;
    const historyWorkstreamId = typeof historyState?.ailaWorkstreamId === "string"
      ? historyState.ailaWorkstreamId
      : initialSurface.workstreamId;
    let target = workstreams.state.workstreams.find((workstream) => workstream.id === historyWorkstreamId) ?? null;
    if (!target && route) target = workstreams.selectModule(route.module, newWorkstreamTitle(route.module));
    if (!target && initialSurface.moduleId) target = workstreams.selectModule(initialSurface.moduleId, newWorkstreamTitle(initialSurface.moduleId));
    if (!target) target = activeWorkstream ?? workstreams.workstreams[0] ?? workstreams.selectModule("vr", newWorkstreamTitle("vr"));
    if (workstreams.activeWorkstreamId !== target.id) workstreams.selectWorkstream(target.id);
    if (route) {
      openRoute(route, target.id, "replace");
    } else if (
      initialSurface.specialistModuleId
      && initialSurface.investigationId
      && initialSurface.branchId
    ) {
      workstreams.openSpecialist(target.id, {
        title: initialSurface.branchId,
        moduleId: initialSurface.specialistModuleId,
        investigationId: initialSurface.investigationId,
        branchId: initialSurface.branchId,
        draft: "",
      });
    } else {
      if (initialSurface.sessionId && target.sessionId !== initialSurface.sessionId) {
        workstreams.updateSession(target.id, initialSurface.sessionId);
      }
      workstreams.focusSurface(target.id, "chat");
    }
  }, [userId, user]);

  const isGodTierAdmin = user?.role === "admin" && !user?.team_id;
  const isAdmin = user?.role === "admin";
  const isPlatformAdmin = teamScope.isPlatformAdmin || isGodTierAdmin;
  const selectedScopeTeam = teamScope.teams.find((team) => team.id === teamScope.teamId);
  const effectiveScopeLabel = teamScope.query.isPending
    ? "Loading team scope…"
    : teamScope.query.isError
      ? "Team scope unavailable"
      : teamScope.teamId
        ? (selectedScopeTeam?.name ?? teamScope.teamId)
        : isPlatformAdmin ? "Platform-wide (all teams)" : "No team selected";
  const onboardingQ = usePlatformSchema(isGodTierAdmin);
  const onboardingOpened = useRef(false);
  useEffect(() => {
    if (!activeWorkstream || onboardingOpened.current || onboardingQ.data?.onboardingCompleted !== false) return;
    onboardingOpened.current = true;
    openNamedPage("admin", "onboarding", "onboarding");
  }, [onboardingQ.data, activeWorkstream]);

  const openIntakeWindow = (module: string, targetId: string | null): void => {
    openWindow({
      kind: "overlay",
      module,
      registryKey: "wizard:intake",
      title: `${module} · new investigation`,
      section: null,
      investigationId: targetId,
    });
  };

  const openWizard = (wizardId: string, opts?: { targetId?: string }): void => {
    const wizard = resolveWizard(wizardId, { platformAdmin: isPlatformAdmin });
    if (!wizard) return;
    if (wizard.open.kind === "intake") openIntakeWindow(wizard.module, opts?.targetId ?? null);
    else openNamedPage(wizard.open.moduleKey, wizard.open.section, wizard.label, null);
  };

  const requestIntake = (opts?: { moduleId?: string; targetId?: string }): void => {
    const effectiveModule = opts?.moduleId ?? moduleId;
    const targetId = opts?.targetId ?? null;
    if (effectiveModule === "vulnerability") {
      openNamedPage("admin", "systems", "admin · systems");
      return;
    }
    if (effectiveModule === "pentest") {
      openNamedPage("pentest", "assessments", "assessments");
      return;
    }
    openIntakeWindow(effectiveModule, targetId);
  };

  const openInvestigation = (investigation: BoundInvestigation, sourceModule = moduleId) => {
    if (!activeWorkstream) return;
    workstreams.updateBound(activeWorkstream.id, investigation);
    if (sourceModule === "vr") {
      openWindow({
        kind: "page",
        module: "vr",
        registryKey: "xray",
        title: `vr: ${shortCaseId("vr", investigation.id)} x-ray`,
        section: "overview",
        investigationId: investigation.id,
      });
    } else if (sourceModule === "malware") {
      openWindow({
        kind: "page",
        module: "malware",
        registryKey: "malware:xray",
        title: `malware: ${shortCaseId("malware", investigation.id)} x-ray`,
        section: "overview",
        investigationId: investigation.id,
      });
    } else if (sourceModule === "forensics") {
      openNamedPage("forensics", "project", investigation.title, investigation.id);
    }
  };

  const showChat = (workstreamId: string, historyMode: "push" | "none" = "push") => {
    workstreams.focusSurface(workstreamId, "chat");
    if (historyMode !== "none" && workstreamId === workstreams.activeWorkstreamId) {
      writeRouteHistory(null, workstreamId, null);
    }
  };

  const updateSection = (section: string) => {
    if (!activeWorkstream || !activePage) return;
    workstreams.updatePage(activeWorkstream.id, { section });
    writeRouteHistory({
      module: activePage.moduleId,
      registryKey: activePage.registryKey,
      section,
      investigationId: activePage.investigationId,
    }, activeWorkstream.id, activePage.id);
  };

  useEffect(() => {
    const onPopState = () => {
      const parsed = parseConsolePageRoute(window.location);
      const surface = parseConsoleSurfaceRoute(window.location);
      const route = parsed && resolvePage(parsed.registryKey) ? parsed : null;
      const historyState = window.history.state as ConsoleHistoryState | null;
      const historyWorkstreamId = typeof historyState?.ailaWorkstreamId === "string"
        ? historyState.ailaWorkstreamId
        : surface.workstreamId;
      const target = workstreams.state.workstreams.find((workstream) => workstream.id === historyWorkstreamId)
        ?? activeWorkstream
        ?? (route ? workstreams.selectModule(route.module, newWorkstreamTitle(route.module)) : null)
        ?? (surface.moduleId ? workstreams.selectModule(surface.moduleId, newWorkstreamTitle(surface.moduleId)) : null);
      if (!target) return;
      if (target.id !== workstreams.activeWorkstreamId) workstreams.selectWorkstream(target.id);
      if (!route) {
        if (surface.specialistModuleId && surface.investigationId && surface.branchId) {
          workstreams.openSpecialist(target.id, {
            title: surface.branchId,
            moduleId: surface.specialistModuleId,
            investigationId: surface.investigationId,
            branchId: surface.branchId,
            draft: "",
          });
        } else {
          if (target.sessionId !== surface.sessionId) workstreams.updateSession(target.id, surface.sessionId);
          workstreams.focusSurface(target.id, "chat");
        }
        writeRouteHistory(null, target.id, null, "replace");
        return;
      }
      openRoute(route, target.id, "none");
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [activeWorkstream, workstreams.state]);

  const renderPage = (page: WorkstreamPage) => {
    const windowState = pageWindow(page);
    if (page.registryKey === "wizard:intake") {
      return (
        <ConsoleWindow
          id={page.id}
          title={page.title}
          kind="overlay"
          isFocused
          isFullscreen={page.fullscreen}
          isMinimized={false}
          onClose={() => activeWorkstream && showChat(activeWorkstream.id)}
          onMinimize={() => activeWorkstream && showChat(activeWorkstream.id)}
          onToggleFullscreen={() => activeWorkstream && workstreams.updatePage(activeWorkstream.id, { fullscreen: !page.fullscreen })}
        >
          <Suspense fallback={<AsyncStatus>loading intake…</AsyncStatus>}>
            <IntakeWizard
              moduleId={page.moduleId}
              prefill={{ targetId: page.investigationId ?? undefined }}
              onBind={(investigation) => openInvestigation(investigation, page.moduleId)}
              onRequestUpload={() => openNamedPage(page.moduleId, "new-target", "upload target")}
            />
          </Suspense>
        </ConsoleWindow>
      );
    }
    const entry = resolvePage(page.registryKey);
    if (page.moduleId === "admin") {
      const item = (page.section ?? page.registryKey.split(":")[1] ?? page.title)
        .split(":")[0]
        .replace(/-/g, " ");
      if (!canAccessAdminItem(item, { isAdmin, isPlatformAdmin })) {
        return (
          <Alert variant="destructive" className="workstream-page-unavailable" role="alert">
            <AlertDescription>
              Your current role cannot open this administration page. No administrative data was requested.
            </AlertDescription>
          </Alert>
        );
      }
    }
    if (!entry) return (
      <Alert variant="destructive" className="workstream-page-unavailable">
        <AlertDescription>page not available: {page.registryKey}</AlertDescription>
      </Alert>
    );
    const shared: ModulePageProps = {
      section: page.section,
      investigationId: page.investigationId,
      windowId: page.id,
      title: page.title,
      isFocused: true,
      onBack: () => activeWorkstream && showChat(activeWorkstream.id),
      onMinimize: () => activeWorkstream && showChat(activeWorkstream.id),
      onNavigate: updateSection,
      isFullscreen: page.fullscreen,
      onToggleFullscreen: () => activeWorkstream && workstreams.updatePage(activeWorkstream.id, { fullscreen: !page.fullscreen }),
      onOpenPage: (module, section, label, investigationId) => openNamedPage(module, section, label, investigationId ?? null),
      onOpenSettings: (section = "profile") => {
        setSettingsSection(section);
        setSettingsOpen(true);
      },
      onOpenIntake: requestIntake,
    };
    return entry.render(shared);
  };

  const openSettings = () => {
    closeRail(false);
    setSettingsOpen(true);
  };
  const emptyChat = activeWorkstream?.activeSurface === "chat" && !activeWorkstream.sessionId;
  const menuButton = (
    <Button
      ref={menuButtonRef}
      id="console-navigation-trigger"
      type="button"
      variant="ghost"
      size="icon"
      className="shell-menu-button"
      aria-label={navigation.isOpen ? "Close navigation" : "Open navigation"}
      aria-expanded={navigation.isOpen}
      aria-controls="console-navigation"
      onClick={compactNav ? undefined : navigation.toggleDrawer}
    >
      {navigation.isOpen ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
    </Button>
  );
  const railContents = navigation.isOpen ? (
    <>
      <div className="shell-drawer-utilities" aria-label="Console utilities">
        <Button type="button" variant="ghost" size="sm" aria-label="docs" onClick={() => openNamedPage("platform", "docs", "docs")}>
          <BookOpen aria-hidden="true" />
          docs
        </Button>
        <NotificationsCenter />
        {activePage ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label="back"
            onClick={() => {
              if (activeWorkstream) showChat(activeWorkstream.id);
              if (navigation.isModal) closeRail(false);
            }}
          >
            <ArrowLeft aria-hidden="true" />
            back
          </Button>
        ) : null}
        {activePage ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={activePage.fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
            onClick={() => activeWorkstream && workstreams.updatePage(activeWorkstream.id, { fullscreen: !activePage.fullscreen })}
          >
            {activePage.fullscreen ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
            {activePage.fullscreen ? "exit fullscreen" : "enter fullscreen"}
          </Button>
        ) : null}
        {compactNav ? (
          <SheetClose
            render={(
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="ml-auto"
                aria-label="Dismiss navigation"
                title="Close navigation"
              />
            )}
          >
            <X aria-hidden="true" />
          </SheetClose>
        ) : null}
      </div>
      <LeftRail
        moduleId={moduleId}
        activeRegistryKey={activePage?.registryKey ?? null}
        onSelectModule={(selectedModule) => {
          const target = workstreams.selectModule(selectedModule, newWorkstreamTitle(selectedModule));
          if (navigation.isModal) closeRail();
          writeWorkstreamHistory(target);
        }}
        bound={bound}
        onBind={(investigation) => {
          if (investigation) openInvestigation(investigation);
          else if (activeWorkstream) {
            workstreams.updateBound(activeWorkstream.id, null);
            closeRail();
          }
        }}
        pagesOpen={pagesOpen}
        onTogglePages={() => setPagesOpen((value) => !value)}
        adminOpen={adminOpen}
        onToggleAdmin={() => setAdminOpen((value) => !value)}
        onOpenIntake={requestIntake}
        onOpenSettings={openSettings}
        onOpenPage={openNamedPage}
        workstreams={workstreams.workstreams}
        activeWorkstreamId={workstreams.activeWorkstreamId}
        onRestorePage={restoreWorkstreamPage}
      />
    </>
  ) : null;

  return (
    <Sheet
      open={railModal}
      onOpenChange={(open) => {
        if (open) openRail();
        else closeRail();
      }}
    >
      <div className="shell-root">
        <a href="#console-workspace" className="shell-skip-link">Skip to workspace</a>
        <header className="shell-topbar" aria-label="AILA console">
          {compactNav ? <SheetTrigger render={menuButton} /> : menuButton}
          <div className="shell-brand"><span>AILA</span></div>
          <WorkstreamTabs
            workstreams={workstreams.workstreams}
            sessionTurnStatuses={sessionTurnStatuses}
            activeWorkstreamId={workstreams.activeWorkstreamId}
            onSelect={selectWorkstreamTab}
            onNew={createWorkstreamTab}
            onClose={closeWorkstreamTab}
            onRename={workstreams.renameWorkstream}
          />
          <div className="shell-global-bar">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={`shell-scope h-auto max-w-[min(38vw,320px)] flex-col items-end gap-0 whitespace-normal px-2 py-1 text-right text-xs ${!teamScope.teamId && isPlatformAdmin ? "border border-primary/50" : ""}`}
              aria-label={`Effective scope: ${effectiveScopeLabel}. Role: ${user?.role ?? "unknown"}. Open profile settings.`}
              onClick={openSettings}
            >
              <User aria-hidden="true" className="shell-scope__icon" />
              <span className="shell-scope__label max-w-full truncate">{effectiveScopeLabel}</span>
              <span className="shell-scope__role text-muted-foreground uppercase">{user?.role ?? "unknown role"}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="shell-search"
              aria-label="Search"
              onClick={() => setCommandPaletteRequest((request) => request + 1)}
            >
              <Search aria-hidden="true" />
              <span className="shell-search__label">SEARCH</span>
            </Button>
          </div>
        </header>

      <main className="shell-main">
        {compactNav ? (
          <SheetContent
            ref={setRailDialog}
            id="console-navigation"
            side="left"
            showCloseButton={false}
            className="shell-rail navigation-sheet"
            style={navigation.railStyle}
            aria-label="Console navigation"
            aria-modal
            finalFocus={false}
          >
            <SheetTitle className="sr-only">Console navigation</SheetTitle>
            {railContents}
          </SheetContent>
        ) : (
          <aside
            id="console-navigation"
            className={navigation.railClassName}
            style={navigation.railStyle}
            aria-label="Console navigation"
            aria-hidden={!navigation.isOpen}
            inert={!navigation.isOpen}
          >
            {railContents}
            {navigation.isOpen ? <span {...navigation.resizeHandleProps} /> : null}
          </aside>
        )}

        {!compactNav && !navigation.isOpen ? (
          <aside className="shell-rail-minimized" aria-label="Quick settings">
            <Tooltip>
              <TooltipTrigger
                render={(
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="shell-rail-minimized__admin"
                    aria-label="Admin settings"
                    onClick={() => {
                      setAdminOpen(true);
                      openRail();
                    }}
                  />
                )}
              >
                <Shield aria-hidden="true" />
              </TooltipTrigger>
              <TooltipContent side="right">Admin settings</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={(
                  <Button
                    ref={userSettingsButtonRef}
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="shell-rail-minimized__user"
                    aria-label="User settings"
                    onClick={openSettings}
                  />
                )}
              >
                <User aria-hidden="true" />
              </TooltipTrigger>
              <TooltipContent side="right">User settings</TooltipContent>
            </Tooltip>
          </aside>
        ) : null}

        <section id="console-workspace" tabIndex={-1} className="shell-workspace" aria-label="Console workspace">
          {settingsOpen ? (
            <Suspense fallback={<AsyncStatus fixed>loading settings…</AsyncStatus>}>
              <SettingsOverlay
                user={user}
                initialSection={settingsSection}
                invokerRef={compactNav ? menuButtonRef : userSettingsButtonRef}
                onClose={() => setSettingsOpen(false)}
                onOpenPage={(module, page, title) => openNamedPage(module, page, title ?? page)}
              />
            </Suspense>
          ) : null}

          {activeWorkstream ? (
            <section
              key={`${activeWorkstream.id}:${activeWorkstream.activeSurface}`}
              id={`workstream-panel-${activeWorkstream.id}`}
              role="tabpanel"
              aria-labelledby={`workstream-tab-${activeWorkstream.id}`}
              aria-label={activePage?.title ?? activeSpecialist?.title ?? activeWorkstream.title}
              className={`workstream-surface${emptyChat ? " workstream-surface--empty" : ""}`}
              data-workstream-id={activeWorkstream.id}
              data-surface={activeWorkstream.activeSurface}
            >
              {activePage ? renderPage(activePage) : (
                <Suspense fallback={<AsyncStatus>loading chat…</AsyncStatus>}>
                  <WorkstreamChat
                    workstream={activeWorkstream}
                    specialist={activeSpecialist}
                    onSessionChange={(workstreamId, sessionId, title) => {
                      const previous = workstreams.getWorkstream(workstreamId)?.sessionId ?? null;
                      workstreams.updateSession(workstreamId, sessionId, title);
                      writeRouteHistory(null, workstreamId, null, previous === sessionId ? "replace" : "push");
                    }}
                    onDraftChange={workstreams.updateDraft}
                    onSpecialistDraftChange={workstreams.updateSpecialistDraft}
                    onOpenSpecialist={(workstreamId, specialist) => {
                      workstreams.openSpecialist(workstreamId, specialist);
                      writeRouteHistory(null, workstreamId, null);
                    }}
                    onShowChat={(workstreamId) => showChat(workstreamId)}
                    onOpenWizard={(wizardId) => openWizard(wizardId)}
                    onOpenXRay={openInvestigation}
                  />
                </Suspense>
              )}
            </section>
          ) : (
            <div className="workstream-empty">
              <Button type="button" className="h-[42px] px-5" onClick={createWorkstreamTab}>New workstream</Button>
            </div>
          )}
          {activeWorkstream && !activePage ? (
            <WidgetHost
              moduleId={moduleId}
              boundId={bound?.id ?? null}
              adv
              onOpenPage={openNamedPage}
              onUnbind={() => workstreams.updateBound(activeWorkstream.id, null)}
            />
          ) : null}
        </section>
      </main>

      <footer className="shell-statusbar">
        <span className="shell-statusbar__mode is-advanced">WORKSPACE</span>
        <span className="shell-statusbar__spacer" />
        {roiQuery.data && roiQuery.data.run_count > 0 ? (
          <span className="shell-statusbar__roi" aria-label="Return on investment for the last full month">
            <span className="shell-statusbar__roi-label">ROI</span>
            <span className="shell-statusbar__roi-value">
              {roiQuery.data.roi_percentage >= 0 ? "+" : ""}
              {roiQuery.data.roi_percentage.toFixed(0)}%
            </span>
            <span className="shell-statusbar__roi-meta">
              {roiQuery.data.run_count} run{roiQuery.data.run_count === 1 ? "" : "s"}
            </span>
            <span className="shell-statusbar__roi-meta">${roiQuery.data.llm_cost_usd.toFixed(2)}</span>
          </span>
        ) : null}
        <span className="shell-statusbar__host">aila.sh</span>
      </footer>

      <Suspense fallback={null}>
        <CommandPalette openRequest={commandPaletteRequest} onNavigate={(moduleKey, section, label) => openNamedPage(moduleKey, section, label)} />
      </Suspense>
      <ToastViewport />
      </div>
    </Sheet>
  );
}
