import { describe, expect, it } from "vitest";

import { findingLifecycleStatus } from "./FindingView";

describe("findingLifecycleStatus", () => {
  it.each([
    ["running", "Running · Awaiting quorum"],
    ["awaiting_review", "Review · Awaiting quorum"],
    ["completed", "Completed · 2 outcomes ratified"],
    ["failed", "Failed · No quorum pending"],
    ["cancelled", "Cancelled · No quorum pending"],
    ["abandoned", "Abandoned · No quorum pending"],
    ["stalled", "Stalled · Recovery required"],
    ["future-status", "Status unknown"],
  ])("maps %s honestly", (status, expected) => {
    expect(findingLifecycleStatus({ status, outcome_count: 2 })).toBe(expected);
  });

  it("reserves quorum language for nonterminal investigations", () => {
    for (const status of ["failed", "cancelled", "abandoned", "unknown"]) {
      expect(findingLifecycleStatus({ status, outcome_count: 0 })).not.toContain("Awaiting quorum");
    }
  });
});
