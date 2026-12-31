/** WidgetHost -- positions explicitly enabled widgets around the focused
 * workstream surface. The host owns per-session close/minimize/fullscreen/focus
 * for each widget window; drag/resize is owned by the ConsoleWindow primitive
 * (its rect is seeded once from initialRect). Layout is read from
 * `useWidgetLayout` and NOT mutated here -- the editor page owns persistence.
 *
 * Geometry follows the live shell custom properties and the focused surface's
 * measured bounds. ConsoleWindow reconciles updated rectangles in place so
 * widget state and focused controls survive viewport changes. */

import { useEffect, useMemo, useState, type JSX } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { ConsoleWindow, type WindowRect } from "../window";
import { WIDGET_CATALOG } from "./catalog";
import { DEFAULT_LAYOUT, useWidgetLayout } from "./useWidgetLayout";
import type { WidgetLayoutEntry, WidgetProps, WidgetSide } from "./types";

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
const OMITTED_ACCESS_CLEARANCE = 44;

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
  const unrestricted = computeRectsWithClearance(entries, viewport, 0);
  const hasOmitted = entries.some((entry) => WIDGET_CATALOG[entry.kind] && !unrestricted[entry.id]);
  return hasOmitted
    ? computeRectsWithClearance(entries, viewport, OMITTED_ACCESS_CLEARANCE)
    : unrestricted;
}

function computeRectsWithClearance(
  entries: WidgetLayoutEntry[],
  viewport: WidgetViewport,
  accessClearance: number,
): Record<string, WindowRect> {
  const { width: vpW, height: vpH } = viewport;
  const top = Math.max(0, viewport.chromeHeight) + GAP_PAD;
  const bottomLimit = Math.max(top, vpH - Math.max(0, viewport.statusHeight) - GAP_PAD - accessClearance);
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

  const visible = useMemo(
    () => effective.widgets.filter((e) => !e.hidden && !closed.has(e.id) && !minimized.has(e.id)),
    [effective, closed, minimized],
  );
  const displayed = useMemo(
    () => fullscreenId ? visible.filter((entry) => entry.id === fullscreenId) : visible,
    [visible, fullscreenId],
  );
  const rects = useMemo(() => computeRects(displayed, viewport), [displayed, viewport]);
  const omitted = useMemo(() => displayed.filter((entry) => !rects[entry.id]), [displayed, rects]);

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

  const widgetProps = (entry: WidgetLayoutEntry): WidgetProps => ({
    moduleId,
    boundId,
    onOpenPage,
    onUnbind: props.onUnbind,
    onReviewInChat: () => {
      handleMinimize(entry.id);
      window.requestAnimationFrame(() => {
        document.querySelector<HTMLElement>("[data-testid='workstream-composer'] textarea")?.focus({ preventScroll: true });
      });
    },
  });

  return (
    <>
      {displayed.map((entry) => {
        const cat = WIDGET_CATALOG[entry.kind];
        if (!cat) return null;
        const rect = rects[entry.id];
        if (!rect) return null;
        return (
          <ConsoleWindow
            key={entry.id}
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
            {cat.render(widgetProps(entry))}
          </ConsoleWindow>
        );
      })}
      {omitted.length > 0 ? (
        <Sheet>
          <SheetTrigger
            render={<Button type="button" variant="secondary" size="sm" />}
            className="fixed right-3 bottom-[calc(var(--statusbar-h,0px)+0.75rem)] z-40 pointer-coarse:min-h-11"
            aria-label={`Open widgets (${omitted.length})`}
          >
            Widgets ({omitted.length})
          </SheetTrigger>
          <SheetContent
            side="bottom"
            className="max-h-[85dvh] w-full gap-3 overflow-y-auto border-t-border bg-background p-4 text-foreground"
            aria-label="Enabled widgets"
          >
            <SheetTitle className="pr-10 text-left text-sm">Enabled widgets</SheetTitle>
            <p className="m-0 text-xs text-muted-foreground">
              These widgets do not fit beside the workstream at the current width.
            </p>
            <div className="flex flex-col gap-3">
              {omitted.map((entry) => {
                const cat = WIDGET_CATALOG[entry.kind];
                if (!cat) return null;
                return (
                  <Card key={entry.id} className="flex min-h-0 flex-col gap-2 p-3" aria-labelledby={`drawer-widget-${entry.id}`}>
                    <div className="flex items-center gap-2">
                      <h2 id={`drawer-widget-${entry.id}`} className="flex-1 text-sm font-semibold">{cat.title}</h2>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="pointer-coarse:size-11"
                        aria-label={`close ${cat.title}`}
                        onClick={() => handleClose(entry.id)}
                      >
                        <X aria-hidden="true" />
                      </Button>
                    </div>
                    <div className="flex min-h-0 flex-col">
                      {cat.render(widgetProps(entry))}
                    </div>
                  </Card>
                );
              })}
            </div>
          </SheetContent>
        </Sheet>
      ) : null}
      {minimizedEntries.length > 0 ? (
        <div
          className="pointer-events-none fixed right-3 z-41 flex flex-col gap-1.5 overflow-auto"
          style={{
            top: "calc(var(--aila-chrome-height, 48px) + var(--space-2))",
            maxHeight: "calc(100dvh - var(--aila-chrome-height, 48px) - var(--statusbar-h, 0px) - var(--space-4))",
          }}
        >
          {minimizedEntries.map((entry) => {
            const cat = WIDGET_CATALOG[entry.kind];
            const title = cat?.title ?? entry.kind;
            return (
              <Card
                key={entry.id}
                size="sm"
                className="pointer-events-auto flex-row items-center gap-1.5 rounded-lg p-1.5 pl-2 shadow-lg"
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 max-w-[180px] truncate font-mono text-[13px] font-normal uppercase tracking-[0.08em] pointer-coarse:h-11"
                  onClick={() => restore(entry.id)}
                  aria-label={`restore ${title}`}
                  title={`restore ${title}`}
                >
                  {title}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0 text-muted-foreground pointer-coarse:size-11"
                  onClick={() => handleClose(entry.id)}
                  aria-label={`close ${title}`}
                  title={`close ${title}`}
                >
                  <X />
                </Button>
              </Card>
            );
          })}
        </div>
      ) : null}
    </>
  );
}
