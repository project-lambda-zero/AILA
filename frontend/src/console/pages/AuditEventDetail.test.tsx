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
        row={{ user_id: "operator-id", user_name: "operator", action: "updated", target: "workspace", status: "success", created_at: "not-a-date" }}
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

  it("uses display names, humanized actions, and canonical UTC for offset timestamps", () => {
    const actorId = "3f6aaf82-92ca-4fa5-9c2c-e5481a07a6bc";
    const { container } = render(
      <AuditEventDetail
        row={{
          user_id: actorId,
          user_name: "alice",
          action: "create_api_key",
          target: "workspace",
          status: "success",
          created_at: "2026-12-21T10:15:30+05:30",
        }}
        value={{}}
      />,
    );

    expect(container.textContent).toContain("alice create api key workspace");
    expect(container.textContent).toContain("21 Dec 2026, 04:45:30 UTC");
    expect(container.textContent).not.toContain(actorId);
    expect(container.textContent).not.toContain("create_api_key");
  });

  it("uses System only for system ids and hides unknown actor UUIDs", () => {
    const actorId = "3f6aaf82-92ca-4fa5-9c2c-e5481a07a6bc";
    const row = { action: "create_api_key", target: "workspace", status: "success" };
    const { container, rerender } = render(
      <AuditEventDetail row={{ ...row, user_id: "__system__" }} value={{}} />,
    );
    expect(container.textContent).toContain("System create api key");

    rerender(<AuditEventDetail row={{ ...row, user_id: actorId }} value={{}} />);
    expect(container.textContent).toContain("Unknown actor create api key");
    expect(container.textContent).not.toContain(actorId);
  });
});
