/** Shared page, overlay, and floating-window chrome. */
import { useEffect, useId, useRef, useState } from "react";
import type { CSSProperties, JSX, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";

import type { ConsoleWindowProps, WindowRect } from "./types";
import { isEditableTarget, useModalFocus } from "./useModalFocus";

export type { ConsoleWindowProps } from "./types";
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
  const invokerRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const instructionsId = useId();
  const modal = kind === "overlay" || isFullscreen;
  const windowRef = useModalFocus<HTMLDivElement>(modal && isFocused && !isMinimized, canClose ? onClose : undefined, {
    restoreFocus: false,
  });
  const showFullscreen = canFullscreen && !!onToggleFullscreen;
  const minimize = (): void => {
    const node = windowRef.current;
    if (node?.contains(document.activeElement)) {
      const fallback = document.getElementById("console-content");
      const target = invokerRef.current?.isConnected ? invokerRef.current : fallback;
      target?.focus();
    }
    onMinimize();
  };

  useEffect(() => {
    invokerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = windowRef.current;
    return () => {
      const active = document.activeElement;
      if (node && active && !node.contains(active) && active !== document.body) return;
      const fallback = document.getElementById("console-content");
      const target = invokerRef.current?.isConnected ? invokerRef.current : fallback;
      target?.focus();
    };
  }, [id]);

  useEffect(() => {
    const node = windowRef.current;
    if (!node || isMinimized || !isFocused || node.contains(document.activeElement)) return;
    node.focus();
  }, [id, isFocused, isMinimized]);

  useEffect(() => {
    if (!isMinimized || document.activeElement !== document.body) return;
    const fallback = document.getElementById("console-content");
    const target = invokerRef.current?.isConnected ? invokerRef.current : fallback;
    target?.focus();
  }, [isMinimized]);

  useEffect(() => {
    if (!isFocused) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      const eventWindow = event.target instanceof HTMLElement ? event.target.closest("[data-console-window]") : null;
      if (eventWindow && eventWindow !== windowRef.current) return;
      if (event.altKey || event.ctrlKey || event.metaKey || isEditableTarget(event.target) || event.defaultPrevented) return;
      if (event.key === "Escape") {
        if (canClose && !modal) {
          event.preventDefault();
          onClose();
        }
      } else if (event.key === "F" && showFullscreen && onToggleFullscreen) {
        event.preventDefault();
        onToggleFullscreen();
      } else if (event.key === "M" && canMinimize) {
        event.preventDefault();
        minimize();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isFocused, canClose, canMinimize, modal, showFullscreen, onClose, minimize, onToggleFullscreen]);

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

  const fixedZ = kind === "overlay" || isFullscreen ? "var(--z-overlay)" : kind === "floater" ? "var(--z-floater)" : "var(--z-window)";
  const wrapStyle: CSSProperties = kind === "floater" && !isFullscreen
    ? { position: "fixed", left: rect.x, top: rect.y, width: rect.w, height: rect.h, zIndex: "var(--z-floater)", background: "var(--surface-page)", border: "1px solid var(--border)", boxShadow: "var(--shadow-window)" }
    : kind === "overlay" || isFullscreen
      ? { position: "fixed", inset: 0, zIndex: fixedZ, background: "var(--surface-page)" }
      : { position: "absolute", inset: 0, zIndex: fixedZ, background: "transparent" };

  return (
    <div
      ref={windowRef}
      className={`console-window console-window--${kind}${isFullscreen ? " console-window--fullscreen" : ""}`}
      data-console-window={id}
      role={kind === "page" && !isFullscreen ? "region" : "dialog"}
      aria-modal={modal && isFocused ? true : undefined}
      aria-labelledby={titleId}
      aria-describedby={kind === "floater" && !isFullscreen ? instructionsId : undefined}
      style={{ ...wrapStyle, display: "flex", flexDirection: "column" }}
      tabIndex={-1}
      onMouseDownCapture={raise}
      onFocusCapture={raise}
    >
      <span className="sr-only" id={titleId}>{title}</span>
      {kind === "floater" && !isFullscreen ? (
        <span className="sr-only" id={instructionsId}>
          Use the Move and Resize buttons with arrow keys to position or size this window. Hold Shift for one-pixel adjustments.
        </span>
      ) : null}
      <div className="console-window-body">{children}</div>
      <footer
        className="console-window-footer"
        aria-label={`${title} window controls`}
        onMouseDown={kind === "floater" && !isFullscreen ? (event) => {
          if (!(event.target as HTMLElement).closest("button")) startDrag(event, "move");
        } : undefined}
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
        {footerExtras ?? (
          <>
            <span className="console-window-title" aria-hidden="true">{title}</span>
            <span className="console-window-spacer" />
          </>
        )}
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
        {showFullscreen ? (
          <button
            className="window-control"
            type="button"
            aria-label={isFullscreen ? `Exit fullscreen: ${title}` : `Fullscreen: ${title}`}
            aria-pressed={isFullscreen}
            title={isFullscreen ? "Exit fullscreen (Shift+F)" : "Fullscreen (Shift+F)"}
            onClick={onToggleFullscreen}
          >
            {isFullscreen ? "⤡" : "⤢"}
          </button>
        ) : null}
        {canMinimize ? (
          <button className="window-control" type="button" aria-label={`Minimize: ${title}`} title="Minimize (Shift+M)" onClick={minimize}>
            −
          </button>
        ) : null}
        {canClose ? (
          <button className="window-control" type="button" aria-label={`Close: ${title}`} title="Close (Escape)" onClick={onClose}>
            ✕
          </button>
        ) : null}
      </footer>
    </div>
  );
}
