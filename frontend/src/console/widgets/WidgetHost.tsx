/** WidgetHost -- positions explicitly enabled widgets around the focused
 * workstream surface. The host owns per-session close/minimize/fullscreen/focus
 * for each widget window; drag/resize is owned by the ConsoleWindow primitive
 * (its rect is seeded once from initialRect). Layout is read from
 * `useWidgetLayout` and NOT mutated here -- the editor page owns persistence.
 *
 * Geometry follows the live shell custom properties and the focused surface's
 * measured bounds. Resize observation updates each widget's React key so its
 * ConsoleWindow receives a fresh initialRect without preserving stale geometry. */

import { useEffect, useMemo, useState, type CSSProperties, type JSX } from "react";

import { css } from "../css";
import { ConsoleWindow, type WindowRect } from "../window";
import { WIDGET_CATALOG } from "./catalog";
import { DEFAULT_LAYOUT, useWidgetLayout } from "./useWidgetLayout";
import type { WidgetLayoutEntry, WidgetSide } from "./types";

interface WidgetHostProps {
  moduleId: string;
  boundId: string | null;
  adv: boolean;
  onOpenPage: (module: string, section: string, label: string, investigationId?: string | null) => void;
  onUnbind?: () => void;
}

const FALLBACK_CHROME_H = 48;
const GAP_PAD = 12;
const MIN_WIDGET_W = 160;
const STACK_GAP = 10;

interface Region {
  x: number;
  w: number;
}

interface Bounds {
  left: number;
  right: number;
}

