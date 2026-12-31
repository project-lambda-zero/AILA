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
 * Every window is a named dialog and receives DOM focus when raised. Overlay
 * and floater windows are modal, make outside branches inert, and contain Tab
 * focus; desktop page windows remain nonmodal. Closing or minimizing restores
 * the invoking control.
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

import { Component, useEffect, useId, useRef, useState } from "react";
import type { CSSProperties, ErrorInfo, JSX, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { Maximize2, Minimize2, Minus, X } from "lucide-react";

import { Alert, AlertAction, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { inertOutside } from "../useDialogFocus";
import type { ConsoleWindowProps, WindowRect } from "./types";
import { isEditableTarget } from "./useModalFocus";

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
const VIEWPORT_GUTTER = 8;
const KEYBOARD_STEP = 16;
const GEOMETRY_DIRECTIONS: Record<string, { x: number; y: number }> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};
const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
  "[contenteditable='true']",
].join(",");

function clampRect(rect: WindowRect, minSize: { w: number; h: number }): WindowRect {
  const availableWidth = Math.max(160, window.innerWidth - VIEWPORT_GUTTER * 2);
  const availableHeight = Math.max(140, window.innerHeight - VIEWPORT_GUTTER * 2);
  const minimumWidth = Math.min(minSize.w, availableWidth);
  const minimumHeight = Math.min(minSize.h, availableHeight);
  const width = Math.min(Math.max(rect.w, minimumWidth), availableWidth);
  const height = Math.min(Math.max(rect.h, minimumHeight), availableHeight);
  return {
    x: Math.min(Math.max(VIEWPORT_GUTTER, rect.x), Math.max(VIEWPORT_GUTTER, window.innerWidth - width - VIEWPORT_GUTTER)),
    y: Math.min(Math.max(VIEWPORT_GUTTER, rect.y), Math.max(VIEWPORT_GUTTER, window.innerHeight - height - VIEWPORT_GUTTER)),
    w: width,
    h: height,
  };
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

  const [rect, setRect] = useState<WindowRect>(() =>
    clampRect(initialRect ?? { x: 24, y: 72, w: 720, h: 520 }, minSize),
  );
  const dragRef = useRef<{
    mode: "move" | "resize";
    sx: number;
    sy: number;
    ox: number;
    oy: number;
    ow: number;
    oh: number;
  } | null>(null);
  const titleId = useId();
  const instructionsId = useId();
  const showFullscreen = canFullscreen && !!onToggleFullscreen;
  const isModal = kind === "overlay" || kind === "floater";
  const windowRef = useRef<HTMLDivElement>(null);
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
      } else if (e.key === "M" && canMinimize) {
        e.preventDefault();
        onMinimize();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isFocused, isMinimized, isModal, canClose, canMinimize, showFullscreen, onClose, onMinimize, onToggleFullscreen]);

  useEffect(() => {
    if (kind !== "floater") return undefined;
    const onMove = (event: MouseEvent): void => {
      const drag = dragRef.current;
      if (!drag) return;
      setRect((current) => clampRect(drag.mode === "move" ? {
        ...current,
        x: drag.ox + event.clientX - drag.sx,
        y: drag.oy + event.clientY - drag.sy,
      } : {
        ...current,
        w: drag.ow + event.clientX - drag.sx,
        h: drag.oh + event.clientY - drag.sy,
      }, minSize));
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

  useEffect(() => {
    if (kind !== "floater" || !initialRect || isFullscreen) return;
    setRect(clampRect(initialRect, minSize));
  }, [kind, initialRect?.x, initialRect?.y, initialRect?.w, initialRect?.h, minSize.w, minSize.h, isFullscreen]);

  useEffect(() => {
    if (kind !== "floater") return undefined;
    const onResize = () => setRect((current) => clampRect(current, minSize));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [kind, minSize.w, minSize.h]);

  if (isMinimized) return null;

  const raise = (): void => {
    if (onFocus && !isFocused) onFocus();
  };

  const startDrag = (event: ReactMouseEvent, mode: "move" | "resize"): void => {
    if (mode === "move" && (event.target as HTMLElement).closest("button")) return;
    event.preventDefault();
    dragRef.current = { mode, sx: event.clientX, sy: event.clientY, ox: rect.x, oy: rect.y, ow: rect.w, oh: rect.h };
    raise();
  };

  const onGeometryKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, mode: "move" | "resize"): void => {
    const direction = GEOMETRY_DIRECTIONS[event.key];
    if (!direction) return;
    event.preventDefault();
    const step = event.shiftKey ? 1 : KEYBOARD_STEP;
    setRect((current) => clampRect(mode === "move" ? {
      ...current,
      x: current.x + direction.x * step,
      y: current.y + direction.y * step,
    } : {
      ...current,
      w: current.w + direction.x * step,
      h: current.h + direction.y * step,
    }, minSize));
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
    <div
      ref={windowRef}
      role="dialog"
      className={`console-window console-window--${kind}${isFullscreen ? " console-window--fullscreen" : ""} ${surfaceClass}`}
      aria-labelledby={titleId}
      aria-describedby={kind === "floater" && !isFullscreen ? instructionsId : undefined}
      aria-modal={isModal ? true : undefined}
      tabIndex={-1}
      style={wrapStyle}
      onMouseDownCapture={raise}
    >
      <span className="sr-only" id={titleId}>{title}</span>
      {kind === "floater" && !isFullscreen ? (
        <span className="sr-only" id={instructionsId}>
          Use the Move and Resize buttons with arrow keys to position or size this window. Hold Shift for one-pixel adjustments. Shift+F toggles fullscreen when available; Shift+M minimizes the focused window.
        </span>
      ) : null}
      {body}
      <footer
        className={`window-footer ${kind === "floater" && !isFullscreen ? "cursor-move" : "cursor-default"}`}
        onMouseDown={kind === "floater" && !isFullscreen ? (e) => startDrag(e, "move") : undefined}
      >
        {kind === "floater" && !isFullscreen ? (
          <button
            className="window-control window-move-control"
            type="button"
            title="Move with arrow keys; hold Shift for one-pixel steps"
            onMouseDown={(event) => {
              event.stopPropagation();
              startDrag(event, "move");
            }}
            onKeyDown={(event) => onGeometryKeyDown(event, "move")}
          >
            Move
          </button>
        ) : null}
        {kind === "floater" && !isFullscreen ? (
          <button
            className="window-control window-resize-control"
            type="button"
            title="Resize with arrow keys; hold Shift for one-pixel steps"
            onMouseDown={(event) => {
              event.stopPropagation();
              startDrag(event, "resize");
            }}
            onKeyDown={(event) => onGeometryKeyDown(event, "resize")}
          >
            Resize
          </button>
        ) : null}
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
              aria-keyshortcuts="Shift+F"
              aria-pressed={isFullscreen}
              onClick={onToggleFullscreen}
              title={isFullscreen ? "exit fullscreen (Shift+F)" : "fullscreen (Shift+F)"}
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
              aria-keyshortcuts="Shift+M"
              onClick={onMinimize}
              title="minimize (Shift+M)"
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
          aria-hidden="true"
          onMouseDown={(e) => startDrag(e, "resize")}
          title="resize"
          className="absolute right-0 bottom-7 size-4 cursor-nwse-resize"
          style={{ zIndex: fixedZ + 1 }}
        />
      ) : null}
    </div>
  );
}
