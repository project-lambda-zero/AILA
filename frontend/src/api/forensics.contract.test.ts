import { describe, expect, it } from "vitest";

import { parseArtifactPage, parseEvidencePage, parseRows, parseStructuredAnalysis } from "./forensics";

const identity = (row: Record<string, unknown>): Record<string, unknown> => row;

describe("forensics response contracts", () => {
  it.each([null, 42, "empty", {}, [null], [{} , "corrupt"]])("rejects malformed rows instead of returning partial evidence: %j", (raw) => {
    expect(() => parseRows(raw, identity, "solid evidence")).toThrow(/Malformed forensics solid evidence/);
  });

  it("identifies the exact malformed row", () => {
    expect(() => parseRows([{ id: "valid" }, null], identity, "findings")).toThrow(/findings\[1\]/);
  });

  it("keeps a valid empty array as the only clean empty result", () => {
    expect(parseRows([], identity)).toEqual([]);
  });

  it.each([
    ["evidence", parseEvidencePage],
    ["artifact", parseArtifactPage],
  ] as const)("requires an object envelope and item array for %s pages", (_name, parse) => {
    expect(() => parse(null)).toThrow(/expected an object/);
    expect(() => parse({ items: {} })).toThrow(/expected a JSON array/);
    expect(() => parse({ items: [{}, 7] })).toThrow(/\[1\]/);
    expect(parse({ items: [], total: 0 })).toEqual({ items: [], total: 0 });
  });

  it("rejects malformed structured sections rather than dropping records", () => {
    expect(() => parseStructuredAnalysis({ hosts: [{ ip: "host-a" }, null] }, ["hosts"], null)).toThrow(/section hosts\[1\]/);
    expect(parseStructuredAnalysis({}, ["hosts"], null)).toEqual({ stats: null, sections: { hosts: [] } });
  });
});
