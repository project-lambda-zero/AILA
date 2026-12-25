import { describe, expect, it } from "vitest";

import {
  parseCveRows,
  parseProjectFindingsEnvelope,
  parseProjectListEnvelope,
  parseTargetRows,
  parseWorkspaceRows,
} from "./intake";

const PROJECT = {
  id: "project-1",
  name: "Project",
  cve_id: "CVE-2026-0001",
  status: "created",
  workspace_id: "ws-1",
  target_id: "target-1",
  patched_target_id: null,
  finding_count: 0,
  operator_id: null,
  latest_disclosure_status: null,
  disclosure_submission_count: 0,
  created_at: null,
  analysis_system_id: 1,
  poc_system_id: null,
};

const FINDING = {
  id: "finding-1",
  project_id: "project-1",
  crash_type: null,
  root_cause: "",
  vulnerable_function: "parse",
  disclosure_status: "new",
  assigned_cve_id: null,
  cvss_score: null,
  cwe_id: null,
  evidence_count: 0,
  workflow_state: "new",
};

describe("VR intake response boundaries", () => {
  it("requires project list data and complete pagination metadata", () => {
    expect(parseProjectListEnvelope({ data: [PROJECT], meta: { total: 1, offset: 0, limit: 20 } }).data[0].id).toBe("project-1");
    expect(() => parseProjectListEnvelope({ data: [] })).toThrow(/Invalid VR project list meta response/);
    expect(() => parseProjectListEnvelope({ data: {}, meta: { total: 0, offset: 0, limit: 20 } })).toThrow(/VR project list data.*expected an array/);
    expect(() => parseProjectListEnvelope({ data: [], meta: { total: "0", offset: 0, limit: 20 } })).toThrow(/total must be a finite number/);
  });

  it("rejects malformed picker arrays instead of converting them to empty lists", () => {
    expect(() => parseWorkspaceRows({})).toThrow(/Invalid workspace list response/);
    expect(() => parseWorkspaceRows([{ id: "ws-1" }])).toThrow(/name must be a non-empty string/);
    expect(() => parseTargetRows(null)).toThrow(/Invalid target list response/);
    expect(() => parseTargetRows([{ id: "target-1", display_name: "Target" }])).toThrow(/kind must be a non-empty string/);
    expect(() => parseCveRows({ data: [] })).toThrow(/Invalid CVE list response/);
    expect(() => parseCveRows([{ id: "cve-row", cve_id: "CVE-2026-0001", source: "nvd", title: "Title", description: [], cwe_ids: [] }])).toThrow(/description must be a string/);
  });

  it("retains valid typed rows and rejects malformed finding pages", () => {
    expect(parseTargetRows([{ id: "target-1", display_name: "Target", kind: "cve", workspace_id: "ws-1" }])).toEqual([
      { id: "target-1", display_name: "Target", kind: "cve", workspace_id: "ws-1" },
    ]);
    expect(parseCveRows([{ id: "row-1", cve_id: "CVE-2026-0001", source: "nvd", title: "Title", description: "Description" }])[0].cwe_ids).toEqual([]);
    expect(parseProjectFindingsEnvelope({ data: [FINDING], meta: { total: 1, offset: 0, limit: 20 } }).data[0].id).toBe("finding-1");
    expect(() => parseProjectFindingsEnvelope({ data: [FINDING], meta: null })).toThrow(/VR project findings meta/);
  });
});
