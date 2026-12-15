import {
  Button,
  Header,
  HeaderGlobalAction,
  HeaderGlobalBar,
  HeaderMenuButton,
  HeaderName,
  IconButton,
} from "@carbon/react";
import { ArrowLeft, Close, Document, Maximize, Menu, Search, Security, UserAvatar } from "@carbon/icons-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";

import "./styles/carbon-shell.css";
import "./styles/workstream-shell.css";
import { useAuth } from "./api/auth";
import { useCostRoi } from "./api/cost";
import { LiveEventsProvider } from "./api/liveEvents";
import { usePlatformSchema } from "./api/onboarding";
import type { BoundInvestigation, ModulePageProps } from "./console/contract";
import type { WindowState } from "./console/window";
import { shortCaseId } from "./console/ids";
import { inertOutside } from "./console/useDialogFocus";
import LeftRail from "./console/LeftRail";
import Login from "./console/Login";
import { MODULES } from "./console/nav";
import NotificationsCenter from "./console/NotificationsCenter";
import {
  consolePageRouteForWindow,
  formatConsolePageUrl,
  parseConsolePageRoute,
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

const pad = (n: number): string => (n < 10 ? "0" : "") + n;
const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
  "[contenteditable='true']",
].join(",");

function focusableElements(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => !element.closest("[hidden],[inert]") && element.getAttribute("aria-hidden") !== "true",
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

function ShellClock() {
  const [clock, setClock] = useState("");
  useEffect(() => {
    const tick = () => {
      const date = new Date();
      setClock(`${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);
  return clock;
}

function pageTitle(route: ConsolePageRoute): string | null {
  const entry = resolvePage(route.registryKey);
  if (!entry) return null;
  const fallback = route.registryKey.split(":").pop() ?? route.registryKey;
  const base = entry.title || fallback;
  if (route.investigationId && (route.registryKey === "xray" || route.registryKey.endsWith(":xray"))) {
    return `${route.module} · ${shortCaseId(route.module, route.investigationId)} · x-ray`;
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
  const userId = user?.id ?? "pending";
  const workstreams = useWorkstreams(userId);
  const activeWorkstream = workstreams.activeWorkstream;
  const initialRoute = useMemo(() => parseConsolePageRoute(window.location), []);
  const roiQ = useCostRoi(1);
  const [pagesOpen, setPagesOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [commandPaletteRequest, setCommandPaletteRequest] = useState(0);

  // Keep emailed verify/recover links intact. Other ICUHUB callbacks open the
  // same settings surface and remove only their one-shot settings marker.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const linkMarker = params.get("icuhub");
    const vendorMarker = params.get("icuhub_oauth");
    const authMarker = params.get("icuhub_auth");
    if (params.get("settings") === "icuhub" && ["verify", "recover"].includes(authMarker ?? "")) {
      setSettingsOpen(true);
      return;
    }
    if (
      params.get("settings") === "icuhub"
      && (["linked", "link_failed"].includes(linkMarker ?? "")
        || ["authorized", "failed", "cancelled"].includes(vendorMarker ?? ""))
    ) {
      setSettingsOpen(true);
      params.delete("settings");
      const query = params.toString();
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
      );
    }
  }, []);

  const [compactNav, setCompactNav] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(max-width: 900px)").matches,
  );
  const navigation = useNavigationGeometry({ userId, compact: compactNav });
  const railRef = useRef<HTMLElement>(null);
  const railBackdropRef = useRef<HTMLButtonElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const userSettingsButtonRef = useRef<HTMLButtonElement>(null);
  const railWasOpen = useRef(false);
  const railReturnFocus = useRef(true);
  const railModal = navigation.isModal;

  useEffect(() => {
    const query = window.matchMedia("(max-width: 900px)");
    const update = () => setCompactNav(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  const closeRail = useCallback((returnFocus = true) => {
    railReturnFocus.current = returnFocus;
    navigation.closeDrawer();
  }, [navigation.closeDrawer]);

  useEffect(() => {
    if (!railModal) {
      if (!railWasOpen.current) return;
      railWasOpen.current = false;
      if (compactNav && railReturnFocus.current) menuButtonRef.current?.focus({ preventScroll: true });
      return;
    }
    railWasOpen.current = true;
    const rail = railRef.current;
    if (!rail) return;
    const backdrop = railBackdropRef.current;
    const backdropWasInert = backdrop?.inert ?? false;
    const restoreInert = inertOutside(rail);
    if (backdrop) backdrop.inert = backdropWasInert;
    const focusTimer = window.setTimeout(() => {
      (focusableElements(rail)[0] ?? rail).focus({ preventScroll: true });
    }, 0);
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target instanceof HTMLElement
        ? event.target
        : document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const owningModal = target?.closest('[aria-modal="true"]');
      if (owningModal && owningModal !== rail) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeRail();
        return;
      }
      if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
      const items = focusableElements(rail);
      if (items.length === 0) {
        event.preventDefault();
        rail.focus({ preventScroll: true });
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === rail || !rail.contains(active))) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!event.shiftKey && (active === last || !rail.contains(active))) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", onKey, true);
      restoreInert();
    };
  }, [railModal, compactNav, closeRail]);

  const moduleId = activeWorkstream?.moduleId ?? initialRoute?.module ?? "vr";
  const bound = activeWorkstream?.bound ?? null;
  const activePage = activeWorkstream?.activeSurface === "page" ? activeWorkstream.page : null;
  const activeSpecialist = activeWorkstream?.activeSurface === "specialist" ? activeWorkstream.specialist : null;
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
    const nextUrl = formatConsolePageUrl(window.location, route);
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

  const createWorkstreamTab = () => {
    const created = workstreams.createNewWorkstream(moduleId, moduleId);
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
    closeRail(false);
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
      ? `${moduleKey} · ${shortCaseId(moduleKey, investigationId)} · x-ray`
      : `${moduleKey} · ${cleanLabel}`;
    return openWindow(
      { kind: "page", module: moduleKey, registryKey: key, title, section, investigationId },
      targetWorkstreamId ?? activeWorkstream?.id ?? null,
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
      : null;
    let target = workstreams.state.workstreams.find((workstream) => workstream.id === historyWorkstreamId) ?? null;
    if (!target && route) target = workstreams.selectModule(route.module, route.module);
    if (!target) target = activeWorkstream ?? workstreams.workstreams[0] ?? workstreams.selectModule("vr", "vr");
    if (workstreams.activeWorkstreamId !== target.id) workstreams.selectWorkstream(target.id);
    if (route) openRoute(route, target.id, "replace");
  }, [userId, user]);

  const isGodTierAdmin = user?.role === "admin" && !user?.team_id;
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
    const wizard = resolveWizard(wizardId);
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
        title: `vr · ${shortCaseId("vr", investigation.id)} · x-ray`,
        section: "overview",
        investigationId: investigation.id,
      });
    } else if (sourceModule === "malware") {
      openWindow({
        kind: "page",
        module: "malware",
        registryKey: "malware:xray",
        title: `malware · ${shortCaseId("malware", investigation.id)} · x-ray`,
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
      const route = parsed && resolvePage(parsed.registryKey) ? parsed : null;
      if (!route) {
        if (activeWorkstream) showChat(activeWorkstream.id, "none");
        return;
      }
      const historyState = window.history.state as ConsoleHistoryState | null;
      const historyWorkstreamId = typeof historyState?.ailaWorkstreamId === "string"
        ? historyState.ailaWorkstreamId
        : null;
      const target = workstreams.state.workstreams.find((workstream) => workstream.id === historyWorkstreamId)
        ?? activeWorkstream
        ?? workstreams.selectModule(route.module, route.module);
      if (target.id !== workstreams.activeWorkstreamId) workstreams.selectWorkstream(target.id);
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
          <Suspense fallback={<div className="async-overlay-loading" role="status">loading intake…</div>}>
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
    if (!entry) return <div className="workstream-page-unavailable">page not available: {page.registryKey}</div>;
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
      onOpenIntake: requestIntake,
    };
    return entry.render(shared);
  };

  const openSettings = () => {
    closeRail(false);
    setSettingsOpen(true);
  };
  const engineLabel = activePage
    ? activePage.title
    : activeSpecialist
      ? activeSpecialist.title
      : bound
        ? `${shortCaseId(moduleId, bound.id)} · ${moduleId}`
        : `${MODULES.find((module) => module.id === moduleId)?.id ?? moduleId} · ready`;
  const shellStyle = {
    "--aila-chrome-height": "48px",
    "--aila-nav-width": navigation.isOpen && !compactNav ? `${navigation.width}px` : compactNav ? "0px" : "56px",
  } as CSSProperties;
  const emptyChat = activeWorkstream?.activeSurface === "chat" && !activeWorkstream.sessionId;

  return (
    <div className="shell-root" style={shellStyle}>
      <Header className="shell-topbar" aria-label="AILA console">
        <HeaderMenuButton
          ref={menuButtonRef}
          className={`shell-menu-button${navigation.isOpen ? " is-active" : ""}`}
          aria-label={navigation.isOpen ? "Close navigation" : "Open navigation"}
          aria-expanded={navigation.isOpen}
          aria-controls="console-navigation"
          isActive={navigation.isOpen}
          isCollapsible
          renderMenuIcon={<Menu size={20} />}
          renderCloseIcon={<Close size={20} />}
          onClick={navigation.toggleDrawer}
        />
        <HeaderName as="div" prefix="" className="shell-brand">
          <img src="/aila-monogram.svg" alt="" />
          <span>AILA</span>
        </HeaderName>
        <WorkstreamTabs
          workstreams={workstreams.workstreams}
          activeWorkstreamId={workstreams.activeWorkstreamId}
          onSelect={selectWorkstreamTab}
          onNew={createWorkstreamTab}
          onClose={closeWorkstreamTab}
        />
        <HeaderGlobalBar className="shell-global-bar">
          {activePage ? (
            <HeaderGlobalAction aria-label="back" onClick={() => activeWorkstream && showChat(activeWorkstream.id)}>
              <ArrowLeft size={20} />
            </HeaderGlobalAction>
          ) : null}
          {activePage ? (
            <HeaderGlobalAction
              aria-label={activePage.fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
              onClick={() => activeWorkstream && workstreams.updatePage(activeWorkstream.id, { fullscreen: !activePage.fullscreen })}
            >
              <Maximize size={20} />
            </HeaderGlobalAction>
          ) : null}
          <HeaderGlobalAction
            aria-label="Search"
            onClick={() => setCommandPaletteRequest((request) => request + 1)}
          >
            <Search size={20} />
          </HeaderGlobalAction>
          <HeaderGlobalAction aria-label="docs" onClick={() => openNamedPage("platform", "docs", "docs")}>
            <Document size={20} />
          </HeaderGlobalAction>
          <NotificationsCenter />
          <div className="shell-context" title={engineLabel}>
            <span aria-hidden="true" className={`status-icon ${activeWorkstream ? "tone-ok" : "tone-muted"}`} />
            <span>{engineLabel}</span>
          </div>
        </HeaderGlobalBar>
      </Header>

      <main className="shell-main">
        {railModal ? (
          <button
            ref={railBackdropRef}
            type="button"
            className="shell-rail-backdrop"
            aria-label="Close navigation"
            tabIndex={-1}
            onClick={() => closeRail()}
          />
        ) : null}
        <aside
          ref={railRef}
          id="console-navigation"
          className={navigation.railClassName}
          style={navigation.railStyle}
          role={railModal ? "dialog" : undefined}
          aria-label="Console navigation"
          aria-modal={railModal ? true : undefined}
          aria-hidden={!navigation.isOpen}
          inert={!navigation.isOpen}
          tabIndex={railModal ? -1 : undefined}
        >
          {navigation.isOpen ? (
            <LeftRail
              moduleId={moduleId}
              activeRegistryKey={activePage?.registryKey ?? null}
              onSelectModule={(selectedModule) => {
                const target = workstreams.selectModule(selectedModule, selectedModule);
                closeRail();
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
            />
          ) : null}
          {navigation.isOpen && !compactNav ? <span {...navigation.resizeHandleProps} /> : null}
        </aside>

        {!compactNav && !navigation.isOpen ? (
          <aside className="shell-rail-minimized" aria-label="Quick settings">
            <div className="shell-rail-minimized__spacer" />
            <IconButton
              type="button"
              kind="ghost"
              size="sm"
              label="Admin settings"
              aria-label="Admin settings"
              title="Admin settings"
              onClick={() => {
                setAdminOpen(true);
                navigation.openDrawer();
              }}
            >
              <Security size={20} aria-hidden="true" />
            </IconButton>
            <IconButton
              ref={userSettingsButtonRef}
              type="button"
              kind="ghost"
              size="sm"
              label="User settings"
              aria-label="User settings"
              title="User settings"
              onClick={openSettings}
            >
              <UserAvatar size={20} aria-hidden="true" />
            </IconButton>
          </aside>
        ) : null}

        <section className="shell-workspace" aria-label="Console workspace">
          {settingsOpen ? (
            <Suspense fallback={<div className="async-overlay-loading async-overlay-loading--fixed" role="status">loading settings…</div>}>
              <SettingsOverlay
                user={user}
                invokerRef={compactNav ? menuButtonRef : userSettingsButtonRef}
                onClose={() => setSettingsOpen(false)}
                onOpenPage={(module, page, title) => openNamedPage(module, page, title ?? page)}
              />
            </Suspense>
          ) : null}

          {activeWorkstream ? (
            <section
              key={`${activeWorkstream.id}:${activeWorkstream.activeSurface}`}
              className={`workstream-surface${emptyChat ? " workstream-surface--empty" : ""}`}
              aria-label={activePage?.title ?? activeSpecialist?.title ?? activeWorkstream.title}
              data-workstream-id={activeWorkstream.id}
              data-surface={activeWorkstream.activeSurface}
            >
              {activePage ? renderPage(activePage) : (
                <Suspense fallback={<div className="async-overlay-loading" role="status">loading chat…</div>}>
                  <WorkstreamChat
                    workstream={activeWorkstream}
                    specialist={activeSpecialist}
                    onSessionChange={workstreams.updateSession}
                    onDraftChange={workstreams.updateDraft}
                    onSpecialistDraftChange={workstreams.updateSpecialistDraft}
                    onOpenSpecialist={workstreams.openSpecialist}
                    onShowChat={(workstreamId) => showChat(workstreamId)}
                    onOpenWizard={(wizardId) => openWizard(wizardId)}
                  />
                </Suspense>
              )}
            </section>
          ) : (
            <div className="workstream-empty">
              <Button type="button" kind="primary" onClick={createWorkstreamTab}>New workstream</Button>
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
        <span className="shell-statusbar__mode shell-statusbar__workstream">{moduleId}</span>
        <div className="shell-statusbar__spacer" />
        {roiQ.data && roiQ.data.run_count > 0 ? (
          <span className="shell-statusbar__roi">
            <span className="shell-statusbar__roi-label">roi</span>
            <span className="shell-statusbar__roi-value">
              {roiQ.data.roi_percentage >= 0 ? "+" : ""}{roiQ.data.roi_percentage.toFixed(0)}%
            </span>
            <span className="shell-statusbar__roi-meta">
              {"·"} {roiQ.data.run_count} run{roiQ.data.run_count === 1 ? "" : "s"} {"·"} ${roiQ.data.llm_cost_usd.toFixed(2)}
            </span>
          </span>
        ) : null}
        <div className="shell-clock"><ShellClock /></div>
        <div className="shell-statusbar__host"><span>aila.sh</span></div>
      </footer>
      <Suspense fallback={null}>
        <CommandPalette openRequest={commandPaletteRequest} onNavigate={(moduleKey, section, label) => openNamedPage(moduleKey, section, label)} />
      </Suspense>
      <ToastViewport />
    </div>
  );
}
