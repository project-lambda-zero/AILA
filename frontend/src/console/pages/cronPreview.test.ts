import { describe, expect, it } from "vitest";

import { formatFireTime, humanizeCron, nextRuns, parseCron, weekdayNames } from "./cronPreview";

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

    expect(runs.map((date) => formatFireTime(date, "en-US"))).toEqual([
      "12/18/2026, 09:00 UTC",
      "12/25/2026, 09:00 UTC",
      "01/01/2027, 09:00 UTC",
    ]);
    expect(humanizeCron("30 10 * * 1-5", { locale: "en-US" })).toBe("every weekday at 10:30 UTC");
    expect(nextRuns("not cron", 1, from)).toEqual([]);
  });

  it("provides weekday labels through Intl instead of fixed English abbreviations", () => {
    expect(weekdayNames("en-US")).toEqual(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);
    expect(weekdayNames("fr-FR")[1]).toBe("lun.");
  });
});
