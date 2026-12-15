import {
  Button,
  Header,
  HeaderGlobalAction,
  HeaderGlobalBar,
  HeaderMenuButton,
  HeaderMenuItem,
  HeaderName,
  HeaderNavigation,
  IconButton,
} from "@carbon/react";
import { ArrowLeft, Close, Menu, Popup } from "@carbon/icons-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";

import "./styles/carbon-shell.css";
import { useAuth } from "./api/auth";
import { useCostRoi } from "./api/cost";
import { LiveEventsProvider } from "./api/liveEvents";
import { usePlatformSchema } from "./api/onboarding";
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
import ChatConsole from "./console/ChatConsole";
import WidgetHost from "./console/widgets/WidgetHost";
import { ConsoleWindow } from "./console/window";
import { resolveWizard } from "./console/wizards";

const SettingsOverlay = lazy(() => import("./console/SettingsOverlay"));
const IntakeWizard = lazy(() => import("./console/IntakeWizard"));
const CommandPalette = lazy(() => import("./console/CommandPalette"));

// Faithful port of the `AILA Console` design page. Two modes: basic (console
// tab -- general assistant, rail collapsed) and advanced (workspace tab -- full
// left rail + bound investigation). The right rail is display:none in the mock;
// module pages / x-ray open as an overlay in the center column. All data is live.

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
  // The startup refresh decides between the console and the sign-in form;
  // render neither until it settles so a live session never flashes the form.
  if (status === "restoring") {
    return null;
  }
  if (status !== "authed") {
    return <Login />;
  }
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

function createPageWindow(route: ConsolePageRoute, id: string): WindowState | null {
  const entry = resolvePage(route.registryKey);
  if (!entry) return null;

  const fallback = route.registryKey.split(":").pop() ?? route.registryKey;
  let title = entry.title || fallback;
  if (route.investigationId && (route.registryKey === "xray" || route.registryKey.endsWith(":xray"))) {
    title = `${route.module} \u00b7 ${shortCaseId(route.module, route.investigationId)} \u00b7 x-ray`;
  } else if (!title.startsWith(`${route.module} \u00b7 `)) {
    title = `${route.module} \u00b7 ${title}`;
  }

  return {
    id,
    kind: "page",
    title,
    ...route,
    minimized: false,
    fullscreen: false,
  };
}

