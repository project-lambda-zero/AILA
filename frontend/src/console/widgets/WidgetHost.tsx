/** WidgetHost measures the real center column and chat surface, then docks
 * widgets only where their persisted side has readable room. When docking
 * would clip or cover the chat, the same mounted widgets reflow into a
 * scrollable list. Stable React keys preserve every body across resize and
 * fullscreen transitions. Layout persistence remains owned by the editor. */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type CSSProperties,
  type JSX,
} from "react";

import { Panel } from "../ui";
import type { WindowRect } from "../window";
import { WIDGET_CATALOG } from "./catalog";
import { DEFAULT_LAYOUT, useWidgetLayout } from "./useWidgetLayout";
import type { WidgetCatalogEntry, WidgetLayoutEntry, WidgetProps } from "./types";
import "./widgets.css";

interface WidgetHostProps {
  moduleId: string;
  boundId: string | null;
  adv: boolean;
  onOpenPage: (module: string, section: string, label: string, investigationId?: string | null) => void;
  onUnbind?: () => void;
}

interface HostMetrics {
  width: number;
  height: number;
  chat: { left: number; right: number } | null;
}

interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}

const GAP = 12;
const MIN_DOCK_W = 240;
const MIN_DOCK_H = 160;
const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function byOrder(a: WidgetLayoutEntry, b: WidgetLayoutEntry): number {
  return a.order - b.order;
}

function allocateSizes(desired: number[], available: number, minimum: number): number[] | null {
  const gaps = GAP * Math.max(0, desired.length - 1);
  const minimumTotal = minimum * desired.length + gaps;
  if (available < minimumTotal) return null;
  const desiredTotal = desired.reduce((sum, size) => sum + size, 0) + gaps;
  if (desiredTotal <= available) return desired;

  const distributable = available - minimumTotal;
  const weights = desired.map((size) => Math.max(0, size - minimum));
  const weightTotal = weights.reduce((sum, weight) => sum + weight, 0);
  return desired.map((_, index) =>
    minimum + (weightTotal > 0 ? (weights[index] / weightTotal) * distributable : distributable / desired.length),
  );
}

function stackVertical(
  entries: WidgetLayoutEntry[],
  region: Region,
  align: "left" | "right",
): Record<string, WindowRect> | null {
  if (entries.length === 0) return {};
  const availableWidth = region.w - GAP * 2;
  const availableHeight = region.h - GAP * 2;
  if (availableWidth < MIN_DOCK_W) return null;
  const heights = allocateSizes(
    entries.map((entry) => WIDGET_CATALOG[entry.kind].defaultSize.h),
    availableHeight,
    MIN_DOCK_H,
  );
  if (!heights) return null;

  const width = Math.min(availableWidth, Math.max(...entries.map((entry) => WIDGET_CATALOG[entry.kind].defaultSize.w)));
  const x = align === "left" ? region.x + GAP : region.x + region.w - GAP - width;
  const out: Record<string, WindowRect> = {};
  let y = region.y + GAP;
  entries.forEach((entry, index) => {
    out[entry.id] = { x, y, w: width, h: heights[index] };
    y += heights[index] + GAP;
  });
  return out;
}

/** The chat fills the shell vertically, so top/bottom layouts use the list
 * presentation rather than treating list-shrunk chat geometry as free dock
 * space. Left/right docking is measured against the full center column. */
function computeDockedRects(
  entries: WidgetLayoutEntry[],
  metrics: HostMetrics,
): Record<string, WindowRect> | null {
  const chat = metrics.chat;
  if (!chat || metrics.width < 640 || metrics.height < 280) return null;
  if (entries.some((entry) => entry.side === "top" || entry.side === "bottom")) return null;
  const regions = {
    left: { x: 0, y: 0, w: chat.left, h: metrics.height },
    right: { x: chat.right, y: 0, w: metrics.width - chat.right, h: metrics.height },
  };
  const out: Record<string, WindowRect> = {};
  for (const side of ["left", "right"] as const) {
    const sideEntries = entries.filter((entry) => entry.side === side).sort(byOrder);
    const placed = stackVertical(sideEntries, regions[side], side);
    if (!placed) return null;
    Object.assign(out, placed);
  }
  return out;
}

