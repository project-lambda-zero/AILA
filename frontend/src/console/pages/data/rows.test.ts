import { describe, expect, it } from "vitest";

import { cellText } from "./rows";

describe("cellText missing values", () => {
  it.each([null, undefined, "", " \t\n"])("renders %s as the missing marker", (value) => {
    expect(cellText(value)).toBe("\u2014");
  });

  it("keeps meaningful zero and false values visible", () => {
    expect(cellText(0)).toBe("0");
    expect(cellText(false)).toBe("false");
  });
});
