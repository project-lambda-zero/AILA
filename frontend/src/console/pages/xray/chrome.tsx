import type { Dispatch, JSX, MouseEvent as ReactMouseEvent, ReactNode, SetStateAction } from "react";

import { css } from "../../css";
import { OVERVIEW_DRAWERS, VIEWS, type OverviewDrawer, type XRayView } from "./layout";
import { H } from "./theme";
import type { XRayShell } from "./useXRayShell";

// Turns-header operator control button.
export function CtlButton({ label, onClick, enabled }: { label: string; onClick: () => void; enabled: boolean }): JSX.Element {
  return (
    <button
      type="button"
      onClick={enabled ? onClick : undefined}
      disabled={!enabled}
      className="xray-control-button"
    >
      {label}
    </button>
  );
}

type RunStatusTone = "active" | "success" | "info" | "warn" | "muted" | "err";

const RUN_STATUS_PRESENTATION: Record<string, { tone: RunStatusTone; icon: string }> = {
  running: { tone: "active", icon: "\u25b6" },
  active: { tone: "active", icon: "\u25b6" },
  created: { tone: "info", icon: "i" },
  queued: { tone: "info", icon: "i" },
  waiting: { tone: "info", icon: "i" },
  paused: { tone: "warn", icon: "!" },
  stalled: { tone: "warn", icon: "!" },
  pending: { tone: "warn", icon: "!" },
  completed: { tone: "success", icon: "\u2713" },
  done: { tone: "success", icon: "\u2713" },
  success: { tone: "success", icon: "\u2713" },
  succeeded: { tone: "success", icon: "\u2713" },
  failed: { tone: "err", icon: "\u00d7" },
  error: { tone: "err", icon: "\u00d7" },
  crashed: { tone: "err", icon: "\u00d7" },
  abandoned: { tone: "muted", icon: "\u2013" },
};

const UNKNOWN_RUN_STATUS = { tone: "muted", icon: "\u2013" } as const;

// Window footer: run status, the five layout tabs and the focus / zoom / pin
// readout; `children` render after the flexible spacer. The badge derives its
// color and icon from the actual lifecycle status; `inactive` only retains the
// existing loaded/unknown grouping exposed by `data-status-tone`.
export function StatusStrip({
  status,
  inactive = false,
  view,
  onNavigate,
  shell,
  children,
}: {
  status: string | undefined;
  inactive?: boolean;
  view: XRayView;
  onNavigate: (section: string) => void;
  shell: XRayShell;
  children: ReactNode;
}): JSX.Element {
  const { focus, zoom, pinned } = shell;
  const statusLabel = status?.trim() || "unknown";
  const presentation = RUN_STATUS_PRESENTATION[statusLabel.toLowerCase()] ?? UNKNOWN_RUN_STATUS;
  return (
    <>
      <span
        className="xray-run-status"
        data-status-tone={inactive ? "inactive" : "active"}
        data-status-state={presentation.tone}
      >
        <span className="xray-run-status-icon" aria-hidden="true">{presentation.icon}</span>
        {statusLabel}
      </span>
      {VIEWS.map(([id, label], i) => {
        const on = id === view;
        return (
          <button
            key={id}
            type="button"
            aria-pressed={on}
            onClick={() => onNavigate(id)}
            className="xray-status-tab"
            style={css(`display:flex;align-items:center;min-height:var(--control-h);padding:0 var(--space-3);background:${on ? "color-mix(in srgb,var(--accent-interactive) 16%,transparent)" : "transparent"};color:${on ? "var(--accent-interactive)" : "var(--text-faint)"};border:0;border-right:1px solid var(--border-soft);font-family:var(--font-mono);font-size:12px;letter-spacing:0.1em;text-transform:uppercase;cursor:pointer;`)}
          >{i + 1} {label}</button>
        );
      })}
      <span style={{ display: "flex", alignItems: "center", padding: "0 var(--space-3)", color: "var(--accent-interactive)", letterSpacing: "0.1em" }}>focus {focus}{zoom ? " \u00b7 zoom" : ""}{pinned.length ? ` \u00b7 pin ${pinned.join("+")}` : ""}</span>
      <span style={{ flex: 1 }} />
      {children}
    </>
  );
}

