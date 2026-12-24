import { describe, expect, it } from "vitest";

import { DEFAULT_LAYOUT, parseLayout, serializeLayout } from "./layout";
import { WIDGET_KINDS } from "./types";

describe("widget layout opt-in behavior", () => {
  it("keeps every catalog widget hidden until an operator enables it", () => {
    expect(DEFAULT_LAYOUT.widgets.map((widget) => widget.kind).sort()).toEqual([...WIDGET_KINDS].sort());
    expect(DEFAULT_LAYOUT.widgets.every((widget) => widget.hidden === true)).toBe(true);
  });

  it.each([null, "", "not json", "{}"])("does not mount widgets for missing or malformed layout %j", (stored) => {
    const layout = parseLayout(stored);
    expect(layout.widgets).toHaveLength(WIDGET_KINDS.length);
    expect(layout.widgets.every((widget) => widget.hidden === true)).toBe(true);
  });

  it("preserves explicitly enabled widgets while backfilling all others hidden", () => {
    const saved = {
      version: 1 as const,
      widgets: [{ id: "clock", kind: "clock" as const, side: "right" as const, order: 0, hidden: false }],
    };
    const layout = parseLayout(serializeLayout(saved));

    expect(layout.widgets.find((widget) => widget.kind === "clock")?.hidden).toBe(false);
    expect(layout.widgets.filter((widget) => widget.kind !== "clock").every((widget) => widget.hidden === true)).toBe(true);
  });
});
