// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import BoundCaseWidget from "./BoundCaseWidget";

vi.mock("../../api/hooks", () => ({
  useInvestigations: () => ({
    data: [{
      id: "abcd-1234",
      title: "Bound investigation",
      status: "running",
      phase: null,
      updated_at: "2026-12-16T10:00:00Z",
      branch_count: 2,
    }],
    isLoading: false,
    isError: false,
  }),
}));

afterEach(cleanup);

describe("BoundCaseWidget module presentation", () => {
  it("uses canonical module labels while preserving short case codes", () => {
    const props = { boundId: "abcd-1234", onOpenPage: vi.fn() };
    const view = render(<BoundCaseWidget {...props} moduleId="vr" />);

    expect(screen.getByText("vulnerability research")).toBeTruthy();
    expect(screen.getByText("VR-ABCD")).toBeTruthy();
    expect(screen.queryByText("vr")).toBeNull();
    expect(screen.getByText("running")).toHaveClass("type-label");
    expect(screen.getByText("running").className).not.toContain("text-[11px]");

    view.rerender(<BoundCaseWidget {...props} moduleId="pentest" />);
    expect(screen.getByText("Agent Endpoint Tests")).toBeTruthy();
    expect(screen.getByText("PEN-ABCD")).toBeTruthy();
    expect(screen.queryByText("pentest")).toBeNull();
  });

  it("invokes the supplied unbind action from its named control", () => {
    const onUnbind = vi.fn();
    render(
      <BoundCaseWidget
        moduleId="vr"
        boundId="abcd-1234"
        onOpenPage={vi.fn()}
        onUnbind={onUnbind}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "unbind" }));
    expect(onUnbind).toHaveBeenCalledTimes(1);
  });
});