export interface WidgetViewport {
  width: number;
  height: number;
  navWidth: number;
  chromeHeight: number;
  statusHeight: number;
  workspaceLeft?: number;
  workspaceRight?: number;
  contentLeft?: number;
  contentRight?: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function cssLength(styles: CSSStyleDeclaration | null, property: string, fallback: number): number {
  const value = Number.parseFloat(styles?.getPropertyValue(property) ?? "");
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function horizontalBounds(element: Element | null | undefined): Bounds | null {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  if (!(rect.width > 0) || !Number.isFinite(rect.left) || !Number.isFinite(rect.right)) return null;
  return { left: rect.left, right: rect.right };
}

function readViewport(): WidgetViewport {
  const width = typeof window !== "undefined" ? window.innerWidth : 1440;
  const height = typeof window !== "undefined" ? window.innerHeight : 900;
  if (typeof document === "undefined") {
    return { width, height, navWidth: 0, chromeHeight: FALLBACK_CHROME_H, statusHeight: 0 };
  }

  const root = document.querySelector<HTMLElement>(".shell-root");
  const styles = getComputedStyle(root ?? document.documentElement);
  const workspace = root?.querySelector<HTMLElement>(".shell-workspace");
  const surface = workspace?.querySelector<HTMLElement>(".workstream-chat");
  const status = root?.querySelector<HTMLElement>(".shell-statusbar");
  const workspaceBounds = horizontalBounds(workspace);
  const surfaceBounds = horizontalBounds(surface);
  const navWidth = cssLength(styles, "--aila-nav-width", 0);
  const workspaceLeft = workspaceBounds?.left ?? navWidth;
  const workspaceRight = workspaceBounds?.right ?? width;
  const fallbackWidth = Math.max(0, workspaceRight - workspaceLeft) / 3;

  return {
    width,
    height,
    navWidth,
    chromeHeight: cssLength(styles, "--aila-chrome-height", FALLBACK_CHROME_H),
    statusHeight: status ? cssLength(styles, "--statusbar-h", 0) : 0,
    workspaceLeft,
    workspaceRight,
    contentLeft: surfaceBounds?.left ?? workspaceLeft + fallbackWidth,
    contentRight: surfaceBounds?.right ?? workspaceRight - fallbackWidth,
  };
}

export function computeRects(
  entries: WidgetLayoutEntry[],
  viewport: WidgetViewport,
): Record<string, WindowRect> {
  const { width: vpW, height: vpH } = viewport;
  const top = Math.max(0, viewport.chromeHeight) + GAP_PAD;
  const bottomLimit = Math.max(top, vpH - Math.max(0, viewport.statusHeight) - GAP_PAD);
  const workspaceLeft = clamp(viewport.workspaceLeft ?? viewport.navWidth, 0, vpW);
  const workspaceRight = clamp(viewport.workspaceRight ?? vpW, workspaceLeft, vpW);
  const workspaceWidth = Math.max(0, workspaceRight - workspaceLeft);
  const contentLeft = clamp(
    viewport.contentLeft ?? workspaceLeft + workspaceWidth / 3,
    workspaceLeft,
    workspaceRight,
  );
  const contentRight = clamp(
    viewport.contentRight ?? workspaceLeft + (workspaceWidth * 2) / 3,
    contentLeft,
    workspaceRight,
  );

  const leftRegion: Region = {
    x: workspaceLeft + GAP_PAD,
    w: Math.max(0, contentLeft - workspaceLeft - GAP_PAD * 2),
  };
  const rightRegion: Region = {
    x: contentRight + GAP_PAD,
    w: Math.max(0, workspaceRight - contentRight - GAP_PAD * 2),
  };

  // Per-side cursors retain the declared stacking order. Candidate rectangles
  // are also checked against every placement because top/right/bottom share
  // the right-hand region and can otherwise collide across those side groups.
  const cursor: Record<WidgetSide, number> = {
    left: top,
    right: top,
    top: top,
    bottom: bottomLimit,
  };

  const sorted = [...entries].sort((a, b) => a.order - b.order);
  const out: Record<string, WindowRect> = {};
  const placed: WindowRect[] = [];

  for (const entry of sorted) {
    const cat = WIDGET_CATALOG[entry.kind];
    if (!cat) continue;
    const { w: baseW, h } = cat.defaultSize;
    if (h <= 0 || h > bottomLimit - top) continue;

    const region = entry.side === "left" ? leftRegion : rightRegion;
    // Top/bottom floaters also dock in the right gap. Using the same horizontal
    // bounds as right floaters keeps every placement clear of the focused surface.
    if (region.w < MIN_WIDGET_W) continue;
    const w = Math.min(baseW, region.w);
    const x = entry.side === "left" ? region.x : region.x + region.w - w;

    let y = entry.side === "bottom"
      ? Math.min(cursor.bottom - h, bottomLimit - h)
      : Math.max(top, cursor[entry.side]);

    // Reflow around occupied rectangles instead of clamping onto them. An
    // entry that still exceeds the usable vertical band is omitted entirely.
    while (true) {
      const collision = placed.find((rect) =>
        x < rect.x + rect.w && x + w > rect.x && y < rect.y + rect.h && y + h > rect.y
      );
      if (!collision) break;
      y = entry.side === "bottom"
        ? collision.y - STACK_GAP - h
        : collision.y + collision.h + STACK_GAP;
    }

    if (y < top || y + h > bottomLimit) continue;
    const rect = { x, y, w, h };
    out[entry.id] = rect;
    placed.push(rect);
    if (entry.side === "bottom") {
      cursor.bottom = y - STACK_GAP;
    } else {
      cursor[entry.side] = y + h + STACK_GAP;
    }
  }

  return out;
}

const chipStripStyle: CSSProperties = css(
  "position:fixed;right:var(--space-3);top:calc(var(--aila-chrome-height, 48px) + var(--space-2));z-index:41;display:flex;flex-direction:column;gap:calc(var(--space-1) * 1.5);max-height:calc(100dvh - var(--aila-chrome-height, 48px) - var(--statusbar-h, 0px) - var(--space-4));overflow:auto;pointer-events:none;",
);
const chipRowStyle: CSSProperties = css(
  "pointer-events:auto;display:flex;align-items:center;gap:calc(var(--space-1) * 1.5);padding:calc(var(--space-1) * 0.75) calc(var(--space-1) * 1.5) calc(var(--space-1) * 0.75) calc(var(--space-1) * 2.25);background:var(--surface-card);border:1px solid var(--border);border-radius:var(--radius-sm);box-shadow:var(--shadow-panel);",
);
const chipBtnStyle: CSSProperties = css(
  "background:transparent;border:0;color:var(--text-primary);font-family:var(--font-mono);font-size:13px;letter-spacing:0.08em;text-transform:uppercase;cursor:pointer;min-width:var(--control-h);min-height:var(--control-h);display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:180px;",
);
const chipCloseStyle: CSSProperties = css(
  "background:transparent;border:0;color:var(--text-muted);font-family:var(--font-mono);font-size:13px;cursor:pointer;padding:0;min-width:var(--control-h);min-height:var(--control-h);display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;",
);

export default function WidgetHost(props: WidgetHostProps): JSX.Element | null {
  const { moduleId, boundId, adv, onOpenPage } = props;
  const { data: layout } = useWidgetLayout();
  const effective = layout ?? DEFAULT_LAYOUT;

  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const [minimized, setMinimized] = useState<Set<string>>(() => new Set());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [fullscreenId, setFullscreenId] = useState<string | null>(null);
  const [viewport, setViewport] = useState<WidgetViewport>(() => readViewport());

  useEffect(() => {
    const update = () => setViewport(readViewport());
    update();
    window.addEventListener("resize", update);

    const root = document.querySelector<HTMLElement>(".shell-root");
    const workspace = root?.querySelector<HTMLElement>(".shell-workspace");
    const surface = workspace?.querySelector<HTMLElement>(".workstream-chat");
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    for (const element of [root, workspace, surface]) {
      if (element) observer?.observe(element);
    }

    return () => {
      window.removeEventListener("resize", update);
      observer?.disconnect();
    };
  }, [adv]);

  const geoSig = [
    viewport.width,
    viewport.height,
    viewport.navWidth,
    viewport.chromeHeight,
    viewport.statusHeight,
    viewport.workspaceLeft,
    viewport.workspaceRight,
    viewport.contentLeft,
    viewport.contentRight,
  ].join(":");

  const visible = useMemo(
    () => effective.widgets.filter((e) => !e.hidden && !closed.has(e.id) && !minimized.has(e.id)),
    [effective, closed, minimized],
  );
  const displayed = useMemo(
    () => fullscreenId ? visible.filter((entry) => entry.id === fullscreenId) : visible,
    [visible, fullscreenId],
  );
  const rects = useMemo(() => computeRects(displayed, viewport), [displayed, viewport]);

  const minimizedEntries = fullscreenId ? [] : effective.widgets.filter((e) => !e.hidden && !closed.has(e.id) && minimized.has(e.id));

  const handleClose = (id: string) => {
    setClosed((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    setMinimized((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    if (focusedId === id) setFocusedId(null);
    if (fullscreenId === id) setFullscreenId(null);
  };

  const handleMinimize = (id: string) => {
    setMinimized((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    if (focusedId === id) setFocusedId(null);
    if (fullscreenId === id) setFullscreenId(null);
  };

  const restore = (id: string) => {
    setMinimized((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setFocusedId(id);
  };

  return (
    <>
      {displayed.map((entry) => {
        const cat = WIDGET_CATALOG[entry.kind];
        if (!cat) return null;
        const rect = rects[entry.id];
        if (!rect) return null;
        return (
          <ConsoleWindow
            key={`${entry.id}:${geoSig}`}
            id={entry.id}
            title={cat.title}
            kind="floater"
            initialRect={rect}
            minSize={{ w: Math.min(160, rect.w), h: Math.min(110, rect.h) }}
            canFullscreen={cat.canFullscreen}
            isFocused={focusedId === entry.id}
            isFullscreen={fullscreenId === entry.id}
            onFocus={() => setFocusedId(entry.id)}
            onClose={() => handleClose(entry.id)}
            onMinimize={() => handleMinimize(entry.id)}
            onToggleFullscreen={
              cat.canFullscreen
                ? () => setFullscreenId((cur) => (cur === entry.id ? null : entry.id))
                : undefined
            }
          >
            {cat.render({ moduleId, boundId, onOpenPage, onUnbind: props.onUnbind })}
          </ConsoleWindow>
        );
      })}
      {minimizedEntries.length > 0 ? (
        <div style={chipStripStyle}>
          {minimizedEntries.map((entry) => {
            const cat = WIDGET_CATALOG[entry.kind];
            const title = cat?.title ?? entry.kind;
            return (
              <div key={entry.id} style={chipRowStyle}>
                <button
                  type="button"
                  onClick={() => restore(entry.id)}
                  aria-label={`restore ${title}`}
                  title={`restore ${title}`}
                  style={chipBtnStyle}
                >
                  {title}
                </button>
                <button
                  type="button"
                  onClick={() => handleClose(entry.id)}
                  aria-label={`close ${title}`}
                  title={`close ${title}`}
                  style={chipCloseStyle}
                >
                  {"\u2715"}
                </button>
              </div>
            );
          })}
        </div>
      ) : null}
    </>
  );
}
