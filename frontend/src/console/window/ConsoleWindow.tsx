/** ConsoleWindow -- the one reusable window primitive for every console
 * surface (module pages, admin sub-views, sandbox terminal, LLM-log viewer,
 * chat widgets). It owns the footer chrome (fullscreen / minimize / close),
 * the window-scoped keyboard shortcuts, and -- for `floater` kind -- drag +
 * resize. Consumers keep their own body content and hand their status strip
 * through `footerExtras`; the primitive appends the three control buttons.
 *
 * Chrome uses the shared `window-footer` host hook and stock ghost icon
 * buttons. A `can*` flag set false HIDES its button rather than rendering an
 * inert one.
 *
 * Modal windows are named dialogs; ordinary page windows are named sections.
 * Every window receives DOM focus when raised. Overlay and floater windows
 * make outside branches inert and contain Tab focus. Closing or minimizing
 * restores the invoking control.
 * Keyboard (focused window only, captured on `window` but gated so it never
 * fires while typing in a field or when a child already consumed the key):
 *   - `F` toggles fullscreen (when allowed),
 *   - `M` minimizes (when allowed),
 *   - `Esc` closes (when allowed and no in-window modal owns the key).
 * `F`/`M` are the SHIFTED letters, so a page's own lowercase `f`/`m` handlers
 * (X-Ray pane-zoom) never collide. `Esc` overlaps: a consumer that owns Esc
 * (an open palette/help) must stop it in the capture phase so the fallback
 * close does not fire (see XRayPage). Cross-window focus cycling (Ctrl+`) is a
 * host concern and lives in App.tsx, not here. */

import { Component, useEffect, useRef, useState } from "react";
import type { CSSProperties, ErrorInfo, JSX, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { Maximize2, Minimize2, Minus, X } from "lucide-react";

import { Alert, AlertAction, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { inertOutside } from "../useDialogFocus";
import type { ConsoleWindowProps } from "./types";

export type { ConsoleWindowProps } from "./types";

interface WindowBodyBoundaryState {
  error: Error | null;
}

/** Contains a render error inside one window's body. The footer stays outside
 * the boundary, so the window's controls remain usable. Suspense promises are
 * not errors here, so the page-level `<Suspense>` still handles them. */
class WindowBodyBoundary extends Component<{ children: ReactNode }, WindowBodyBoundaryState> {
  state: WindowBodyBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): WindowBodyBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("ConsoleWindow body failed to render", error, info.componentStack);
  }

  render(): ReactNode {
    if (this.state.error === null) return this.props.children;
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2.5 p-6">
        <Alert variant="destructive" className="w-auto max-w-full border-destructive/40 pr-24">
          <AlertTitle className="font-mono text-xs font-normal">this view failed to render</AlertTitle>
          <AlertAction>
            <Button type="button" variant="outline" size="sm" onClick={() => this.setState({ error: null })}>
              Retry
            </Button>
          </AlertAction>
        </Alert>
      </div>
    );
  }
}
export type { WindowKind, WindowRect, WindowState } from "./types";

const DEFAULT_MIN = { w: 320, h: 200 };
const DEFAULT_FLOATER_RECT = { x: 140, y: 96, w: 560, h: 380 };
const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
  "[contenteditable='true']",
].join(",");

function isEditableTarget(t: EventTarget | null): boolean {
  return (
    t instanceof HTMLInputElement ||
    t instanceof HTMLTextAreaElement ||
    t instanceof HTMLSelectElement ||
    (t instanceof HTMLElement && t.isContentEditable)
  );
}

