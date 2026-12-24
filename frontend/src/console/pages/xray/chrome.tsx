import type { Dispatch, JSX, MouseEvent as ReactMouseEvent, ReactNode, SetStateAction } from "react";
import { Check, Info, Minus, Pin, Play, TriangleAlert, X, type LucideIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { css } from "../../css";
import { OVERVIEW_DRAWERS, VIEWS, type OverviewDrawer, type XRayView } from "./layout";
import { H } from "./theme";
import type { XRayShell } from "./useXRayShell";

// Turns-header operator control button.
export function CtlButton({ label, onClick, enabled }: { label: string; onClick: () => void; enabled: boolean }): JSX.Element {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={enabled ? onClick : undefined}
      disabled={!enabled}
      className="h-8 min-h-8 rounded-sm px-2 font-mono text-xs font-normal uppercase tracking-[0.08em]"
    >
      {label}
    </Button>
  );
}

type RunStatusTone = "active" | "success" | "info" | "warn" | "muted" | "err";

const RUN_STATUS_PRESENTATION: Record<string, { tone: RunStatusTone; icon: LucideIcon }> = {
  running: { tone: "active", icon: Play },
  active: { tone: "active", icon: Play },
  created: { tone: "info", icon: Info },
  queued: { tone: "info", icon: Info },
  waiting: { tone: "info", icon: Info },
  paused: { tone: "warn", icon: TriangleAlert },
  stalled: { tone: "warn", icon: TriangleAlert },
  pending: { tone: "warn", icon: TriangleAlert },
  completed: { tone: "success", icon: Check },
  done: { tone: "success", icon: Check },
  success: { tone: "success", icon: Check },
  succeeded: { tone: "success", icon: Check },
  failed: { tone: "err", icon: X },
  error: { tone: "err", icon: X },
  crashed: { tone: "err", icon: X },
  abandoned: { tone: "muted", icon: Minus },
};

const UNKNOWN_RUN_STATUS = { tone: "muted", icon: Minus } as const;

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
  const StatusIcon = presentation.icon;
  return (
    <>
      <Badge
        role="status"
        aria-label={`run status ${statusLabel}`}
        variant={presentation.tone === "err" ? "destructive" : presentation.tone === "muted" ? "secondary" : "outline"}
        data-status-tone={inactive ? "inactive" : "active"}
        data-status-state={presentation.tone}
        className={cn(
          "mx-2 h-6 gap-1 self-center rounded-sm px-2 font-mono text-xs uppercase tracking-[0.08em]",
          (presentation.tone === "active" || presentation.tone === "success") && "border-transparent bg-[var(--status-ok)] text-background",
          presentation.tone === "info" && "text-[var(--status-info)]",
          presentation.tone === "warn" && "text-[var(--status-warn)]",
          presentation.tone === "muted" && "text-muted-foreground",
        )}
      >
        <StatusIcon aria-hidden="true" />
        {statusLabel}
      </Badge>
      <Tabs value={view} onValueChange={(next) => onNavigate(String(next))} className="h-full flex-none gap-0">
        <TabsList aria-label="X-Ray layouts" variant="line" className="h-full rounded-none bg-transparent p-0">
          {VIEWS.map(([id, label], i) => (
            <TabsTrigger
              key={id}
              value={id}
              className="h-full flex-none rounded-none border-0 border-r border-border/60 px-3 font-mono text-xs font-normal uppercase tracking-[0.1em] after:hidden data-active:bg-primary/10 data-active:text-primary"
            >
              {i + 1} {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <span className="flex items-center px-3 text-xs tracking-[0.1em] text-primary">focus {focus}{zoom ? " · zoom" : ""}{pinned.length ? ` · pin ${pinned.join("+")}` : ""}</span>
      <span className="flex-1" />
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
                  <Button
                    type="button"
                    variant={drawerPinned ? "secondary" : "ghost"}
                    size="xs"
                    onClick={togglePin}
                    title={drawerPinned ? "unpin (P)" : "pin (P)"}
                    aria-pressed={drawerPinned}
                    className="h-7 flex-none rounded-sm px-2 font-mono text-xs font-normal"
                  >
                    <Pin aria-hidden="true" />
                    {drawerPinned ? "pinned" : "pin"}
                  </Button>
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
