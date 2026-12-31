// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { semanticCell } from "./badges";
import type { ColumnKind } from "./badges";

afterEach(cleanup);

describe("semanticCell missing values", () => {
  it("renders the missing marker before status, time, or severity conversion", () => {
    const kinds: ColumnKind[] = ["status", "time", "severity"];
    for (const kind of kinds) {
      for (const value of [null, undefined, "", " \t"]) {
        const { container, unmount } = render(<>{semanticCell(kind, value)}</>);
        expect(container.textContent).toBe("\u2014");
        unmount();
      }
    }
  });

  it.each([null, undefined, "", " \t"])("marks a missing cost as Unpriced for %s", (value) => {
    expect(semanticCell("cost", value)).toBe("Unpriced");
  });

  it("keeps configured zero distinct from missing pricing", () => {
    expect(semanticCell("cost", 0)).toBe("$0");
  });
});

describe("semanticCell lifecycle tones", () => {
  it("distinguishes a deliberate pause from an unhealthy stall", () => {
    const paused = render(<>{semanticCell("status", "paused")}</>);
    const stalled = render(<>{semanticCell("status", "stalled")}</>);
    expect(paused.container.firstElementChild?.className).toContain("status-info");
    expect(paused.container.firstElementChild?.className).toContain("type-code");
    expect(paused.container.firstElementChild?.className).not.toContain("text-[13px]");
    expect(stalled.container.firstElementChild?.className).toContain("status-warn");
  });
});

describe("semanticCell timestamp formatting", () => {
  it.each([
    ["2026-12-16T09:23:09.123Z", "16 Dec 2026, 09:23:09 UTC"],
    ["2026-12-16T10:23:09+01:00", "16 Dec 2026, 09:23:09 UTC"],
    ["2026-12-16 09:23:09", "16 Dec 2026, 09:23:09 UTC"],
    [0, "01 Jan 1970, 00:00:00 UTC"],
  ])("formats %s as a readable UTC timestamp", (value, expected) => {
    const { container } = render(<>{semanticCell("time", value)}</>);
    expect(container.textContent).toBe(expected);
    expect(container.querySelector("time")?.getAttribute("datetime")).toBeTruthy();
  });

  it("leaves an invalid timestamp visible instead of fabricating a date", () => {
    const { container } = render(<>{semanticCell("time", "not-a-date")}</>);
    expect(container.textContent).toBe("not-a-date");
    expect(container.querySelector("time")).toBeNull();
  });
});

describe("semanticCell cost precision", () => {
  it.each([
    [1, "$1.00"],
    [0.25, "$0.25"],
    [0.000012345, "$0.00001235"],
    [0.0000001, "$1.00e-7"],
    [Number.NaN, "Unknown"],
    [Number.POSITIVE_INFINITY, "Unknown"],
  ])("formats %s without rounding real spend to zero", (value, expected) => {
    expect(semanticCell("cost", value)).toBe(expected);
  });
});