export default function ConsoleWindow(props: ConsoleWindowProps): JSX.Element | null {
  const {
    id,
    kind,
    title,
    initialRect,
    minSize = DEFAULT_MIN,
    canFullscreen = true,
    canMinimize = true,
    canClose = true,
    onClose,
    onMinimize,
    onToggleFullscreen,
    onFocus,
    isFullscreen = false,
    isMinimized = false,
    isFocused = true,
    footerExtras,
    children,
  } = props;

  const [rect, setRect] = useState(initialRect ?? DEFAULT_FLOATER_RECT);
  const dragRef = useRef<{
    mode: "move" | "resize";
    sx: number;
    sy: number;
    ox: number;
    oy: number;
    ow: number;
    oh: number;
  } | null>(null);

  const showFullscreen = canFullscreen && !!onToggleFullscreen;
  const isModal = kind === "overlay" || kind === "floater";
  const windowRef = useRef<HTMLElement>(null);
  const invokerRef = useRef<HTMLElement | null>(
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );
  const focusedRef = useRef(isFocused);
  focusedRef.current = isFocused;

  // Only the focused, visible modal owns background inertness. Cleanup runs
  // before the focus-restoration effects below, so their invokers are usable.
  useEffect(() => {
    if (!isModal || !isFocused || isMinimized) return undefined;
    const node = windowRef.current;
    if (!node) return undefined;
    return inertOutside(node);
  }, [isFocused, isMinimized, isModal]);

  // Give a newly raised window a deterministic keyboard starting point without
  // stealing focus from a child that was just clicked or auto-focused.
  useEffect(() => {
    if (!isFocused || isMinimized) return;
    const node = windowRef.current;
    if (!node || node.contains(document.activeElement)) return;
    node.focus({ preventScroll: true });
  }, [id, isFocused, isMinimized]);

  useEffect(() => {
    if (!isMinimized) return;
    const invoker = invokerRef.current;
    if (invoker?.isConnected && !invoker.closest("[inert]")) invoker.focus({ preventScroll: true });
  }, [isMinimized]);

  useEffect(() => {
    const invoker = invokerRef.current;
    return () => {
      if (focusedRef.current && invoker?.isConnected && !invoker.closest("[inert]")) {
        invoker.focus({ preventScroll: true });
      }
    };
  }, []);

  // Window-scoped shortcuts. Only the focused window listens. Skips editable
  // targets and any event a child already consumed (e.defaultPrevented), so a
  // modal/palette Esc handled in the capture phase wins over the window close.
  useEffect(() => {
    if (!isFocused || isMinimized) return undefined;
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented) return;
      if (e.key === "Tab" && isModal && !e.altKey && !e.ctrlKey && !e.metaKey) {
        const node = windowRef.current;
        if (!node) return;
        const items = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
          (element) => !element.closest("[hidden],[inert]") && element.getAttribute("aria-hidden") !== "true",
        );
        if (items.length === 0) {
          e.preventDefault();
          node.focus({ preventScroll: true });
          return;
        }
        const first = items[0]!;
        const last = items[items.length - 1]!;
        const active = document.activeElement;
        if (e.shiftKey && (active === first || active === node || !node.contains(active))) {
          e.preventDefault();
          last.focus({ preventScroll: true });
        } else if (!e.shiftKey && (active === last || active === node || !node.contains(active))) {
          e.preventDefault();
          first.focus({ preventScroll: true });
        }
        return;
      }
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (isEditableTarget(e.target)) return;
      if (e.key === "Escape") {
        if (canClose) onClose();
        return;
      }
      if (e.key === "F") {
        if (showFullscreen && onToggleFullscreen) {
          e.preventDefault();
          onToggleFullscreen();
        }
        return;
      }
      if (e.key === "M") {
        if (canMinimize) {
          e.preventDefault();
          onMinimize();
        }
        return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isFocused, isMinimized, isModal, canClose, canMinimize, showFullscreen, onClose, onMinimize, onToggleFullscreen]);

  // Floater drag + resize. The pointer capture lives on `window` so a fast drag
  // that outruns the handle keeps tracking. Non-floater kinds never register.
  useEffect(() => {
    if (kind !== "floater") return undefined;
    const onMove = (e: MouseEvent): void => {
      const d = dragRef.current;
      if (!d) return;
      if (d.mode === "move") {
        setRect((r) => ({ ...r, x: d.ox + (e.clientX - d.sx), y: d.oy + (e.clientY - d.sy) }));
      } else {
        setRect((r) => ({
          ...r,
          w: Math.max(minSize.w, d.ow + (e.clientX - d.sx)),
          h: Math.max(minSize.h, d.oh + (e.clientY - d.sy)),
        }));
      }
    };
    const onUp = (): void => {
      dragRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [kind, minSize.w, minSize.h]);

  if (isMinimized) return null;

  const raise = (): void => {
    if (onFocus && !isFocused) onFocus();
  };

  const startDrag = (e: ReactMouseEvent, mode: "move" | "resize"): void => {
    if (mode === "move" && (e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    dragRef.current = { mode, sx: e.clientX, sy: e.clientY, ox: rect.x, oy: rect.y, ow: rect.w, oh: rect.h };
    raise();
  };

  const fixedZ = kind === "overlay" ? 45 : isFullscreen ? 45 : kind === "floater" ? 40 : 30;
  const wrapStyle: CSSProperties =
    kind === "floater" && !isFullscreen
      ? {
          position: "fixed",
          left: rect.x,
          top: rect.y,
          width: rect.w,
          height: rect.h,
          zIndex: fixedZ,
          display: "flex",
          flexDirection: "column",
        }
      : kind === "overlay" || isFullscreen
        ? {
            position: "fixed",
            inset: 0,
            zIndex: fixedZ,
            display: "flex",
            flexDirection: "column",
          }
        : { position: "absolute", inset: 0, zIndex: fixedZ, display: "flex", flexDirection: "column" };

  const surfaceClass = kind === "floater" && !isFullscreen
    ? "border border-border bg-background shadow-[0_24px_80px_rgba(0,0,0,0.55)]"
    : kind === "overlay" || isFullscreen
      ? "bg-background"
      : "bg-transparent";

  const body: ReactNode = (
    <section className="relative flex min-h-0 flex-1 flex-col">
      <WindowBodyBoundary>{children}</WindowBodyBoundary>
    </section>
  );

  return (
    <section
      ref={windowRef}
      role={isModal ? "dialog" : undefined}
      className={`console-window console-window--${kind}${isFullscreen ? " console-window--fullscreen" : ""} ${surfaceClass}`}
      aria-label={title}
      aria-modal={isModal ? true : undefined}
      tabIndex={-1}
      style={wrapStyle}
      onMouseDownCapture={raise}
    >
      {body}
      <footer
        className={`window-footer ${kind === "floater" && !isFullscreen ? "cursor-move" : "cursor-default"}`}
        onMouseDown={kind === "floater" && !isFullscreen ? (e) => startDrag(e, "move") : undefined}
      >
        {footerExtras ?? (
          <>
            <span className="flex items-center overflow-hidden px-3 text-ellipsis whitespace-nowrap">{title}</span>
            <span className="flex-1" />
          </>
        )}
        <div className="flex items-center gap-1">
          {showFullscreen ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground hover:text-foreground pointer-coarse:size-11"
              aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
              aria-pressed={isFullscreen}
              onClick={onToggleFullscreen}
              title={isFullscreen ? "exit fullscreen" : "fullscreen"}
            >
              {isFullscreen ? <Minimize2 /> : <Maximize2 />}
            </Button>
          ) : null}
          {canMinimize ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground hover:text-foreground pointer-coarse:size-11"
              aria-label="Minimize window"
              onClick={onMinimize}
              title="minimize"
            >
              <Minus />
            </Button>
          ) : null}
          {canClose ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground hover:text-foreground pointer-coarse:size-11"
              aria-label="Close window"
              onClick={onClose}
              title="close"
            >
              <X />
            </Button>
          ) : null}
        </div>
      </footer>
      {kind === "floater" && !isFullscreen ? (
        <div
          onMouseDown={(e) => startDrag(e, "resize")}
          title="resize"
          className="absolute right-0 bottom-7 size-4 cursor-nwse-resize"
          style={{ zIndex: fixedZ + 1 }}
        />
      ) : null}
    </section>
  );
}
