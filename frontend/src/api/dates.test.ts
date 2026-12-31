import { describe, expect, it } from "vitest";

import { formatApiDate, parseApiDate } from "./dates";

describe("API date semantics", () => {
  it.each([
    ["2026-12-16 09:23:09", "2026-12-16T09:23:09.000Z"],
    ["2026-12-16T09:23:09", "2026-12-16T09:23:09.000Z"],
    ["2026-12-16 09:23", "2026-12-16T09:23:00.000Z"],
  ])("treats timezone-less ISO datetime %s as UTC", (value, expected) => {
    expect(parseApiDate(value)?.toISOString()).toBe(expected);
  });

  it("treats a date-only API value as midnight UTC", () => {
    expect(parseApiDate("2026-12-16")?.toISOString()).toBe("2026-12-16T00:00:00.000Z");
  });

  it("keeps Unix-second timestamps and rejects invalid values", () => {
    expect(parseApiDate(0)?.toISOString()).toBe("1970-01-01T00:00:00.000Z");
    expect(parseApiDate("not-a-date")).toBeNull();
    expect(formatApiDate("not-a-date")).toBe("not-a-date");
  });

  it("formats timezone-less and offset forms of one instant identically", () => {
    const withoutZone = "2026-12-16 09:23:09";
    const withOffset = "2026-12-16T10:23:09+01:00";

    expect(formatApiDate(withoutZone, "timestamp")).toBe("16 Dec 2026, 09:23:09 UTC");
    expect(formatApiDate(withoutZone, "timestamp")).toBe(formatApiDate(withOffset, "timestamp"));
    expect(formatApiDate(withoutZone, "datetime")).toBe(formatApiDate(withOffset, "datetime"));
    expect(formatApiDate(withoutZone, "long")).toBe(formatApiDate(withOffset, "long"));
  });
});