function Console() {
  const user = useAuth((s) => s.user);
  const initialWindow = useMemo(() => {
    const route = parseConsolePageRoute(window.location);
    return route ? createPageWindow(route, "w1") : null;
  }, []);

  // Status-bar ROI badge (#212): last full month of LLM cost vs the
  // human-equivalent baseline. Hidden until a run exists for the window.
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
          {"\u00b7"} {roiQ.data.run_count} run{roiQ.data.run_count === 1 ? "" : "s"} {"\u00b7"} ${roiQ.data.llm_cost_usd.toFixed(2)}
        </span>
      </span>
    ) : null;

  const [mode, setMode] = useState<"basic" | "advanced">("advanced");
  const [moduleId, setModuleId] = useState(initialWindow?.module ?? "vr");
  const [bound, setBound] = useState<BoundInvestigation | null>(null);
  const [pagesOpen, setPagesOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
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
  const [railOpen, setRailOpen] = useState(false);
  const railRef = useRef<HTMLElement>(null);
  const railBackdropRef = useRef<HTMLButtonElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const railWasOpen = useRef(false);
  const railReturnFocus = useRef(true);
  const railModal = compactNav && railOpen;

  useEffect(() => {
    const query = window.matchMedia("(max-width: 900px)");
    const update = () => {
      setCompactNav(query.matches);
      if (!query.matches) {
        railReturnFocus.current = false;
        setRailOpen(false);
      }
    };
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (!railModal) {
      if (!railWasOpen.current) return;
      railWasOpen.current = false;
      if (compactNav && railReturnFocus.current) {
        menuButtonRef.current?.focus({ preventScroll: true });
      }
      return;
    }

    railWasOpen.current = true;
    const rail = railRef.current;
    if (!rail) return;
    const backdrop = railBackdropRef.current;
    const backdropWasInert = backdrop?.inert ?? false;
    const restoreInert = inertOutside(rail);
    // The backdrop is the drawer's deliberate pointer-close control, not a
    // background branch. Every other outer branch stays inert.
    if (backdrop) backdrop.inert = backdropWasInert;
    const focusTimer = window.setTimeout(() => {
      (focusableElements(rail)[0] ?? rail).focus({ preventScroll: true });
    }, 0);

    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target instanceof HTMLElement
        ? e.target
        : document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      const owningModal = target?.closest('[aria-modal="true"]');
      if (owningModal && owningModal !== rail) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        railReturnFocus.current = true;
        setRailOpen(false);
        return;
      }
      if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey) return;
      const items = focusableElements(rail);
      if (items.length === 0) {
        e.preventDefault();
        rail.focus({ preventScroll: true });
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === rail || !rail.contains(active))) {
        e.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!e.shiftKey && (active === last || !rail.contains(active))) {
        e.preventDefault();
        first.focus({ preventScroll: true });
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", onKey, true);
      restoreInert();
    };
  }, [railModal, compactNav]);

  const closeRail = (returnFocus = true) => {
    railReturnFocus.current = returnFocus;
    setRailOpen(false);
  };
  // Multi-window host: an ordered back-to-front stack plus the focused id.
  // `page`/`overlay` surfaces form the center-column drill stack (only the top
  // non-minimized one renders); `floater` surfaces (added by later reqs) render
  // concurrently. Closing a window falls back to the previously focused one.
  const [windows, setWindows] = useState<WindowState[]>(() => initialWindow ? [initialWindow] : []);
  const [focusedId, setFocusedId] = useState<string | null>(initialWindow?.id ?? null);
  const winSeq = useRef(initialWindow ? 1 : 0);

  const writePageHistory = (target: WindowState | null, mode: "push" | "replace" = "push") => {
    const route = target?.kind === "page" && resolvePage(target.registryKey)
      ? consolePageRouteForWindow(target)
      : null;
    const historyState = route && target ? { ailaConsoleWindowId: target.id } : null;
    const nextUrl = formatConsolePageUrl(window.location, route);
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextUrl === currentUrl) {
      window.history.replaceState(historyState, "", nextUrl);
      return;
    }
    if (mode === "replace") {
      window.history.replaceState(historyState, "", nextUrl);
    } else {
      window.history.pushState(historyState, "", nextUrl);
    }
  };

  const pageWindows = windows.filter((w) => w.kind === "page" || w.kind === "overlay");
  const activePage = [...pageWindows].reverse().find((w) => !w.minimized) ?? null;
  const minimizedWindows = windows.filter((w) => w.minimized);

  const adv = mode === "advanced";
  const modDef = MODULES.find((m) => m.id === moduleId) ?? MODULES[0];
  const engineLabel = useMemo(() => {
    if (activePage) {
      return activePage.title;
    }
    if (adv) {
      return bound ? `${shortCaseId(moduleId, bound.id)} \u00b7 ${moduleId}` : `${modDef.id} \u00b7 ready`;
    }
    return "idle \u00b7 ready";
  }, [activePage, adv, bound, moduleId, modDef.id]);

  const nav: { label: string; on: boolean; onClick: () => void }[] = [
    { label: "console", on: !adv, onClick: () => setMode("basic") },
    { label: "workspace", on: adv, onClick: () => setMode("advanced") },
    { label: "docs", on: windows.some((w) => w.id === focusedId && w.registryKey === "platform:docs" && !w.minimized), onClick: () => openNamedPage("platform", "docs", "docs") },
  ];

  // Open any registered page (left-rail page / admin item) as a window. An
  // optional entity id binds the window to a selected row (e.g. a forensics
  // project detail), reusing the ModulePageProps.investigationId channel.
  //
  // A `section` may carry an in-page sub-intent past a colon (e.g.
  // "scan:<run_id>", "reports:<run_id>"). The registry key is derived from the
  // base slug (part before the colon) so the same registered renderer serves
  // both the base view and its sub-intents; the full section string is
  // handed through to the page so it can react to the intent.
  // Raise a page window, pushing whatever page is currently open onto the
  // history trail first (only when the target is a genuinely different page,
  // so an in-place section change never self-stacks). "back" walks this trail.
  const focused = windows.find((w) => w.id === focusedId) ?? null;

  // Raise a window to the top of the z-stack and give it keyboard focus.
  const focusWindow = (id: string) => {
    const target = windows.find((w) => w.id === id) ?? null;
    if (target?.kind === "page" || target?.kind === "overlay") writePageHistory(target);
    setWindows((cur) => {
      const w = cur.find((x) => x.id === id);
      return w ? [...cur.filter((x) => x.id !== id), w] : cur;
    });
    setFocusedId(id);
  };

  // Ctrl+Backquote cycles keyboard focus across open (non-minimized) windows in
  // z-order, wrapping from the front window back to the back one. Bare Ctrl only:
  // Shift/Alt/Meta variants fall through so the chord does not shadow other
  // shortcuts. ConsoleWindow's own shortcut handler early-returns on ctrlKey, so
  // this host-level cycle is the single owner of the chord (see the primitive's
  // header comment). With fewer than two open windows there is nothing to cycle,
  // so the event is left untouched.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || e.code !== "Backquote") return;
      const open = windows.filter((w) => !w.minimized);
      if (open.length < 2) return;
      e.preventDefault();
      const idx = open.findIndex((w) => w.id === focusedId);
      focusWindow(open[(idx + 1) % open.length].id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [windows, focusedId]);

  // Open a registered surface as a window. Re-opening the focused page surface
  // (same registry key + entity) updates it in place instead of stacking a
  // duplicate; anything else pushes a new window and focuses it.
  const openWindow = (spec: { kind: WindowKind; module: string; registryKey: string; title: string; section: string | null; investigationId: string | null }) => {
    if (
      focused &&
      (focused.kind === "page" || focused.kind === "overlay") &&
      !focused.minimized &&
      focused.registryKey === spec.registryKey &&
      (focused.investigationId ?? null) === spec.investigationId
    ) {
      // The existing surface does not remount, so the drawer's normal focus
      // return is still required.
      closeRail();
      const updated = { ...focused, title: spec.title, section: spec.section };
      writePageHistory(updated);
      setWindows(windows.map((w) => (w.id === focused.id ? updated : w)));
      return;
    }
    // A newly raised surface receives focus; do not send focus back to the
    // drawer's menu button as the compact rail closes underneath it.
    closeRail(false);
    const id = `w${(winSeq.current += 1)}`;
    const opened: WindowState = { id, minimized: false, fullscreen: false, ...spec };
    writePageHistory(opened);
    setWindows([...windows, opened]);
    setFocusedId(id);
  };

  const openNamedPage = (moduleKey: string, section: string, label: string, investigationId: string | null = null) => {
    const colon = section.indexOf(":");
    const baseSection = colon >= 0 ? section.slice(0, colon) : section;
    const key = `${moduleKey}:${baseSection}`;
    if (!resolvePage(key)) return;

    // Clean label: strip any duplicated `${moduleKey} · ` prefix from label
    const prefix = `${moduleKey} \u00b7 `;
    let cleanLabel = label;
    while (cleanLabel.startsWith(prefix)) {
      cleanLabel = cleanLabel.slice(prefix.length);
    }

    let title: string;
    if (investigationId && (cleanLabel === "x-ray" || cleanLabel.endsWith("\u00b7 x-ray"))) {
      title = `${moduleKey} \u00b7 ${shortCaseId(moduleKey, investigationId)} \u00b7 x-ray`;
    } else {
      title = `${moduleKey} \u00b7 ${cleanLabel}`;
    }

    openWindow({ kind: "page", module: moduleKey, registryKey: key, title, section, investigationId });
  };

  // First-run onboarding (#246): a god-tier admin whose platform has not yet
  // recorded onboarding_completed gets the wizard opened once per console mount.
  const isGodTierAdmin = user?.role === "admin" && !user?.team_id;
  const onboardingQ = usePlatformSchema(isGodTierAdmin);
  const onboardingOpened = useRef(false);
  useEffect(() => {
    if (onboardingOpened.current || onboardingQ.data?.onboardingCompleted !== false) return;
    onboardingOpened.current = true;
    openNamedPage("admin", "onboarding", "onboarding");
  }, [onboardingQ.data]);

  // Intake wizards live in the same windows[] stack as every other page, as
  // `overlay` windows keyed on "wizard:intake". Reusing WindowState means the
  // intake participates in the dock, z-order, and fullscreen chrome instead
  // of floating as a bespoke overlay outside the host.
  const openIntakeWindow = (module: string, targetId: string | null): void => {
    openWindow({
      kind: "overlay",
      module,
      registryKey: "wizard:intake",
      title: `${module} \u00b7 new investigation`,
      section: null,
      investigationId: targetId,
    });
  };

  // Registry-driven wizard opener. Intake wizards hit `openIntakeWindow`; page
  // wizards route through `openNamedPage`. Chat's picker and confirmed
  // wizard-bound operation handoffs both funnel through here so the console
  // never offers a wizard the registry doesn't back with a real surface.
  const openWizard = (wizardId: string, opts?: { targetId?: string }): void => {
    const w = resolveWizard(wizardId);
    if (!w) return;
    if (w.open.kind === "intake") {
      openIntakeWindow(w.module, opts?.targetId ?? null);
      return;
    }
    openNamedPage(w.open.moduleKey, w.open.section, w.label, null);
  };

  // LeftRail's "+" is module-aware: for vulnerability it raises the
  // platform-owned admin systems registry (there is no duplicate
  // IntakeWizard variant for that module); pentest raises its assessments
  // page, where target and assessment creation live, because IntakeWizard has
  // no pentest variant and would fall through to the VR wizard. Every other
  // module opens its IntakeWizard as an overlay window.
  const requestIntake = (opts?: { moduleId?: string; targetId?: string }): void => {
    const effectiveModule = opts?.moduleId ?? moduleId;
    const targetId = opts?.targetId ?? null;
    if (effectiveModule === "vulnerability") {
      // Systems registry is platform-owned (system-registry-platform.md
      // req 11): the vulnerability module's "+" jumps to the admin systems
      // page, where "+ register system" inside opens the create form.
      openNamedPage("admin", "systems", "admin \u00b7 systems");
      return;
    }
    if (effectiveModule === "pentest") {
      openNamedPage("pentest", "assessments", "assessments");
      return;
    }
    openIntakeWindow(effectiveModule, targetId);
  };

  // Opening a rail row binds it and raises the module's detail window. For
  // vr/malware that's the X-Ray; for forensics the row is a project, so we
  // route through the shared ForensicsProjectPage via the page registry.
  const openInvestigation = (inv: BoundInvestigation) => {
    setBound(inv);
    if (moduleId === "vr") {
      openWindow({ kind: "page", module: "vr", registryKey: "xray", title: `vr \u00b7 ${shortCaseId("vr", inv.id)} \u00b7 x-ray`, section: "overview", investigationId: inv.id });
    } else if (moduleId === "malware") {
      openWindow({ kind: "page", module: "malware", registryKey: "malware:xray", title: `malware \u00b7 ${shortCaseId("malware", inv.id)} \u00b7 x-ray`, section: "overview", investigationId: inv.id });
    } else if (moduleId === "forensics") {
      openNamedPage("forensics", "project", inv.title, inv.id);
    }
  };

  const closeWindow = (id: string) => {
    const remaining = windows.filter((w) => w.id !== id);
    const nextActive = [...remaining].reverse().find((w) => (w.kind === "page" || w.kind === "overlay") && !w.minimized) ?? null;
    writePageHistory(nextActive);
    setWindows(remaining);
    if (focusedId === id) {
      const next = [...remaining].reverse().find((w) => !w.minimized) ?? null;
      setFocusedId(next ? next.id : null);
      if (compactNav && !next) {
        window.requestAnimationFrame(() => menuButtonRef.current?.focus({ preventScroll: true }));
      }
    }
  };

  const setMinimized = (id: string, minimized: boolean) => {
    const updated = windows.map((w) => (w.id === id ? { ...w, minimized } : w));
    const nextActive = [...updated].reverse().find((w) => (w.kind === "page" || w.kind === "overlay") && !w.minimized) ?? null;
    writePageHistory(nextActive);
    setWindows(updated);
    if (minimized) {
      if (focusedId === id) {
        const next = [...windows].reverse().find((w) => w.id !== id && !w.minimized) ?? null;
        setFocusedId(next ? next.id : null);
        if (compactNav && !next) {
          window.requestAnimationFrame(() => menuButtonRef.current?.focus({ preventScroll: true }));
        }
      }
    } else {
      setFocusedId(id);
    }
  };

  const toggleFullscreen = (id: string) => setWindows(windows.map((w) => (w.id === id ? { ...w, fullscreen: !w.fullscreen } : w)));
  const updateSection = (id: string, section: string) => {
    const updated = windows.map((w) => (w.id === id ? { ...w, section } : w));
    const nextActive = [...updated].reverse().find((w) => (w.kind === "page" || w.kind === "overlay") && !w.minimized) ?? null;
    writePageHistory(nextActive);
    setWindows(updated);
  };

  useEffect(() => {
    const onPopState = () => {
      const parsed = parseConsolePageRoute(window.location);
      const route = parsed && resolvePage(parsed.registryKey) ? parsed : null;
      if (!route) {
        setWindows((current) => current.map((w) => (
          (w.kind === "page" || w.kind === "overlay") && !w.minimized ? { ...w, minimized: true } : w
        )));
        setFocusedId(null);
        return;
      }

      const historyState = window.history.state as { ailaConsoleWindowId?: unknown } | null;
      const historyWindowId = typeof historyState?.ailaConsoleWindowId === "string"
        ? historyState.ailaConsoleWindowId
        : null;
      const match = windows.find((w) => w.kind === "page" && w.id === historyWindowId)
        ?? [...windows].reverse().find((w) => (
          w.kind === "page" && sameConsolePageRoute(consolePageRouteForWindow(w), route)
        ))
        ?? [...windows].reverse().find((w) => (
          w.kind === "page"
          && w.module === route.module
          && w.registryKey === route.registryKey
          && w.investigationId === route.investigationId
        ));
      const id = match?.id ?? `w${(winSeq.current += 1)}`;
      const restored = match
        ? { ...match, ...route, minimized: false }
        : createPageWindow(route, id);
      if (!restored) return;
      setWindows([...windows.filter((w) => w.id !== id), restored]);
      setFocusedId(id);
      setModuleId(route.module);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [windows]);

  // Event handlers choose when to push. This effect only canonicalizes the
  // current entry after React state settles, including initial restoration and
  // browser-driven navigation, without adding a duplicate history entry.
  useEffect(() => {
    writePageHistory(activePage, "replace");
  }, [activePage]);

  // A drill window (or full viewport when fullscreen). Intake-wizard windows
  // are hosted inline (wrapped in <ConsoleWindow> so they share the dock /
  // z-order / fullscreen chrome); every other key resolves through the page
  // registry, where the page returns its own <ConsoleWindow>.
  const renderPage = (w: WindowState) => {
    if (w.registryKey === "wizard:intake") {
      return (
        <ConsoleWindow
          id={w.id}
          title={w.title}
          kind="overlay"
          isFocused={focusedId === w.id}
          isFullscreen={w.fullscreen}
          isMinimized={w.minimized}
          onFocus={() => focusWindow(w.id)}
          onClose={() => closeWindow(w.id)}
          onMinimize={() => setMinimized(w.id, true)}
          onToggleFullscreen={() => toggleFullscreen(w.id)}
        >
          <Suspense
            fallback={(
              <div className="async-overlay-loading" role="status">
                loading intake…
              </div>
            )}
          >
            <IntakeWizard
              moduleId={w.module}
              prefill={{ targetId: w.investigationId ?? undefined }}
              onBind={(inv) => {
                closeWindow(w.id);
                openInvestigation(inv);
              }}
              onRequestUpload={() => {
                closeWindow(w.id);
                openNamedPage(w.module, "new-target", "upload target");
              }}
            />
          </Suspense>
        </ConsoleWindow>
      );
    }
    const entry = resolvePage(w.registryKey);
    const shared: ModulePageProps = {
      section: w.section,
      investigationId: w.investigationId,
      windowId: w.id,
      title: w.title,
      isFocused: focusedId === w.id,
      onFocus: () => focusWindow(w.id),
      onBack: () => closeWindow(w.id),
      onMinimize: () => setMinimized(w.id, true),
      onNavigate: (section: string) => updateSection(w.id, section),
      isFullscreen: w.fullscreen,
      onToggleFullscreen: () => toggleFullscreen(w.id),
      onOpenPage: (m: string, s: string, l: string, invId?: string | null) => openNamedPage(m, s, l, invId ?? null),
      onOpenIntake: requestIntake,
    };
    if (!entry) {
      return (
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-faint)", fontFamily: "var(--font-mono)", fontSize: 12 }}>
          page not available: {w.registryKey}
        </div>
      );
    }
    return entry.render(shared);
  };

  return (
    <div className="shell-root">
      {/* menu bar */}
      <Header className="shell-topbar" aria-label="AILA console">
        <HeaderMenuButton
          ref={menuButtonRef}
          className={`shell-menu-button${railModal ? " is-active" : ""}`}
          aria-label={railModal ? "Close navigation" : "Open navigation"}
          aria-expanded={railModal}
          aria-controls="console-navigation"
          isActive={railModal}
          isCollapsible
          renderMenuIcon={<Menu size={20} />}
          renderCloseIcon={<Close size={20} />}
          onClick={() => {
            if (railModal) {
              closeRail();
            } else {
              railReturnFocus.current = true;
              setRailOpen(true);
            }
          }}
        />
        <HeaderName as="div" prefix="" className="shell-brand">
          <img src="/aila-monogram.svg" alt="" />
          <span>AILA</span>
        </HeaderName>
        <HeaderNavigation className="shell-nav" aria-label="Primary navigation">
          {nav.map((item) => (
            <HeaderMenuItem
              key={item.label}
              as="button"
              type="button"
              className={`shell-nav-item${item.on ? " is-active" : ""}`}
              aria-pressed={item.on}
              aria-current={item.on ? "page" : undefined}
              onClick={item.onClick}
            >
              {item.label}
            </HeaderMenuItem>
          ))}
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
          <NotificationsCenter />
          <div className="shell-context" title={engineLabel}>
            <span
              aria-hidden="true"
              className={`status-icon ${activePage || adv ? "tone-ok" : "tone-muted"}`}
            />
            <span>{engineLabel}</span>
          </div>
          <div className="shell-clock">
            <ShellClock />
          </div>
        </HeaderGlobalBar>
      </Header>

      {/* body */}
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
        {adv || compactNav ? (
          <aside
            ref={railRef}
            id="console-navigation"
            className={`shell-rail${railModal ? " is-open" : ""}`}
            role={railModal ? "dialog" : undefined}
            aria-label="Console navigation"
            aria-modal={railModal ? true : undefined}
            aria-hidden={compactNav ? !railOpen : undefined}
            inert={compactNav && !railOpen ? true : undefined}
            tabIndex={railModal ? -1 : undefined}
          >
            {adv || railOpen ? (
              <LeftRail
                moduleId={moduleId}
                activeRegistryKey={activePage?.registryKey ?? null}
                onSelectModule={(m) => {
                  setModuleId(m);
                  setBound(null);
                  closeRail();
                }}
                bound={bound}
                onBind={(inv) => {
                  if (inv) {
                    openInvestigation(inv);
                  } else {
                    setBound(null);
                    closeRail();
                  }
                }}
                pagesOpen={pagesOpen}
                onTogglePages={() => setPagesOpen((v) => !v)}
                adminOpen={adminOpen}
                onToggleAdmin={() => setAdminOpen((v) => !v)}
                onOpenIntake={requestIntake}
                onOpenSettings={() => {
                  closeRail(false);
                  setSettingsOpen(true);
                }}
                onOpenPage={openNamedPage}
              />
            ) : null}
          </aside>
        ) : null}

        <section className="shell-workspace" aria-label="Console workspace">
          {settingsOpen ? (
            <Suspense
              fallback={(
                <div className="async-overlay-loading async-overlay-loading--fixed" role="status">
                  loading settings…
                </div>
              )}
            >
              <SettingsOverlay
                user={user}
                invokerRef={compactNav ? menuButtonRef : undefined}
                onClose={() => setSettingsOpen(false)}
                onOpenPage={(mod, page, title) => openNamedPage(mod, page, title ?? page)}
              />
            </Suspense>
          ) : null}
          {!activePage ? (
            <ChatConsole
              mode={mode}
              moduleId={moduleId}
              investigationId={bound?.id ?? null}
              investigationTitle={bound?.title ?? null}
              onToggleMode={() => setMode(adv ? "basic" : "advanced")}
              onOpenIntake={requestIntake}
              onOpenWizard={openWizard}
              onOpenXray={bound ? () => openInvestigation(bound) : undefined}
              dockOpen={minimizedWindows.length > 0}
            />
          ) : null}
          {!activePage ? (
            <WidgetHost
              moduleId={moduleId}
              boundId={bound?.id ?? null}
              adv={adv}
              onOpenPage={openNamedPage}
              onUnbind={() => setBound(null)}
            />
          ) : null}

          {/* Module page opens as a contained inner window inside the center
              column -- the menu bar and left rail stay visible around it (the
              mock's embedded look). The page's own root is position:absolute;
              inset:0 and paints over the themed surface. No top nav. */}
          {activePage ? renderPage(activePage) : null}
          {minimizedWindows.length > 0 ? (
            <div className="shell-dock">
              <span className="shell-dock__label">minimized</span>
              {minimizedWindows.map((w) => (
                <div key={w.id} className="shell-dock__item">
                  <span className="shell-dock__indicator" aria-hidden="true" />
                  <Button
                    type="button"
                    kind="ghost"
                    size="sm"
                    renderIcon={Popup}
                    onClick={() => setMinimized(w.id, false)}
                    title="restore"
                    aria-label={`restore ${w.title}`}
                    className="shell-dock__restore"
                  >
                    <span className="shell-dock__restore-label">{w.title}</span>
                  </Button>
                  <IconButton
                    type="button"
                    kind="ghost"
                    size="sm"
                    onClick={() => closeWindow(w.id)}
                    title="close"
                    label={`close ${w.title}`}
                    aria-label={`close ${w.title}`}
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

      {/* status bar */}
      <footer className="shell-statusbar">
        <span className={adv ? "shell-statusbar__mode is-advanced" : "shell-statusbar__mode is-basic"}>
          {adv ? "advanced" : "basic"}
        </span>
        <div className="shell-statusbar__spacer" />
        {roiBadge}
        <div className="shell-statusbar__host">
          <span>aila.sh</span>
        </div>
      </footer>
      <Suspense fallback={null}>
        <CommandPalette onNavigate={(moduleKey, section, label) => openNamedPage(moduleKey, section, label)} />
      </Suspense>
      <ToastViewport />
    </div>
  );
}
