import {
  ActionableNotification,
  Button,
  Header,
  HeaderGlobalAction,
  HeaderGlobalBar,
  HeaderMenuButton,
  HeaderMenuItem,
  HeaderName,
  HeaderNavigation,
  IconButton,
  InlineNotification,
} from "@carbon/react";
import { ArrowLeft, Close, Menu, Pin, PinFilled, Popup, Security, UserAvatar } from "@carbon/icons-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";

import "./styles/carbon-shell.css";
import "./styles/workstream-shell.css";
import { useAuth } from "./api/auth";
import { useCostRoi } from "./api/cost";
import { LiveEventsProvider } from "./api/liveEvents";
import { usePlatformSchema } from "./api/onboarding";
import type { LayoutAction } from "./api/sessions";
import type { BoundInvestigation, ModulePageProps } from "./console/contract";
import type { WindowKind, WindowState } from "./console/window";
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
  sameConsolePageRoute,
} from "./console/pageHistory";
import type { ConsolePageRoute } from "./console/pageHistory";
import { resolvePage } from "./console/pages/registry";
import { ToastViewport } from "./console/toast";
import { useNavigationGeometry } from "./console/useNavigationGeometry";
import { ConsoleWindow } from "./console/window";
import { resolveWizard } from "./console/wizards";
import { WorkstreamTabs, useWorkstreams } from "./console/workstreams";
import type { Workstream, WorkstreamPane } from "./console/workstreams";
import { WorkstreamPaneActivityContext } from "./console/workstreams/paneActivity";
import { pagePaneHasDirtyFields } from "./console/workstreams/pageDirty";
const WorkstreamChat = lazy(() => import("./console/workstreams/WorkstreamChat"));
const WidgetHost = lazy(() => import("./console/widgets/WidgetHost"));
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
  const status = useAuth((s) => s.status);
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
      const d = new Date();
      setClock(`${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`);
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

function routeIdentity(route: ConsolePageRoute): string {
  return JSON.stringify([route.module, route.registryKey, route.section, route.investigationId]);
}

function paneWindow(pane: WorkstreamPane): WindowState {
  return {
    id: pane.id,
    kind: pane.windowKind ?? "page",
    title: pane.title,
    module: pane.moduleId,
    registryKey: pane.registryKey ?? "",
    section: pane.section ?? null,
    investigationId: pane.investigationId ?? null,
    minimized: pane.minimized ?? false,
    fullscreen: pane.fullscreen ?? false,
  };
}

interface ConsoleHistoryState {
  ailaConsoleWindowId?: unknown;
  ailaWorkstreamId?: unknown;
}

interface AgentLayoutNotice {
  workstreamId: string | null;
  transactionId: string;
  rejected: number;
  stale?: boolean;
}