// The overview layout's collapsible drawer columns. A drawer opens on hover,
// when pane focus lands on it (hjkl), or when it is pinned (P / the pin
// button). Focus rings it in accent, a pin rings it in signal -- mirroring the
// mock's foc / pin outlines.
export function OverviewDrawers({
  shell,
  openDrawer,
  setOpenDrawer,
  renderBody,
}: {
  shell: XRayShell;
  openDrawer: string | null;
  setOpenDrawer: Dispatch<SetStateAction<string | null>>;
  renderBody: (id: OverviewDrawer) => ReactNode;
}): JSX.Element {
  const { focus, setFocus, pinned, setPinned } = shell;
  return (
    <>
      {OVERVIEW_DRAWERS.map((id) => {
        const drawerFocused = focus === id;
        const drawerPinned = pinned.includes(id);
        const open = openDrawer === id || drawerFocused || drawerPinned;
        const ring = drawerFocused ? "var(--accent-interactive)" : drawerPinned ? H.sig : open ? "var(--border)" : "var(--border-soft)";
        const glow = drawerFocused
          ? "box-shadow:0 0 0 1px color-mix(in srgb,var(--accent-interactive) 30%,transparent),0 0 20px color-mix(in srgb,var(--accent-interactive) 12%,transparent);"
          : drawerPinned
            ? `box-shadow:0 0 0 1px color-mix(in srgb,${H.sig} 34%,transparent);`
            : "";
        const togglePin = (e: ReactMouseEvent): void => {
          e.stopPropagation();
          setPinned((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id].slice(-2)));
        };
        return (
          <div
            key={id}
            onMouseEnter={() => setOpenDrawer(id)}
            onMouseLeave={() => setOpenDrawer((cur) => (cur === id ? null : cur))}
            onClick={() => { setOpenDrawer(id); setFocus(id); }}
            style={css(
              `flex:${open ? "0 0 320px" : "0 0 30px"};min-width:0;display:flex;flex-direction:column;border:1px solid ${ring};border-radius:3px;background:color-mix(in srgb,var(--surface-card) 84%,transparent);overflow:hidden;cursor:pointer;transition:flex-basis 220ms cubic-bezier(0.22,1,0.36,1);${glow}`,
            )}
          >
            {open ? (
              <>
                <div style={css("flex:0 0 auto;display:flex;align-items:center;gap:var(--space-2);padding:var(--space-2) var(--space-3);background:var(--surface-chrome);border-bottom:1px solid var(--border);")}>
                  <span style={css(`width:6px;height:6px;background:${drawerFocused ? "var(--accent-interactive)" : drawerPinned ? H.sig : "var(--accent-interactive)"};box-shadow:0 0 6px var(--accent-interactive);flex:0 0 auto;`)} />
                  <span style={css("font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:var(--text-primary);")}>{id}</span>
                  <span style={css("flex:1;")} />
                  <button
                    type="button"
                    onClick={togglePin}
                    title={drawerPinned ? "unpin (P)" : "pin (P)"}
                    aria-pressed={drawerPinned}
                    className="xray-control-button"
                    style={css(`flex:0 0 auto;border-color:${drawerPinned ? H.sig : "var(--border-soft)"};color:${drawerPinned ? H.sig : "var(--text-faint)"};`)}
                  >
                    {drawerPinned ? "pinned" : "pin"}
                  </button>
                </div>
                <div style={css("flex:1;min-height:0;overflow:auto;")}>{renderBody(id)}</div>
              </>
            ) : (
              <div style={css("flex:1;min-width:0;display:flex;align-items:center;justify-content:flex-start;gap:var(--space-2);writing-mode:vertical-rl;text-orientation:mixed;padding:var(--space-2) 0;font-size:12px;letter-spacing:0.16em;text-transform:uppercase;white-space:nowrap;overflow:hidden;background:var(--surface-chrome);color:var(--text-muted);")}>
                <span style={css("width:6px;height:6px;background:var(--accent-interactive);flex:0 0 auto;")} />
                {id}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
