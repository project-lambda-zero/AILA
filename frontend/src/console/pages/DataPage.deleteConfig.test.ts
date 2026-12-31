import { describe, expect, it } from "vitest";

import { PAGE_CONFIGS } from "./configs";
import type { PageConfig } from "./data/types";

const configs: Record<string, PageConfig> = PAGE_CONFIGS;

describe("declarative delete consequences", () => {
  it("declares an accurate action, outcome, and recovery path for every generic DELETE config", () => {
    const deletable = Object.entries(configs).filter(([, config]) => config.delete);
    expect(deletable.length).toBeGreaterThan(0);
    for (const [key, config] of deletable) {
      expect(config.deleteConsequence, `${key} must declare its DELETE outcome`).toBeDefined();
      expect(config.deleteConsequence?.actionLabel.trim().length, key).toBeGreaterThan(0);
      expect(config.deleteConsequence?.consequence.trim().length, key).toBeGreaterThan(0);
      expect(config.deleteConsequence?.recovery.trim().length, key).toBeGreaterThan(0);
    }
    expect(configs["malware:workspaces"].deleteConsequence?.actionLabel).toBe("Archive workspace");
    expect(configs["vr:patterns"].deleteConsequence?.consequence).toContain("permanently deletes");
    expect(configs["admin:automation"].deleteConsequence?.consequence).toContain("tombstones");
  });
});
