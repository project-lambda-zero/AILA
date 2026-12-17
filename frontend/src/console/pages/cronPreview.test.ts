import { describe, expect, it } from "vitest";

import { formatFireTime, humanizeCron, nextRuns, parseCron } from "./cronPreview";

describe("cronPreview", () => {
  it("parses the supported five-field cron dialect and rejects malformed fields", () => {
    expect(parseCron("*/15 9-17 * * 1-5")?.minute.has(45)).toBe(true);
    expect(parseCron("0 9 * * 7")?.dow.has(0)).toBe(true);
    expect(parseCron("0 9 * *")).toBeNull();
    expect(parseCron("61 9 * * *")).toBeNull();
    expect(parseCron("*/0 9 * * *")).toBeNull();
    expect(parseCron("0 9 * MON *")).toBeNull();
  });

  it("uses cron day-of-month/day-of-week OR semantics and advances whole UTC minutes", () => {
    const from = new Date("2026-12-17T08:00:30Z");
    const runs = nextRuns("0 9 15 * 5", 3, from);

    expect(runs.map(formatFireTime)).toEqual([
      "2026-12-18 09:00 utc",
      "2026-12-25 09:00 utc",
      "2027-01-01 09:00 utc",
    ]);
    expect(humanizeCron("30 10 * * 1-5")).toBe("every weekday at 10:30 utc");
    expect(nextRuns("not cron", 1, from)).toEqual([]);
  });
});
