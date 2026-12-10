// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { semanticCell } from "./badges";
import type { ColumnKind } from "./badges";

afterEach(cleanup);

describe("semanticCell missing values", () => {
  it("renders the missing marker before status, time, severity, or cost conversion", () => {
    const kinds: ColumnKind[] = ["status", "time", "severity", "cost"];
    for (const kind of kinds) {
      for (const value of [null, undefined, "", " \t"]) {
        const { container, unmount } = render(<>{semanticCell(kind, value)}</>);
        expect(container.textContent).toBe("\u2014");
        expect(container.querySelector(".status-badge")).toBeNull();
        unmount();
      }
    }
  });

  it("still formats an actual zero cost", () => {
    const { container } = render(<>{semanticCell("cost", 0)}</>);
    expect(container.textContent).toBe("$0.0000");
  });
});
