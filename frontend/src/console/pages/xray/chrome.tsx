import { useId, type Dispatch, type JSX, type ReactNode, type SetStateAction } from "react";

import { css } from "../../css";
import { Tabs } from "../../ui/Tabs";
import { OVERVIEW_DRAWERS, VIEWS, type OverviewDrawer, type XRayView } from "./layout";
import type { XRayShell } from "./useXRayShell";

// Turns-header operator control button.
export function CtlButton({ label, onClick, enabled }: { label: string; onClick: () => void; enabled: boolean }): JSX.Element {
  return (
    <button
      type="button"
      onClick={enabled ? onClick : undefined}
      disabled={!enabled}
      style={css(
        `flex:0 0 auto;min-height:32px;padding:4px 12px;border:1px solid var(--border-soft);border-radius:3px;background:transparent;color:var(--text-muted);font-family:var(--font-sans,system-ui,sans-serif);font-size:14px;line-height:1.4;cursor:${enabled ? "pointer" : "not-allowed"};${enabled ? "" : "opacity:0.55;"}`,
      )}
    >
      {label}
    </button>
  );
}

// Persistent record identity and the next valid run action remain visible
// above every peer view.
export function RecordContext({
  target,
  caseId,
  status,
  confidence,
  branchCount,
  recordCount,
  recordLabel,
  isPaused,
  pauseEnabled,
  onPauseResume,
}: {
  target: string;
  caseId: string;
  status: string | undefined;
  confidence?: string | null;
  branchCount: number;
  recordCount: number;
  recordLabel: string;
  isPaused: boolean;
  pauseEnabled: boolean;
  onPauseResume: () => void;
}): JSX.Element {
  return (
    <header className="xray-record-context" aria-label="Investigation record">
      <div className="xray-record-identity">
        <h2 className="xray-record-title">{target}</h2>
        <span className="xray-record-id">{caseId}</span>
      </div>
      <dl className="xray-record-facts">
        <div className="xray-record-fact"><dt>Status</dt><dd>{status ?? "Unknown"}</dd></div>
        {confidence ? <div className="xray-record-fact"><dt>Confidence</dt><dd>{confidence}</dd></div> : null}
        <div className="xray-record-fact"><dt>Branches</dt><dd>{branchCount}</dd></div>
        <div className="xray-record-fact"><dt>{recordLabel}</dt><dd>{recordCount}</dd></div>
      </dl>
      <CtlButton label={isPaused ? "Resume" : "Pause"} onClick={onPauseResume} enabled={pauseEnabled} />
    </header>
  );
}

// The five mutually exclusive investigation views use the canonical APG tabs
// contract. Existing number-key navigation remains in useXRayShell.
export function ViewTabs({
  idPrefix,
  view,
  onNavigate,
  children,
}: {
  idPrefix: string;
  view: XRayView;
  onNavigate: (section: string) => void;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="xray-view-tabs">
      <Tabs
        idPrefix={idPrefix}
        items={VIEWS.map(([id, label]) => ({ id, label: label.charAt(0).toUpperCase() + label.slice(1) }))}
        activeId={view}
        onChange={onNavigate}
        ariaLabel="Investigation views"
        activation="automatic"
      >
        {children}
      </Tabs>
    </div>
  );
}

// Window footer: run state and the current focus/zoom/pin readout. View
// navigation lives in ViewTabs so tab semantics never share the footer status.
export function StatusStrip({
  status,
  shell,
  children,
}: {
  status: string | undefined;
  shell: XRayShell;
  children: ReactNode;
}): JSX.Element {
  const { focus, zoom, pinned } = shell;
  return (
    <>
      <span className="xray-status-state" data-state={(status ?? "unknown").toLowerCase()}>{status ?? "Unknown"}</span>
      <span className="xray-status-meta xray-status-group">
        <span>Focus {focus}</span>
        {zoom ? <span>Zoom</span> : null}
        {pinned.length ? <span>Pin {pinned.join(" + ")}</span> : null}
      </span>
      <span className="xray-status-spacer" />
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
  const idPrefix = useId();
  return (
    <div className="xray-drawers" role="group" aria-label="Investigation overview drawers">
      {OVERVIEW_DRAWERS.map((id) => {
        const drawerFocused = focus === id;
        const drawerPinned = pinned.includes(id);
        const open = openDrawer === id || drawerFocused || drawerPinned;
        const bodyId = `${idPrefix}-${id}-body`;
        const toggleId = `${idPrefix}-${id}-toggle`;
        const label = id.charAt(0).toUpperCase() + id.slice(1);
        const toggleDrawer = (): void => {
          if (open) {
            setOpenDrawer((current) => (current === id ? null : current));
            if (drawerPinned) setPinned((current) => current.filter((value) => value !== id));
            if (drawerFocused) setFocus("transcript");
          } else {
            setOpenDrawer(id);
            setFocus(id);
          }
        };
        return (
          <section
            key={id}
            className={`xray-drawer${drawerFocused ? " xray-drawer-focused" : ""}${drawerPinned ? " xray-drawer-pinned" : ""}`}
            aria-label={`${label} drawer`}
            onMouseEnter={() => setOpenDrawer(id)}
            onMouseLeave={() => setOpenDrawer((current) => (current === id ? null : current))}
            onFocusCapture={() => setFocus(id)}
          >
            <div className="xray-drawer-header">
              <button
                id={toggleId}
                type="button"
                className="xray-drawer-toggle"
                aria-expanded={open}
                aria-controls={bodyId}
                onFocus={() => setFocus(id)}
                onClick={toggleDrawer}
              >
                <span aria-hidden="true">{open ? "▾" : "▸"}</span>
                <span>{label}</span>
              </button>
              <button
                type="button"
                className="xray-drawer-pin"
                aria-label={drawerPinned ? `Unpin ${label} drawer` : `Pin ${label} drawer`}
                aria-pressed={drawerPinned}
                title={drawerPinned ? "Unpin (P)" : "Pin (P)"}
                onClick={() => setPinned((current) => (current.includes(id) ? current.filter((value) => value !== id) : [...current, id].slice(-2)))}
              >
                {drawerPinned ? "Pinned" : "Pin"}
              </button>
            </div>
            <div
              id={bodyId}
              className="xray-drawer-body"
              role="region"
              aria-labelledby={toggleId}
              tabIndex={0}
              hidden={!open}
            >
              {renderBody(id)}
            </div>
          </section>
        );
      })}
    </div>
  );
}