interface WidgetSurfaceProps {
  entry: WidgetLayoutEntry;
  catalog: WidgetCatalogEntry;
  rect: WindowRect | undefined;
  docked: boolean;
  focused: boolean;
  fullscreen: boolean;
  fullscreenActive: boolean;
  widgetProps: WidgetProps;
  onFocus: () => void;
  onMinimize: () => void;
  onClose: () => void;
  onToggleFullscreen: () => void;
}

function WidgetSurface({
  entry,
  catalog,
  rect,
  docked,
  focused,
  fullscreen,
  fullscreenActive,
  widgetProps,
  onFocus,
  onMinimize,
  onClose,
  onToggleFullscreen,
}: WidgetSurfaceProps): JSX.Element {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const fullscreenButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasFullscreenRef = useRef(false);

  useEffect(() => {
    if (fullscreen) {
      previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      fullscreenButtonRef.current?.focus();
    } else if (wasFullscreenRef.current) {
      const previous = previousFocusRef.current;
      if (previous?.isConnected) previous.focus();
      else fullscreenButtonRef.current?.focus();
      previousFocusRef.current = null;
    }
    wasFullscreenRef.current = fullscreen;
  }, [fullscreen]);

  const itemStyle: CSSProperties | undefined = docked && !fullscreen && rect
    ? {
        left: rect.x,
        top: rect.y,
        width: rect.w,
        height: rect.h,
        zIndex: focused ? 2 : 1,
      }
    : undefined;

  function onSurfaceKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (!fullscreen) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onToggleFullscreen();
      return;
    }
    if (event.key !== "Tab") return;
    const surface = surfaceRef.current;
    if (!surface) return;
    const controls = Array.from(surface.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (element) => element.getClientRects().length > 0 && element.getAttribute("aria-hidden") !== "true",
    );
    if (controls.length === 0) {
      event.preventDefault();
      fullscreenButtonRef.current?.focus();
      return;
    }
    const first = controls[0];
    const last = controls[controls.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !surface.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !surface.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <li
      className={`widget-host__item${fullscreen ? " widget-host__item--fullscreen" : ""}`}
      style={itemStyle}
      onMouseDownCapture={onFocus}
      onFocusCapture={onFocus}
    >
      <div
        ref={surfaceRef}
        className="widget-host__surface"
        role={fullscreen ? "dialog" : "region"}
        aria-label={`${catalog.title} widget`}
        aria-modal={fullscreen ? true : undefined}
        aria-hidden={fullscreenActive && !fullscreen ? true : undefined}
        onKeyDown={onSurfaceKeyDown}
      >
        <Panel
          title={catalog.title}
          eyebrow={`${entry.side} dock`}
          padding="none"
          className="widget-host__panel"
          actions={(
            <div className="widget-host__actions">
              {catalog.canFullscreen ? (
                <button
                  ref={fullscreenButtonRef}
                  type="button"
                  className="widget-button"
                  onClick={onToggleFullscreen}
                  aria-label={fullscreen ? `Exit fullscreen for ${catalog.title}` : `Open ${catalog.title} fullscreen`}
                >
                  {fullscreen ? "Exit fullscreen" : "Fullscreen"}
                </button>
              ) : null}
              <button
                type="button"
                className="widget-button"
                onClick={onMinimize}
                aria-label={`Minimize ${catalog.title}`}
              >
                Minimize
              </button>
              <button
                type="button"
                className="widget-button"
                onClick={onClose}
                aria-label={`Close ${catalog.title}`}
              >
                Close
              </button>
            </div>
          )}
        >
          {catalog.render(widgetProps)}
        </Panel>
      </div>
    </li>
  );
}

