// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { AuditEventDetail } from "./AuditEventDetail";

afterEach(cleanup);

describe("AuditEventDetail", () => {
  it("renders the action summary, status, and human-first detail", () => {
    const fingerprint = "a".repeat(64);
    render(
      <AuditEventDetail
        row={{ user_id: "operator", action: "updated", target: "workspace", status: "success", created_at: "not-a-date" }}
        value={{ change_summary: "Added a target", fingerprint }}
      />,
    );

    expect(screen.getByText("operator")).toBeTruthy();
    expect(screen.getByText("workspace")).toBeTruthy();
    expect(screen.getByText("success")).toBeTruthy();
    expect(screen.getByText(/not-a-date/)).toBeTruthy();
    expect(screen.getByText("Change summary")).toBeTruthy();
    expect(screen.getByText("Added a target")).toBeTruthy();
    expect(screen.queryByText(fingerprint)).toBeNull();
  });
});
