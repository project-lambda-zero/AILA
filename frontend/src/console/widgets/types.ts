/** Widget subsystem contract (req 32).
 *
 * A widget is a compact surface that renders live platform state. When an
 * operator explicitly enables one, the host positions its ConsoleWindow around
 * the focused workstream using the live shell geometry; each widget component
 * renders BODY content only and reads its own live data source. The persisted
 * layout (`WidgetLayout`) is a client-owned array stored verbatim through
 * `PUT /widgets/layout`. */

import type { JSX } from "react";

import type { WindowRect } from "../window";

/** Canonical kind order for the admin editor + missing-kind backfill, and the
 * single source of the `WidgetKind` union. `catalog.tsx` keys its catalog by
 * `Record<WidgetKind, ...>`, so adding a kind here forces a catalog entry. */
export const WIDGET_KINDS = [
  "bound-case",
  "queue-depth",
  "budget",
  "recent-findings",
  "mcp-health",
  "dante-actions",
  "clock",
] as const;

export type WidgetKind = (typeof WIDGET_KINDS)[number];

export type WidgetSide = "left" | "right" | "top" | "bottom";

/** One entry in the persisted layout. `id` is stable and unique; the default
 * layout uses one instance per kind, so `id === kind`. `rect` is optional and
 * is NOT persisted by the live host (drag is ephemeral); it is tolerated on
 * read so a hand-edited layout with explicit geometry still loads. */
export interface WidgetLayoutEntry {
  id: string;
  kind: WidgetKind;
  side: WidgetSide;
  order: number;
  rect?: WindowRect;
  minimized?: boolean;
  hidden?: boolean;
}

export interface WidgetLayout {
  version: 1;
  widgets: WidgetLayoutEntry[];
}

/** Props every widget body receives from the host. Widgets read their own live
 * data; the host only threads the current module context + a page opener so a
 * widget can deep-link into a module surface (e.g. recent-findings row -> the
 * owning module's findings page). */
export interface WidgetProps {
  moduleId: string;
  boundId: string | null;
  onOpenPage: (module: string, section: string, label: string, investigationId?: string | null) => void;
  onUnbind?: () => void;
  /** Minimize the widget and return focus to the visible workstream composer. */
  onReviewInChat?: () => void;
}

/** Catalog metadata + renderer for one widget kind. `canFullscreen` is false
 * for the compact fixed-size widgets (clock, budget, bound-case) per spec. */
export interface WidgetCatalogEntry {
  kind: WidgetKind;
  title: string;
  canFullscreen: boolean;
  defaultSize: { w: number; h: number };
  render: (props: WidgetProps) => JSX.Element;
}

const SIDES: readonly WidgetSide[] = ["left", "right", "top", "bottom"] as const;

export function isWidgetKind(v: unknown): v is WidgetKind {
  return typeof v === "string" && (WIDGET_KINDS as readonly string[]).includes(v);
}

export function isWidgetSide(v: unknown): v is WidgetSide {
  return typeof v === "string" && (SIDES as readonly string[]).includes(v);
}
