import { useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "./api/auth";
import { useCostRoi } from "./api/cost";
import { LiveEventsProvider } from "./api/liveEvents";
import { usePlatformSchema } from "./api/onboarding";
import type { BoundInvestigation, ModulePageProps } from "./console/contract";
import type { WindowKind, WindowState } from "./console/window";
import { shortCaseId } from "./console/ids";
import IntakeWizard from "./console/IntakeWizard";
import LeftRail from "./console/LeftRail";
import Login from "./console/Login";
import { MODULES } from "./console/nav";
import NotificationsCenter from "./console/NotificationsCenter";
import { resolvePage } from "./console/pages/registry";
import SettingsOverlay from "./console/SettingsOverlay";
import { ToastViewport } from "./console/toast";
import ChatConsole from "./console/ChatConsole";
import CommandPalette from "./console/CommandPalette";
import WidgetHost from "./console/widgets/WidgetHost";
import { ConsoleWindow } from "./console/window";
import { isEditableTarget, useModalFocus } from "./console/window/useModalFocus";
import { resolveWizard } from "./console/wizards";

// Faithful port of the `AILA Console` design page. Two modes: basic (console
// tab -- general assistant, rail collapsed) and advanced (workspace tab -- full
// left rail + bound investigation). The right rail is display:none in the mock;
// module pages / x-ray open as an overlay in the center column. All data is live.

const pad = (n: number): string => (n < 10 ? "0" : "") + n;

export default function App() {
  const status = useAuth((s) => s.status);
  if (status !== "authed") {
    return <Login />;
  }
  return (
    <LiveEventsProvider>
      <Console />
    </LiveEventsProvider>
  );
}

function Console() {
  const user = useAuth((s) => s.user);

  // Status-bar ROI badge (#212): last full month of LLM cost vs the
  // human-equivalent baseline. Hidden until a run exists for the window.
  const roiQ = useCostRoi(1);
  const roiBadge =
    roiQ.data && roiQ.data.run_count > 0 ? (
      <span className="shell-roi">
        <span>ROI</span>
        <span style={{ color: "var(--status-ok)", fontWeight: 700 }}>
          {roiQ.data.roi_percentage >= 0 ? "+" : ""}
          {roiQ.data.roi_percentage.toFixed(0)}%
        </span>
        <span>{roiQ.data.run_count} run{roiQ.data.run_count === 1 ? "" : "s"}</span>
        <span>${roiQ.data.llm_cost_usd.toFixed(2)}</span>
      </span>
    ) : null;

  const [mode, setMode] = useState<"basic" | "advanced">("advanced");
  const [moduleId, setModuleId] = useState("vr");
  const [bound, setBound] = useState<BoundInvestigation | null>(null);
  const [pagesOpen, setPagesOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [narrowShell, setNarrowShell] = useState(() => window.matchMedia("(max-width: 899px)").matches);
  const mainRef = useRef<HTMLElement>(null);
  const navigationCloseRef = useRef<HTMLButtonElement>(null);
  const navigationDialogRef = useModalFocus<HTMLDivElement>(
    narrowShell && navigationOpen,
    () => setNavigationOpen(false),
    { initialFocus: navigationCloseRef },
  );

  useEffect(() => {
    const query = window.matchMedia("(max-width: 899px)");
    const update = () => {
      setNarrowShell(query.matches);
      if (!query.matches) setNavigationOpen(false);
    };
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  const focusMain = () => {
    window.requestAnimationFrame(() => mainRef.current?.focus());
  };
  // Multi-window host: an ordered back-to-front stack plus the focused id.
  // `page`/`overlay` surfaces form the center-column drill stack (only the top
  // non-minimized one renders); `floater` surfaces (added by later reqs) render
  // concurrently. Closing a window falls back to the previously focused one.
  const [windows, setWindows] = useState<WindowState[]>([]);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const winSeq = useRef(0);
  const windowOpeners = useRef(new Map<string, { element: HTMLElement; id: string; ariaLabel: string | null }>());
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
    { label: "Console", on: !adv, onClick: () => setMode("basic") },
    { label: "Workspace", on: adv, onClick: () => setMode("advanced") },
    { label: "Docs", on: windows.some((w) => w.id === focusedId && w.registryKey === "platform:docs" && !w.minimized), onClick: () => openNamedPage("platform", "docs", "docs") },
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
      if (isEditableTarget(e.target)) return;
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
      setWindows(windows.map((w) => (w.id === focused.id ? { ...w, title: spec.title, section: spec.section } : w)));
      return;
    }
    const id = `w${(winSeq.current += 1)}`;
    const opener = document.activeElement;
    if (opener instanceof HTMLElement) {
      windowOpeners.current.set(id, { element: opener, id: opener.id, ariaLabel: opener.getAttribute("aria-label") });
    }
    setWindows([...windows, { id, minimized: false, fullscreen: false, ...spec }]);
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
      title = `${moduleKey}: ${shortCaseId(moduleKey, investigationId)} x-ray`;
    } else {
      title = `${moduleKey}: ${cleanLabel}`;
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
  // wizards route through `openNamedPage`. Chat's picker + dante's open_wizard
  // action both funnel through here so the console never offers a wizard the
  // registry doesn't back with a real surface.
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
  // IntakeWizard variant for that module). Every other module opens its
  // IntakeWizard as an overlay window.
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
    openIntakeWindow(effectiveModule, targetId);
  };

  // Opening a rail row binds it and raises the module's detail window. For
  // vr/malware that's the X-Ray; for forensics the row is a project, so we
  // route through the shared ForensicsProjectPage via the page registry.
  const openInvestigation = (inv: BoundInvestigation) => {
    setBound(inv);
    if (moduleId === "vr") {
      openWindow({ kind: "page", module: "vr", registryKey: "xray", title: `vr: ${shortCaseId("vr", inv.id)} x-ray`, section: "overview", investigationId: inv.id });
    } else if (moduleId === "malware") {
      openWindow({ kind: "page", module: "malware", registryKey: "malware:xray", title: `malware: ${shortCaseId("malware", inv.id)} x-ray`, section: "overview", investigationId: inv.id });
    } else if (moduleId === "forensics") {
      openNamedPage("forensics", "project", inv.title, inv.id);
    }
  };

  const closeWindow = (id: string) => {
    const opener = windowOpeners.current.get(id);
    windowOpeners.current.delete(id);
    const remaining = windows.filter((w) => w.id !== id);
    setWindows(remaining);
    if (focusedId === id) {
      const next = [...remaining].reverse().find((w) => !w.minimized) ?? null;
      setFocusedId(next ? next.id : null);
    }
    window.requestAnimationFrame(() => {
      let target = opener?.element.isConnected ? opener.element : null;
      if (!target && opener?.id) target = document.getElementById(opener.id);
      if (!target && opener?.ariaLabel) {
        target = Array.from(mainRef.current?.querySelectorAll<HTMLElement>("[aria-label]") ?? [])
          .find((element) => element.getAttribute("aria-label") === opener.ariaLabel) ?? null;
      }
      (target ?? mainRef.current)?.focus();
    });
  };

  const setMinimized = (id: string, minimized: boolean) => {
    setWindows(windows.map((w) => (w.id === id ? { ...w, minimized } : w)));
    if (minimized) {
      if (focusedId === id) {
        const next = [...windows].reverse().find((w) => w.id !== id && !w.minimized) ?? null;
        setFocusedId(next ? next.id : null);
      }
    } else {
      setFocusedId(id);
    }
  };

  const toggleFullscreen = (id: string) => setWindows(windows.map((w) => (w.id === id ? { ...w, fullscreen: !w.fullscreen } : w)));
  const updateSection = (id: string, section: string) => setWindows(windows.map((w) => (w.id === id ? { ...w, section } : w)));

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
    };
    if (!entry) {
      return (
        <div className="notifications-message" role="alert">
          Page not available: <code>{w.registryKey}</code>
        </div>
      );
    }
    return entry.render(shared);
  };

  const renderNavigationRail = (mobile: boolean) => (
    <LeftRail
      moduleId={moduleId}
      onSelectModule={(selectedModule) => {
        setModuleId(selectedModule);
        setBound(null);
        setNavigationOpen(false);
        if (mobile) focusMain();
      }}
      bound={bound}
      onBind={(investigation) => {
        if (investigation) {
          openInvestigation(investigation);
        } else {
          setBound(null);
        }
        setNavigationOpen(false);
        if (mobile) focusMain();
      }}
      pagesOpen={pagesOpen}
      onTogglePages={() => setPagesOpen((value) => !value)}
      adminOpen={adminOpen}
      onToggleAdmin={() => setAdminOpen((value) => !value)}
      onOpenIntake={(options) => {
        setNavigationOpen(false);
        requestIntake(options);
      }}
      onOpenSettings={() => {
        setNavigationOpen(false);
        setSettingsOpen(true);
      }}
      onOpenPage={(moduleKey, section, label) => {
        setNavigationOpen(false);
        openNamedPage(moduleKey, section, label);
        if (mobile) focusMain();
      }}
    />
  );

  return (
    <div className="console-shell">
      <a className="skip-link" href="#console-content">Skip to main content</a>
      <div className="console-scanlines" aria-hidden="true" />
      <div className="console-glow" aria-hidden="true" />

      <header className="shell-topbar">
        {adv ? (
          <button
            className="shell-nav-open"
            type="button"
            aria-label="Open navigation"
            aria-expanded={navigationOpen}
            aria-controls={navigationOpen ? "workspace-navigation" : undefined}
            onClick={() => setNavigationOpen(true)}
          >
            <span aria-hidden="true">☰</span>
            Open navigation
          </button>
        ) : null}
        <div className="shell-brand">
          <img src="/aila-monogram.svg" alt="" />
          <span className="shell-brand-name">AILA</span>
        </div>
        <nav className="shell-mode-nav" aria-label="Console mode">
          {nav.map((item) => (
            <button
              key={item.label}
              className="shell-mode-button"
              type="button"
              aria-current={item.on ? "page" : undefined}
              onClick={item.onClick}
            >
              {item.label}
            </button>
          ))}
        </nav>
        {activePage ? (
          <button className="shell-back-button" type="button" onClick={() => closeWindow(activePage.id)}>
            ‹ Back
          </button>
        ) : null}
        <div className="shell-topbar-spacer" />
        <NotificationsCenter />
        <div className="shell-engine" role="status" aria-label="Current context">
          <span className={`shell-status-dot${activePage || adv ? " shell-status-dot--active" : ""}`} aria-hidden="true" />
          <span className="shell-engine-text">{engineLabel}</span>
        </div>
        <time className="shell-clock" dateTime={clock}>{clock}</time>
      </header>

      <div className="shell-body">
        {!narrowShell && adv ? <div className="shell-rail">{renderNavigationRail(false)}</div> : null}

        <main className="shell-content" id="console-content" ref={mainRef} tabIndex={-1}>
          {settingsOpen ? (
            <SettingsOverlay
              user={user}
              onClose={() => setSettingsOpen(false)}
              onOpenPage={(moduleKey, page, title) => openNamedPage(moduleKey, page, title ?? page)}
            />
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
          {activePage ? renderPage(activePage) : null}

          {minimizedWindows.length > 0 ? (
            <div className="window-dock" role="region" aria-label="Minimized windows">
              <span className="window-dock-label">Minimized</span>
              {minimizedWindows.map((windowState) => (
                <div className="window-dock-item" key={windowState.id}>
                  <button
                    className="window-dock-restore"
                    type="button"
                    aria-label={`Restore ${windowState.title}`}
                    onClick={() => setMinimized(windowState.id, false)}
                  >
                    {windowState.title}
                  </button>
                  <button
                    className="window-dock-close"
                    type="button"
                    aria-label={`Close ${windowState.title}`}
                    onClick={() => closeWindow(windowState.id)}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          ) : null}
        </main>
      </div>

      {narrowShell && navigationOpen ? (
        <>
          <div className="shell-nav-backdrop" aria-hidden="true" onMouseDown={() => setNavigationOpen(false)} />
          <div
            className="shell-nav-drawer"
            id="workspace-navigation"
            ref={navigationDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="workspace-navigation-title"
            tabIndex={-1}
          >
            <div className="shell-nav-drawer-header">
              <h2 id="workspace-navigation-title">Workspace navigation</h2>
              <button ref={navigationCloseRef} className="dialog-close" type="button" onClick={() => setNavigationOpen(false)}>
                Close navigation
              </button>
            </div>
            <div className="shell-nav-drawer-body">{renderNavigationRail(true)}</div>
          </div>
        </>
      ) : null}

      <footer className="shell-statusbar">
        <span className={`shell-statusbar-mode${adv ? "" : " shell-statusbar-mode--basic"}`}>
          {adv ? "Advanced" : "Basic"}
        </span>
        <div className="shell-statusbar-spacer" />
        {roiBadge}
        <span className="shell-statusbar-link">aila.sh</span>
      </footer>
      <CommandPalette
        onOpen={() => setNavigationOpen(false)}
        onNavigate={(moduleKey, section, label) => openNamedPage(moduleKey, section, label)}
      />
      <ToastViewport />
    </div>
  );
}