export default function WidgetHost(props: WidgetHostProps): JSX.Element | null {
  const { moduleId, boundId, onOpenPage } = props;
  const { data: layout } = useWidgetLayout();
  const effective = layout ?? DEFAULT_LAYOUT;
  const hostRef = useRef<HTMLElement>(null);

  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const [minimized, setMinimized] = useState<Set<string>>(() => new Set());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [fullscreenId, setFullscreenId] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<HostMetrics>({ width: 0, height: 0, chat: null });

  useEffect(() => {
    const host = hostRef.current;
    const center = host?.parentElement;
    if (!host || !center) return undefined;
    const chat = center.querySelector<HTMLElement>(".chat-console");
    const measure = (): void => {
      const centerRect = center.getBoundingClientRect();
      const chatRect = chat?.getBoundingClientRect();
      setMetrics({
        width: centerRect.width,
        height: centerRect.height,
        chat: chatRect
          ? {
              left: chatRect.left - centerRect.left,
              right: chatRect.right - centerRect.left,
            }
          : null,
      });
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(center);
    if (chat) observer?.observe(chat);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  const visible = useMemo(
    () => effective.widgets
      .filter((entry) => !entry.hidden && !closed.has(entry.id) && !minimized.has(entry.id))
      .sort(byOrder),
    [effective, closed, minimized],
  );
  const rects = useMemo(() => computeDockedRects(visible, metrics), [visible, metrics]);
  const docked = rects !== null;
  const minimizedEntries = effective.widgets
    .filter((entry) => !entry.hidden && !closed.has(entry.id) && minimized.has(entry.id))
    .sort(byOrder);

  const restoreHostFocus = (): void => {
    requestAnimationFrame(() => {
      if (hostRef.current) {
        hostRef.current.focus();
        return;
      }
      document.querySelector<HTMLElement>(".chat-console__input")?.focus();
    });
  };

  const handleClose = (id: string): void => {
    const shouldRestoreFocus = hostRef.current?.contains(document.activeElement) ?? false;
    setClosed((previous) => {
      const next = new Set(previous);
      next.add(id);
      return next;
    });
    setMinimized((previous) => {
      if (!previous.has(id)) return previous;
      const next = new Set(previous);
      next.delete(id);
      return next;
    });
    if (focusedId === id) setFocusedId(null);
    if (fullscreenId === id) setFullscreenId(null);
    if (shouldRestoreFocus) restoreHostFocus();
  };

  const handleMinimize = (id: string): void => {
    const shouldRestoreFocus = hostRef.current?.contains(document.activeElement) ?? false;
    setMinimized((previous) => {
      const next = new Set(previous);
      next.add(id);
      return next;
    });
    if (focusedId === id) setFocusedId(null);
    if (fullscreenId === id) setFullscreenId(null);
    if (shouldRestoreFocus) restoreHostFocus();
  };

  const restore = (id: string): void => {
    setMinimized((previous) => {
      if (!previous.has(id)) return previous;
      const next = new Set(previous);
      next.delete(id);
      return next;
    });
    setFocusedId(id);
    restoreHostFocus();
  };

  const widgetProps: WidgetProps = { moduleId, boundId, onOpenPage, onUnbind: props.onUnbind };
  if (visible.length === 0 && minimizedEntries.length === 0) return null;

  return (
    <section
      ref={hostRef}
      className={`widget-host ${docked ? "widget-host--docked" : "widget-host--list"}`}
      aria-label="Chat widgets"
      tabIndex={-1}
    >
      {!docked ? (
        <header className="widget-host__header">
          <h2>Widgets</h2>
          <p>
            {visible.length} shown · {minimizedEntries.length} minimized. Scroll for all widget content.
          </p>
        </header>
      ) : null}
      <ul className="widget-host__list">
        {visible.map((entry) => {
          const catalog = WIDGET_CATALOG[entry.kind];
          return (
            <WidgetSurface
              key={entry.id}
              entry={entry}
              catalog={catalog}
              rect={rects?.[entry.id]}
              docked={docked}
              focused={focusedId === entry.id}
              fullscreen={fullscreenId === entry.id}
              fullscreenActive={fullscreenId !== null}
              widgetProps={widgetProps}
              onFocus={() => setFocusedId(entry.id)}
              onMinimize={() => handleMinimize(entry.id)}
              onClose={() => handleClose(entry.id)}
              onToggleFullscreen={() => {
                if (catalog.canFullscreen) {
                  setFullscreenId((current) => (current === entry.id ? null : entry.id));
                }
              }}
            />
          );
        })}
      </ul>
      {minimizedEntries.length > 0 ? (
        <div className="widget-host__minimized">
          <h3 className="widget-host__minimized-title">Minimized widgets</h3>
          <ul className="widget-host__minimized-list">
            {minimizedEntries.map((entry) => {
              const title = WIDGET_CATALOG[entry.kind]?.title ?? entry.kind;
              return (
                <li key={entry.id}>
                  <button type="button" className="widget-host__restore" onClick={() => restore(entry.id)}>
                    Restore {title}
                  </button>
                  <button
                    type="button"
                    className="widget-button"
                    onClick={() => handleClose(entry.id)}
                    aria-label={`Close ${title}`}
                  >
                    Close
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
