import { describe, expect, it } from "vitest";

import { formatMatchCount, turnProse, type MatchCountMessages } from "./parsers";

const PSEUDO_POLISH: MatchCountMessages = {
  one: "{count} ‑one‑",
  few: "{count} ‑few‑",
  many: "{count} ‑many‑",
  other: "{count} ‑other‑",
};

describe("X-Ray match summaries", () => {
  it("uses complete singular and plural messages", () => {
    expect(formatMatchCount(1, "en")).toBe("1 match");
    expect(formatMatchCount(2, "en")).toBe("2 matches");
  });

  it("supports one/few/many/other translations and locale-formatted counts", () => {
    expect(formatMatchCount(1, "pl", PSEUDO_POLISH)).toBe("1 ‑one‑");
    expect(formatMatchCount(2, "pl", PSEUDO_POLISH)).toBe("2 ‑few‑");
    expect(formatMatchCount(5, "pl", PSEUDO_POLISH)).toBe("5 ‑many‑");
    expect(formatMatchCount(1500, "en", { other: "≈{count} matches≈" })).toBe("≈1,500 matches≈");
  });

  it("uses the translation template in transcript prose", () => {
    expect(turnProse({
      id: "m1",
      investigation_id: "i1",
      sender_kind: "agent",
      payload_kind: "text",
      payload: { tool: "search", match_count: 2 },
    }, "pl", PSEUDO_POLISH)).toBe("search -- 2 ‑few‑");
  });
});
