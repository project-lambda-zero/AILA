import { describe, expect, it } from "vitest";

import { THEMES, slugifyTheme } from "./theme";

describe("theme previews", () => {
  it("uses a matching semantic preview token for every theme", () => {
    for (const [name, , , preview] of THEMES) {
      expect(preview).toBe(`var(--theme-preview-${slugifyTheme(name)})`);
    }
  });
});
