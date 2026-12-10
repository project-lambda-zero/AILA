import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { structuredSummary, StructuredData } from "./StructuredData";

afterEach(cleanup);

describe("StructuredData", () => {
  it("renders nested objects and arrays as labeled fields instead of JSON", () => {
    render(<StructuredData label="Execution details" value={{
      max_requests: 10,
      verified: true,
      evidence: [{ id: "evidence-1", quote: "response contained the marker", bytes: 128 }],
    }} />);

    expect(screen.getByLabelText("Execution details")).toBeTruthy();
    expect(screen.getByRole("table", { name: "Execution details evidence" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "ID" })).toBeTruthy();
    expect(screen.getByText("Max requests")).toBeTruthy();
    expect(screen.getByText("10")).toBeTruthy();
    expect(screen.getByText("Yes")).toBeTruthy();
    expect(screen.getByText("evidence-1")).toBeTruthy();
    expect(screen.getByText("response contained the marker")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Bytes" }).getAttribute("style")).toContain("text-align: right");
    expect(screen.getByText("128").closest("td")?.getAttribute("style")).toContain("text-align: right");
  });

  it("parses evidence JSON and hides internal identifiers while retaining public IDs", () => {
    const findingId = "123e4567-e89b-42d3-a456-426614174000";
    const artifactId = "123e4567-e89b-42d3-a456-426614174001";
    const previousFindingId = "b".repeat(64);
    const fingerprint = "a".repeat(64);
    render(<StructuredData label="Observed technology" value={{
      "observation: technology.observed": "React",
      finding_id: findingId,
      previous_finding_id: previousFindingId,
      cve_id: "CVE-2026-1234",
      fingerprint,
      quote: JSON.stringify({ evidence_class: "technology", artifact_id: artifactId, version: "19.2.0" }),
    }} />);

    expect(screen.getByText("Technology observed")).toBeTruthy();
    expect(screen.getByText("CVE ID")).toBeTruthy();
    expect(screen.getByText("CVE-2026-1234")).toBeTruthy();
    expect(screen.getByText("Evidence class")).toBeTruthy();
    expect(screen.getByText("technology")).toBeTruthy();
    expect(screen.getByText("Version")).toBeTruthy();
    expect(screen.getByText("19.2.0")).toBeTruthy();
    expect(screen.queryByText(findingId)).toBeNull();
    expect(screen.queryByText(artifactId)).toBeNull();
    expect(screen.queryByText(previousFindingId)).toBeNull();
    expect(screen.queryByText(fingerprint)).toBeNull();
    expect(screen.queryByText(/"evidence_class"/)).toBeNull();
  });

  it("summarizes JSON containers at the depth limit instead of dumping them", () => {
    render(<StructuredData depth={8} value={'{"evidence_class":"technology","technology":"React"}'} />);
    expect(screen.getByText("2 fields")).toBeTruthy();
    expect(screen.queryByText(/evidence_class|\{"/)).toBeNull();
  });

  it("derives concise trace summaries from actual fields", () => {
    expect(structuredSummary({ title: "Authentication bypass" })).toBe("Authentication bypass");
    expect(structuredSummary({ content: { nested: true } })).toBe("1 fields");
    expect(structuredSummary(["one", "two"])).toBe("2 items");
  });
});
