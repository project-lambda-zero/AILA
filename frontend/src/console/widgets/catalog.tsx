/** Widget catalog (req 32): kind -> metadata + renderer.
 *
 * The single source of truth for which widget kinds exist, their chrome
 * affordances (fullscreen only where the body benefits from the space), their
 * desired readable dock size, and the component that renders each. The host
 * reads this to mount stable dock/list surfaces; the admin editor reads it to
 * list every kind with a title. */

import type { JSX } from "react";

import BoundCaseWidget from "./BoundCaseWidget";
import BudgetWidget from "./BudgetWidget";
import ClockWidget from "./ClockWidget";
import DanteActionsWidget from "./DanteActionsWidget";
import McpHealthWidget from "./McpHealthWidget";
import QueueDepthWidget from "./QueueDepthWidget";
import RecentFindingsWidget from "./RecentFindingsWidget";
import type { WidgetCatalogEntry, WidgetKind, WidgetProps } from "./types";

export const WIDGET_CATALOG: Record<WidgetKind, WidgetCatalogEntry> = {
  "bound-case": {
    kind: "bound-case",
    title: "Bound case",
    canFullscreen: false,
    defaultSize: { w: 300, h: 190 },
    render: (p: WidgetProps): JSX.Element => <BoundCaseWidget {...p} />,
  },
  "queue-depth": {
    kind: "queue-depth",
    title: "Queue depth",
    canFullscreen: true,
    defaultSize: { w: 300, h: 240 },
    render: (p: WidgetProps): JSX.Element => <QueueDepthWidget {...p} />,
  },
  budget: {
    kind: "budget",
    title: "Budget",
    canFullscreen: false,
    defaultSize: { w: 290, h: 172 },
    render: (p: WidgetProps): JSX.Element => <BudgetWidget {...p} />,
  },
  "recent-findings": {
    kind: "recent-findings",
    title: "Recent findings",
    canFullscreen: true,
    defaultSize: { w: 340, h: 300 },
    render: (p: WidgetProps): JSX.Element => <RecentFindingsWidget {...p} />,
  },
  "mcp-health": {
    kind: "mcp-health",
    title: "MCP health",
    canFullscreen: true,
    defaultSize: { w: 340, h: 280 },
    render: (p: WidgetProps): JSX.Element => <McpHealthWidget {...p} />,
  },
  "dante-actions": {
    kind: "dante-actions",
    title: "Dante actions",
    canFullscreen: false,
    defaultSize: { w: 320, h: 240 },
    render: (p: WidgetProps): JSX.Element => <DanteActionsWidget {...p} />,
  },
  clock: {
    kind: "clock",
    title: "Clock",
    canFullscreen: false,
    defaultSize: { w: 220, h: 112 },
    render: (p: WidgetProps): JSX.Element => <ClockWidget {...p} />,
  },
};
