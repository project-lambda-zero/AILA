import type { CSSProperties } from "react";

import "../../ui/ui.css";
import "./xray.css";

// The five X-Ray layouts, switched by canonical tabs or number keys 1-5.
export type XRayView = "overview" | "records" | "graphs" | "oracle" | "finding";

export const VIEWS = [
  ["overview", "overview"],
  ["records", "records"],
  ["graphs", "graphs"],
  ["oracle", "oracle"],
  ["finding", "finding"],
] as const satisfies readonly (readonly [id: XRayView, label: string])[];

export const VIEW_INDEX = { overview: 1, records: 2, graphs: 3, oracle: 4, finding: 5 } as const satisfies Record<XRayView, number>;

export const KEY_TO_VIEW = { "1": "overview", "2": "records", "3": "graphs", "4": "oracle", "5": "finding" } as const satisfies Record<string, XRayView>;

export function isViewKey(key: string): key is keyof typeof KEY_TO_VIEW {
  return Object.hasOwn(KEY_TO_VIEW, key);
}

function isView(seg: string): seg is XRayView {
  return Object.hasOwn(VIEW_INDEX, seg);
}

// section may carry a registry-slug prefix ("xray" from openNamedPage, or a
// sub-intent like "xray:records"); validate the last segment against the
// view vocabulary and fall back to the default overview.
export function parseView(section: string | null): XRayView {
  const seg = (section ?? "overview").split(":").pop() ?? "overview";
  return isView(seg) ? seg : "overview";
}

// Ordered pane ids per layout -- h/k and l/j cycle focus through these.
export type LayoutPanes = Readonly<Record<XRayView, readonly string[]>>;

// Overview drawers share a responsive region beside/below the transcript.
// Each has a native disclosure button and a separate pinned state.
export const OVERVIEW_DRAWERS = ["brief", "records", "engine", "activity"] as const satisfies readonly string[];
export type OverviewDrawer = (typeof OVERVIEW_DRAWERS)[number];

export function isOverviewDrawer(id: string): id is OverviewDrawer {
  return OVERVIEW_DRAWERS.some((d) => d === id);
}

export const SHORTCUTS = [
  ["1 - 5", "switch layout"],
  ["h / k", "focus previous pane"],
  ["l / j", "focus next pane"],
  ["f", "zoom / unzoom focused pane"],
  ["P", "pin / unpin a drawer"],
  ["p", "pause / resume the run"],
  ["?", "toggle this help"],
  ["/ · Ctrl/Cmd+K", "command palette"],
  ["Esc", "close zoom / help / palette"],
] as const satisfies readonly (readonly [key: string, action: string])[];

// Per-pane focus, zoom, and responsive classes, spread onto each Panel as
// {...pv(id)}. CSS classes serve every panel implementation; the canonical
// X-Ray Panel also exposes semantic focus and inline geometry directly.
export interface PaneProps {
  focused: boolean;
  style?: CSSProperties;
  className?: string;
}
export type PaneView = (id: string, className?: string) => PaneProps;

// Shared responsive grid for the four-pane layouts.
export const grid2 = "xray-grid-2";
