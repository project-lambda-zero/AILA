import { describe, expect, it } from "vitest";

import { parseCveRows, parseTargetRows, parseWorkspaceRows } from "./intake";

describe("intake response boundaries", () => {
  it("rejects malformed picker arrays instead of converting them to empty lists", () => {
    expect(() => parseWorkspaceRows({})).toThrow(/Invalid workspace list response/);
    expect(() => parseWorkspaceRows([{ id: "ws-1" }])).toThrow(/name must be a non-empty string/);
    expect(() => parseTargetRows(null)).toThrow(/Invalid target list response/);
    expect(() => parseTargetRows([{ id: "target-1", display_name: "Target" }])).toThrow(/kind must be a non-empty string/);
    expect(() => parseCveRows({ data: [] })).toThrow(/Invalid CVE list response/);
    expect(() => parseCveRows([{ id: "cve-row", cve_id: "CVE-2026-0001", source: "nvd", title: "Title", description: [], cwe_ids: [] }])).toThrow(/description must be a string/);
  });

  it("retains valid typed rows and supplies empty optional CVE arrays", () => {
    expect(parseTargetRows([{ id: "target-1", display_name: "Target", kind: "cve", workspace_id: "ws-1" }])).toEqual([
      { id: "target-1", display_name: "Target", kind: "cve", workspace_id: "ws-1" },
    ]);
    expect(parseWorkspaceRows([{ id: "ws-1", name: "Workspace", status: "active" }])).toEqual([
      { id: "ws-1", name: "Workspace", status: "active" },
    ]);
    expect(parseCveRows([{ id: "row-1", cve_id: "CVE-2026-0001", source: "nvd", title: "Title", description: "Description" }])[0].cwe_ids).toEqual([]);
  });
});