function Console() {
  const user = useAuth((s) => s.user);
  const userId = user?.id ?? "pending";
  const workstreams = useWorkstreams(userId);
  const activeWorkstream = workstreams.activeWorkstream;
  const initialRoute = useMemo(() => parseConsolePageRoute(window.location), []);

  const roiQ = useCostRoi(1);
  const roiBadge =
    roiQ.data && roiQ.data.run_count > 0 ? (
      <span className="shell-statusbar__roi">
        <span className="shell-statusbar__roi-label">roi</span>
        <span className="shell-statusbar__roi-value">
          {roiQ.data.roi_percentage >= 0 ? "+" : ""}
          {roiQ.data.roi_percentage.toFixed(0)}%
        </span>
        <span className="shell-statusbar__roi-meta">
          {"·"} {roiQ.data.run_count} run{roiQ.data.run_count === 1 ? "" : "s"} {"·"} ${roiQ.data.llm_cost_usd.toFixed(2)}
        </span>
      </span>
    ) : null;

  const [pagesOpen, setPagesOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [agentNotice, setAgentNotice] = useState<AgentLayoutNotice | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const linkMarker = params.get("icuhub");
    const vendorMarker = params.get("icuhub_oauth");
    if (
      params.get("settings") === "icuhub"
      && (["linked", "link_failed"].includes(linkMarker ?? "")
        || ["authorized", "failed", "cancelled"].includes(vendorMarker ?? ""))
    ) {
      setSettingsOpen(true);
      params.delete("settings");
      const query = params.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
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
        : document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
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
  const modDef = MODULES.find((module) => module.id === moduleId) ?? MODULES[0];
  const windows = useMemo(
    () => activeWorkstream?.panes.filter((pane) => pane.kind === "page").map(paneWindow) ?? [],
    [activeWorkstream],
  );
  const windowById = useMemo(() => new Map(windows.map((window) => [window.id, window])), [windows]);
  const focusedPane = activeWorkstream?.panes.find(
    (pane) => pane.id === activeWorkstream.activePaneId && !pane.minimized,
  ) ?? null;
  const focusedId = focusedPane?.id ?? null;
  const focused = focusedId ? windowById.get(focusedId) ?? null : null;
  const activePage = focused && !focused.minimized ? focused : null;
  const minimizedWindows = windows.filter((window) => window.minimized);
  const visiblePanes = activeWorkstream?.panes.filter((pane) => !pane.minimized) ?? [];
  const compactPanes = visiblePanes.filter((pane) => pane.id === activeWorkstream?.activePaneId).slice(0, 1);
  const renderedPanes = compactNav
    ? compactPanes.length > 0 ? compactPanes : visiblePanes.slice(0, 1)
    : visiblePanes;

  const routePaneHistory = useRef(new Map<string, { workstreamId: string; paneId: string }>());

  const writePageHistory = (
    target: WindowState | null,
    mode: "push" | "replace" = "push",
    workstreamId: string | null = activeWorkstream?.id ?? null,
  ) => {
    const route = target?.kind === "page" && resolvePage(target.registryKey)
      ? consolePageRouteForWindow(target)
      : null;
    if (route && target && workstreamId) {
      routePaneHistory.current.set(routeIdentity(route), { workstreamId, paneId: target.id });
    }
    const historyState: ConsoleHistoryState | null = route && target
      ? { ailaConsoleWindowId: target.id, ailaWorkstreamId: workstreamId }
      : null;
    const nextUrl = formatConsolePageUrl(window.location, route);
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextUrl === currentUrl) {
      window.history.replaceState(historyState, "", nextUrl);
      return;
    }
    if (mode === "replace") window.history.replaceState(historyState, "", nextUrl);
    else window.history.pushState(historyState, "", nextUrl);
  };

  const engineLabel = activePage
    ? activePage.title
    : bound
      ? `${shortCaseId(moduleId, bound.id)} · ${moduleId}`
      : `${modDef.id} · ready`;

  // Canonicalization never adds browser entries. It runs before initialization
  // in effect order so a direct URL cannot be cleared by the empty first render.
  const initializedUser = useRef<string | null>(null);
  useEffect(() => {
    if (!activeWorkstream || initializedUser.current !== userId) return;
    writePageHistory(activePage, "replace");
  }, [activePage, activeWorkstream, userId]);

  const focusWindow = (id: string) => {
    if (!activeWorkstream) return;
    const pane = activeWorkstream.panes.find((candidate) => candidate.id === id);
    if (!pane) return;
    if (pane.minimized) workstreams.updatePane(activeWorkstream.id, id, { minimized: false });
    workstreams.focusPane(activeWorkstream.id, id);
    const target = windowById.get(id);
    writePageHistory(target?.kind === "page" || target?.kind === "overlay" ? { ...target, minimized: false } : null);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || event.code !== "Backquote") return;
      const open = windows.filter((window) => !window.minimized);
      if (open.length < 2) return;
      event.preventDefault();
      const index = open.findIndex((window) => window.id === focusedId);
      focusWindow(open[(index + 1) % open.length].id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [windows, focusedId, activeWorkstream]);

  const openWindow = (
    spec: {
      kind: Exclude<WindowKind, "floater">;
      module: string;
      registryKey: string;
      title: string;
      section: string | null;
      investigationId: string | null;
    },
    targetWorkstreamId = activeWorkstream?.id ?? null,
    requestedId?: string,
    historyMode: "push" | "replace" | "none" = "push",
  ): WorkstreamPane | null => {
    const targetWorkstream = targetWorkstreamId ? workstreams.getWorkstream(targetWorkstreamId) : null;
    if (!targetWorkstream) return null;
    const targetFocused = targetWorkstream.panes.find(
      (pane) => pane.id === targetWorkstream.activePaneId && pane.kind === "page" && !pane.minimized,
    );
    if (
      targetFocused
      && targetFocused.registryKey === spec.registryKey
      && (targetFocused.investigationId ?? null) === spec.investigationId
    ) {
      closeRail();
      workstreams.updatePane(targetWorkstream.id, targetFocused.id, {
        title: spec.title,
        section: spec.section,
        windowKind: spec.kind === "overlay" ? "overlay" : "page",
        minimized: false,
      });
      workstreams.focusPane(targetWorkstream.id, targetFocused.id);
      if (historyMode !== "none") {
        writePageHistory(paneWindow({
          ...targetFocused,
          title: spec.title,
          section: spec.section,
          windowKind: spec.kind === "overlay" ? "overlay" : "page",
        }), historyMode, targetWorkstream.id);
      }
      return targetFocused;
    }

    closeRail(false);
    const opened = workstreams.openPane(targetWorkstream.id, {
      id: requestedId,
      kind: "page",
      title: spec.title,
      moduleId: spec.module,
      sessionId: null,
      branchId: null,
      registryKey: spec.registryKey,
      section: spec.section,
      investigationId: spec.investigationId,
      windowKind: spec.kind === "overlay" ? "overlay" : "page",
      minimized: false,
      fullscreen: false,
      pinned: false,
    });
    if (historyMode !== "none") writePageHistory(paneWindow(opened), historyMode, targetWorkstream.id);
    return opened;
  };

  const openNamedPage = (
    moduleKey: string,
    section: string,
    label: string,
    investigationId: string | null = null,
    targetWorkstreamId?: string,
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
    );
  };

  const openRoute = (
    route: ConsolePageRoute,
    targetWorkstreamId: string,
    requestedId?: string,
    historyMode: "push" | "replace" | "none" = "push",
  ) => {
    const title = pageTitle(route);
    if (!title) return null;
    return openWindow(
      { kind: "page", module: route.module, registryKey: route.registryKey, title, section: route.section, investigationId: route.investigationId },
      targetWorkstreamId,
      requestedId,
      historyMode,
    );
  };

  useEffect(() => {
    if (initializedUser.current === userId || !user) return;
    initializedUser.current = userId;
    const route = initialRoute && resolvePage(initialRoute.registryKey) ? initialRoute : null;
    const historyState = window.history.state as ConsoleHistoryState | null;
    const historyWorkstreamId = typeof historyState?.ailaWorkstreamId === "string"
      ? historyState.ailaWorkstreamId
      : null;
    let target = workstreams.state.workstreams.find((workstream) => workstream.id === historyWorkstreamId)
      ?? activeWorkstream
      ?? null;
    if (!target) {
      if (route) target = workstreams.selectModule(route.module, route.module);
      else if (workstreams.workstreams[0]) {
        target = workstreams.workstreams[0];
        workstreams.selectWorkstream(target.id);
      } else target = workstreams.createNewWorkstream("vr", "vr");
    } else if (workstreams.activeWorkstreamId !== target.id) workstreams.selectWorkstream(target.id);
    if (route && target) openRoute(route, target.id, undefined, "replace");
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
    if (wizard.open.kind === "intake") {
      openIntakeWindow(wizard.module, opts?.targetId ?? null);
      return;
    }
    openNamedPage(wizard.open.moduleKey, wizard.open.section, wizard.label, null);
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
      openWindow({ kind: "page", module: "vr", registryKey: "xray", title: `vr · ${shortCaseId("vr", investigation.id)} · x-ray`, section: "overview", investigationId: investigation.id });
    } else if (sourceModule === "malware") {
      openWindow({ kind: "page", module: "malware", registryKey: "malware:xray", title: `malware · ${shortCaseId("malware", investigation.id)} · x-ray`, section: "overview", investigationId: investigation.id });
    } else if (sourceModule === "forensics") {
      openNamedPage("forensics", "project", investigation.title, investigation.id);
    }
  };

  const closeWindow = (id: string) => {
    if (!activeWorkstream) return;
    const index = activeWorkstream.panes.findIndex((pane) => pane.id === id);
    const remaining = activeWorkstream.panes.filter((pane) => pane.id !== id);
    const wasFocused = activeWorkstream.activePaneId === id;
    for (const [route, identity] of routePaneHistory.current) {
      if (identity.paneId === id) routePaneHistory.current.delete(route);
    }
    workstreams.closePane(activeWorkstream.id, id, "user");
    const candidates = [...remaining.slice(Math.max(0, index)), ...remaining.slice(0, Math.max(0, index)).reverse()];
    const next = wasFocused ? candidates.find((pane) => !pane.minimized) ?? null : focusedPane;
    const nextWindow = next?.kind === "page" ? paneWindow(next) : null;
    writePageHistory(nextWindow);
    if (compactNav && !next && wasFocused) {
      window.requestAnimationFrame(() => menuButtonRef.current?.focus({ preventScroll: true }));
    }
  };

  const setMinimized = (id: string, minimized: boolean) => {
    if (!activeWorkstream) return;
    const pane = activeWorkstream.panes.find((candidate) => candidate.id === id);
    if (!pane || pane.kind !== "page") return;
    workstreams.updatePane(activeWorkstream.id, id, { minimized });
    if (minimized) {
      if (activeWorkstream.activePaneId === id) {
        const next = activeWorkstream.panes.find((candidate) => candidate.id !== id && !candidate.minimized) ?? null;
        if (next) workstreams.focusPane(activeWorkstream.id, next.id);
        writePageHistory(next?.kind === "page" ? paneWindow(next) : null);
      }
    } else {
      workstreams.focusPane(activeWorkstream.id, id);
      writePageHistory(paneWindow({ ...pane, minimized: false }));
    }
  };

  const toggleFullscreen = (id: string) => {
    if (!activeWorkstream) return;
    const pane = activeWorkstream.panes.find((candidate) => candidate.id === id);
    if (pane?.kind === "page") workstreams.updatePane(activeWorkstream.id, id, { fullscreen: !pane.fullscreen });
  };

  const updateSection = (id: string, section: string) => {
    if (!activeWorkstream) return;
    const pane = activeWorkstream.panes.find((candidate) => candidate.id === id);
    if (!pane || pane.kind !== "page") return;
    workstreams.updatePane(activeWorkstream.id, id, { section });
    if (activeWorkstream.activePaneId === id) writePageHistory(paneWindow({ ...pane, section }));
  };

  useEffect(() => {
    const onPopState = () => {
      const parsed = parseConsolePageRoute(window.location);
      const route = parsed && resolvePage(parsed.registryKey) ? parsed : null;
      if (!route) {
        if (!activeWorkstream) return;
        for (const pane of activeWorkstream.panes) {
          if (pane.kind === "page" && !pane.minimized) {
            workstreams.updatePane(activeWorkstream.id, pane.id, { minimized: true });
          }
        }
        const next = activeWorkstream.panes.find((pane) => pane.kind !== "page" && !pane.minimized);
        if (next) workstreams.focusPane(activeWorkstream.id, next.id);
        return;
      }

      const historyState = window.history.state as ConsoleHistoryState | null;
      const historyWorkstreamId = typeof historyState?.ailaWorkstreamId === "string" ? historyState.ailaWorkstreamId : null;
      const historyWindowId = typeof historyState?.ailaConsoleWindowId === "string" ? historyState.ailaConsoleWindowId : null;
      const recorded = routePaneHistory.current.get(routeIdentity(route)) ?? null;
      let target = workstreams.state.workstreams.find((workstream) => workstream.id === historyWorkstreamId)
        ?? workstreams.state.workstreams.find((workstream) => workstream.id === recorded?.workstreamId)
        ?? activeWorkstream
        ?? null;
      if (!target) target = workstreams.selectModule(route.module, route.module);

      const matchIn = (workstream: Workstream) => workstream.panes.find((pane) => pane.kind === "page" && pane.id === historyWindowId)
        ?? [...workstream.panes].reverse().find((pane) => (
          pane.kind === "page" && sameConsolePageRoute(consolePageRouteForWindow(paneWindow(pane)), route)
        ))
        ?? [...workstream.panes].reverse().find((pane) => (
          pane.kind === "page"
          && pane.moduleId === route.module
          && pane.registryKey === route.registryKey
          && (pane.investigationId ?? null) === route.investigationId
        ));
      let match = matchIn(target);
      if (!match) {
        for (const candidate of workstreams.state.workstreams) {
          const candidateMatch = matchIn(candidate);
          if (!candidateMatch) continue;
          target = candidate;
          match = candidateMatch;
          break;
        }
      }
      if (target.id !== workstreams.activeWorkstreamId) workstreams.selectWorkstream(target.id);
      if (!match) {
        openRoute(route, target.id, recorded?.paneId, "none");
        return;
      }
      workstreams.updatePane(target.id, match.id, {
        title: pageTitle(route) ?? match.title,
        registryKey: route.registryKey,
        section: route.section,
        investigationId: route.investigationId,
        windowKind: "page",
        minimized: false,
      });
      workstreams.focusPane(target.id, match.id);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [activeWorkstream, workstreams.state]);

  const renderPage = (window: WindowState) => {
    if (window.registryKey === "wizard:intake") {
      return (
        <ConsoleWindow
          id={window.id}
          title={window.title}
          kind="overlay"
          isFocused={focusedId === window.id}
          isFullscreen={window.fullscreen}
          isMinimized={window.minimized}
          onFocus={() => focusWindow(window.id)}
          onClose={() => closeWindow(window.id)}
          onMinimize={() => setMinimized(window.id, true)}
          onToggleFullscreen={() => toggleFullscreen(window.id)}
        >
          <Suspense fallback={<div className="async-overlay-loading" role="status">loading intake…</div>}>
            <IntakeWizard
              moduleId={window.module}
              prefill={{ targetId: window.investigationId ?? undefined }}
              onBind={(investigation) => {
                closeWindow(window.id);
                openInvestigation(investigation, window.module);
              }}
              onRequestUpload={() => {
                closeWindow(window.id);
                openNamedPage(window.module, "new-target", "upload target");
              }}
            />
          </Suspense>
        </ConsoleWindow>
      );
    }
    const entry = resolvePage(window.registryKey);
    const shared: ModulePageProps = {
      section: window.section,
      investigationId: window.investigationId,
      windowId: window.id,
      title: window.title,
      isFocused: focusedId === window.id,
      onFocus: () => focusWindow(window.id),
      onBack: () => closeWindow(window.id),
      onMinimize: () => setMinimized(window.id, true),
      onNavigate: (section: string) => updateSection(window.id, section),
      isFullscreen: window.fullscreen,
      onToggleFullscreen: () => toggleFullscreen(window.id),
      onOpenPage: (module: string, section: string, label: string, investigationId?: string | null) => openNamedPage(module, section, label, investigationId ?? null),
      onOpenIntake: requestIntake,
    };
    if (!entry) return <div className="workstream-page-unavailable">page not available: {window.registryKey}</div>;
    return entry.render(shared);
  };

  const applyAgentLayout = (workstreamId: string, actions: LayoutAction[]): void => {
    if (actions.length === 0) return;
    const result = workstreams.applyLayoutActions(workstreamId, actions, resolvePage, (_workstream, pane) => (
      pane.kind === "page" && pagePaneHasDirtyFields(pane.id) ? "page has unsaved changes" : null
    ));
    if (result.applied.length > 0) {
      setAgentNotice({ workstreamId, transactionId: result.transactionId, rejected: result.rejected.length });
    } else if (result.rejected.length > 0) {
      setAgentNotice({ workstreamId: null, transactionId: result.transactionId, rejected: result.rejected.length });
    }
  };

  const undoAgentLayout = useCallback(() => {
    if (!agentNotice?.workstreamId) return;
    const undone = workstreams.undoAgentLayout(agentNotice.workstreamId, agentNotice.transactionId);
    if (!undone) {
      setAgentNotice((current) => current ? { ...current, stale: true } : null);
      return;
    }
    workstreams.selectWorkstream(agentNotice.workstreamId);
    setAgentNotice(null);
  }, [agentNotice?.workstreamId, agentNotice?.transactionId, workstreams.selectWorkstream, workstreams.undoAgentLayout]);

  useEffect(() => {
    if (!agentNotice?.workstreamId) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest('[role="dialog"], [aria-modal="true"]')) return;
      event.preventDefault();
      undoAgentLayout();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [agentNotice?.workstreamId, undoAgentLayout]);

  const openSettings = () => {
    closeRail(false);
    setSettingsOpen(true);
  };

  const closeWorkstreamTab = (workstreamId: string) => {
    const closing = workstreams.workstreams.find((workstream) => workstream.id === workstreamId);
    if (closing) {
      const paneIds = new Set(closing.panes.map((pane) => pane.id));
      for (const [route, identity] of routePaneHistory.current) {
        if (paneIds.has(identity.paneId)) routePaneHistory.current.delete(route);
      }
    }
    workstreams.closeWorkstream(workstreamId, "user");
    if (closing && workstreams.workstreams.length === 1) {
      workstreams.createNewWorkstream(closing.moduleId, closing.moduleId);
    }
    setAgentNotice(null);
  };

  return (
    <div className="shell-root">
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
          onClick={() => navigation.toggleDrawer()}
        />
        <HeaderName as="div" prefix="" className="shell-brand">
          <img src="/aila-monogram.svg" alt="" />
          <span>AILA</span>
        </HeaderName>
        <HeaderNavigation className="shell-nav" aria-label="Primary navigation">
          <HeaderMenuItem
            as="button"
            type="button"
            className="shell-nav-item"
            aria-current={activePage?.registryKey === "platform:docs" ? "page" : undefined}
            onClick={() => openNamedPage("platform", "docs", "docs")}
          >
            docs
          </HeaderMenuItem>
        </HeaderNavigation>
        {activePage ? (
          <HeaderGlobalBar className="shell-back-bar">
            <HeaderGlobalAction aria-label="back" onClick={() => closeWindow(activePage.id)}>
              <ArrowLeft size={20} />
            </HeaderGlobalAction>
          </HeaderGlobalBar>
        ) : null}
        <div className="shell-topbar-spacer" />
        <HeaderGlobalBar className="shell-global-bar">
          {focusedPane ? (
            <HeaderGlobalAction
              aria-label={focusedPane.pinned ? `Unpin ${focusedPane.title}` : `Pin ${focusedPane.title}`}
              onClick={() => workstreams.updatePane(activeWorkstream!.id, focusedPane.id, { pinned: !focusedPane.pinned })}
            >
              {focusedPane.pinned ? <PinFilled size={20} /> : <Pin size={20} />}
            </HeaderGlobalAction>
          ) : null}
          <NotificationsCenter />
          <div className="shell-context" title={engineLabel}>
            <span aria-hidden="true" className={`status-icon ${activeWorkstream ? "tone-ok" : "tone-muted"}`} />
            <span>{engineLabel}</span>
          </div>
          <div className="shell-clock"><ShellClock /></div>
        </HeaderGlobalBar>
      </Header>

      <div className="shell-workstream-bar">
        <WorkstreamTabs
          workstreams={workstreams.workstreams}
          activeWorkstreamId={workstreams.activeWorkstreamId}
          onSelect={workstreams.selectWorkstream}
          onNew={() => workstreams.createNewWorkstream(moduleId, moduleId)}
          onClose={closeWorkstreamTab}
        />
      </div>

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
                workstreams.selectModule(selectedModule, selectedModule);
                closeRail();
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
            <div
              className={`workstream-panes${compactNav ? " workstream-panes--compact" : ""}`}
              data-workstream-id={activeWorkstream.id}
            >
              {renderedPanes.map((pane) => {
                const window = pane.kind === "page" ? windowById.get(pane.id) : null;
                const empty = activeWorkstream.panes.length === 1 && pane.kind === "orchestrator" && !activeWorkstream.sessionId;
                return (
                  <section
                    key={`${activeWorkstream.id}:${pane.id}`}
                    className={`workstream-pane workstream-pane--${pane.kind}${focusedId === pane.id ? " is-focused" : ""}${empty ? " workstream-pane--empty" : ""}`}
                    aria-label={pane.title}
                    data-pane-id={pane.id}
                    onMouseDownCapture={() => {
                      if (activeWorkstream.activePaneId !== pane.id) {
                        if (pane.kind === "page") focusWindow(pane.id);
                        else {
                          workstreams.focusPane(activeWorkstream.id, pane.id);
                          writePageHistory(null);
                        }
                      }
                    }}
                  >
                    <WorkstreamPaneActivityContext.Provider value={{ active: focusedId === pane.id }}>
                      {pane.kind === "page" && window ? renderPage(window) : (
                      <Suspense fallback={<div className="async-overlay-loading" role="status">loading chat…</div>}>
                        <WorkstreamChat
                          workstream={activeWorkstream}
                          pane={pane}
                          onSessionChange={(workstreamId, paneId, sessionId, title) => {
                            if (pane.kind === "orchestrator") workstreams.updateSession(workstreamId, sessionId, title);
                            else workstreams.updatePaneSession(workstreamId, paneId, sessionId);
                          }}
                          onDraftChange={(workstreamId, paneId, draft, expectedDraft) => {
                            if (pane.kind === "orchestrator") workstreams.updateDraft(workstreamId, draft, expectedDraft);
                            else workstreams.updatePaneDraft(workstreamId, paneId, draft, expectedDraft);
                          }}
                          onOpenWizard={(wizardId) => openWizard(wizardId)}
                          onTogglePin={() => workstreams.updatePane(
                            activeWorkstream.id,
                            pane.id,
                            { pinned: !pane.pinned },
                          )}
                          onClose={() => closeWindow(pane.id)}
                          onLayoutActions={applyAgentLayout}
                        />
                      </Suspense>
                      )}
                    </WorkstreamPaneActivityContext.Provider>
                  </section>
                );
              })}
            </div>
          ) : (
            <div className="workstream-empty">
              <Button type="button" kind="primary" onClick={() => workstreams.createNewWorkstream(moduleId, moduleId)}>
                New workstream
              </Button>
            </div>
          )}

          {activeWorkstream && !activePage ? (
            <Suspense fallback={null}>
              <WidgetHost
                moduleId={moduleId}
                boundId={bound?.id ?? null}
                adv={!compactNav}
                onOpenPage={openNamedPage}
                onUnbind={() => workstreams.updateBound(activeWorkstream.id, null)}
              />
            </Suspense>
          ) : null}

          {minimizedWindows.length > 0 ? (
            <div className="shell-dock">
              <span className="shell-dock__label">minimized</span>
              {minimizedWindows.map((window) => (
                <div key={window.id} className="shell-dock__item">
                  <span className="shell-dock__indicator" aria-hidden="true" />
                  <Button
                    type="button"
                    kind="ghost"
                    size="sm"
                    renderIcon={Popup}
                    onClick={() => setMinimized(window.id, false)}
                    title="restore"
                    aria-label={`restore ${window.title}`}
                    className="shell-dock__restore"
                  >
                    <span className="shell-dock__restore-label">{window.title}</span>
                  </Button>
                  <IconButton
                    type="button"
                    kind="ghost"
                    size="sm"
                    onClick={() => closeWindow(window.id)}
                    title="close"
                    label={`close ${window.title}`}
                    aria-label={`close ${window.title}`}
                    className="shell-dock__close"
                  >
                    <Close size={16} />
                  </IconButton>
                </div>
              ))}
            </div>
          ) : null}
        </section>
      </main>

      <footer className="shell-statusbar">
        <span className="shell-statusbar__mode shell-statusbar__workstream">{moduleId}</span>
        <div className="shell-statusbar__spacer" />
        {roiBadge}
        <div className="shell-statusbar__host"><span>aila.sh</span></div>
      </footer>

      {agentNotice?.workstreamId ? (
        <ActionableNotification
          className="shell-layout-notification"
          kind="info"
          lowContrast
          inline
          role="status"
          closeOnEscape={false}
          title="Dante updated the layout"
          subtitle={agentNotice.stale
            ? "Later layout changes must be undone first."
            : agentNotice.rejected > 0 ? "Protected or unsupported directives were skipped." : undefined}
          actionButtonLabel="Undo"
          onActionButtonClick={undoAgentLayout}
          onCloseButtonClick={() => setAgentNotice(null)}
        />
      ) : agentNotice ? (
        <InlineNotification
          className="shell-layout-notification"
          kind="info"
          lowContrast
          role="status"
          title="Layout unchanged"
          subtitle="Unsupported or protected panes were not changed."
          onCloseButtonClick={() => setAgentNotice(null)}
        />
      ) : null}
      <Suspense fallback={null}>
        <CommandPalette onNavigate={(moduleKey, section, label) => openNamedPage(moduleKey, section, label)} />
      </Suspense>
      <ToastViewport />
    </div>
  );
}
