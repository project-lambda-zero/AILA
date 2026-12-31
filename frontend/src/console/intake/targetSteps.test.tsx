// @vitest-environment jsdom
/** Regression for issue #355: the intake target picker must show the backend
 * analysis_state_message for failed targets, and only for failed targets.
 *
 * Renders the real TargetSteps step body with the real malware intake config.
 * Only callbacks are stubbed. Synthetic fixtures only. */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TargetRow } from "../../api/intake";
import { INTAKE } from "./config";
import { TargetSteps } from "./targetSteps";
import type { TargetStepsProps } from "./targetSteps";

const FAILURE_MESSAGE = "synthetic sandbox timed out after 300s";

function row(overrides: Partial<TargetRow>): TargetRow {
  return {
    id: "target-1",
    display_name: "synthetic-sample",
    kind: "pe_sample",
    workspace_id: "ws-1",
    workspace_name: "synthetic-workspace",
    analysis_state: "ready",
    analysis_state_message: null,
    ...overrides,
  };
}

function renderPicker(matches: TargetRow[], overrides: Partial<TargetStepsProps> = {}) {
  const cfg = INTAKE.malware;

  return render(
    <TargetSteps
      cfg={cfg}
      step={1}
      kind="pe_sample"
      kd={cfg.kinds[0]}
      hasInv={false}
      invKind=""
      setInvKind={vi.fn()}
      auto={false}
      setAuto={vi.fn()}
      budget="5"
      setBudget={vi.fn()}
      budgetError={null}
      question=""
      setQuestion={vi.fn()}
      targetId={null}
      targetName=""
      targetLine=""
      targetSearch=""
      setTargetSearch={vi.fn()}
      workspaceFilter=""
      setWorkspaceFilter={vi.fn()}
      workspaceRows={[]}
      targetsState={{ isLoading: false, isError: false, matches }}
      onPickKind={vi.fn()}
      onPickTarget={vi.fn()}
      launchError={null}
      stage={0}
      {...overrides}
    />,
  );
}

afterEach(() => {
  cleanup();
});

describe("intake target picker failure reason", () => {
  it("shows the exact analysis_state_message on a failed target row", () => {
    renderPicker([row({ analysis_state: "failed", analysis_state_message: FAILURE_MESSAGE })]);

    expect(screen.getByText(/synthetic-workspace · failed/)).not.toBeNull();
    expect(screen.getByText(FAILURE_MESSAGE)).not.toBeNull();
  });

  it("shows only the state label on a failed row without a message", () => {
    renderPicker([row({ analysis_state: "failed", analysis_state_message: null })]);

    expect(screen.getByText(/synthetic-workspace · failed/)).not.toBeNull();
    expect(screen.queryByTestId("intake-target-failure-reason")).toBeNull();
  });

  it("shows only the state label on a failed row with a whitespace-only message", () => {
    renderPicker([row({ analysis_state: "failed", analysis_state_message: "   " })]);

    expect(screen.queryByTestId("intake-target-failure-reason")).toBeNull();
  });

  it("does not show a message on a ready row even when one is present", () => {
    renderPicker([row({ analysis_state: "ready", analysis_state_message: FAILURE_MESSAGE })]);

    expect(screen.getByText(/synthetic-workspace · ready/)).not.toBeNull();
    expect(screen.queryByText(FAILURE_MESSAGE)).toBeNull();
    expect(screen.queryByTestId("intake-target-failure-reason")).toBeNull();
  });

  it("does not show a message on a pending row even when one is present", () => {
    renderPicker([row({ analysis_state: "pending", analysis_state_message: FAILURE_MESSAGE })]);

    expect(screen.getByText(/synthetic-workspace · pending/)).not.toBeNull();
    expect(screen.queryByText(FAILURE_MESSAGE)).toBeNull();
    expect(screen.queryByTestId("intake-target-failure-reason")).toBeNull();
  });
});

describe("intake target step interactions", () => {
  it("keeps source cards and the upload handoff actionable", () => {
    const onPickKind = vi.fn();
    const onRequestUpload = vi.fn();
    renderPicker([], { step: 0, onPickKind });
    fireEvent.click(screen.getByRole("button", { name: "pe sample" }));
    expect(onPickKind).toHaveBeenCalledWith("pe_sample");

    cleanup();
    renderPicker([], { onRequestUpload });
    fireEvent.click(screen.getByRole("button", { name: "upload new target" }));
    expect(onRequestUpload).toHaveBeenCalledOnce();
  });

  it("preserves investigation-kind selection through the radio group", () => {
    const setInvKind = vi.fn();
    renderPicker([], { step: 2, hasInv: true, invKind: "full_analysis", setInvKind });

    expect(screen.getByRole("radio", { name: "full_analysis" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "triage" }));
    expect(setInvKind).toHaveBeenCalledWith("triage");
  });

  it("searches by name or ID and pages without discarding the selected row", () => {
    const setTargetSearch = vi.fn();
    const onLoadMore = vi.fn();
    const selected = row({ id: "target-201", display_name: "outside-current-search" });
    renderPicker([selected], {
      targetId: selected.id,
      targetSearch: "other",
      setTargetSearch,
      targetsState: { isLoading: false, isError: false, matches: [selected], hasNextPage: true, onLoadMore },
    });
    expect(screen.getByRole("button", { name: /outside-current-search/ }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search registered targets" }), { target: { value: "target-201" } });
    expect(setTargetSearch).toHaveBeenCalledWith("target-201");
    fireEvent.click(screen.getByRole("button", { name: "Load more targets" }));
    expect(onLoadMore).toHaveBeenCalledOnce();
  });

  it("keeps blank and negative budgets visible, associated, and unchanged", () => {
    const setBudget = vi.fn();
    renderPicker([], { step: 2, budget: "-1", budgetError: "Enter a finite, non-negative amount in USD.", setBudget });
    const input = screen.getByRole("spinbutton", { name: "budget usd" }) as HTMLInputElement;
    expect(input.min).toBe("0");
    expect(input.step).toBe("0.01");
    expect(input.value).toBe("-1");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toContain("budget-usd-help");
    expect(input.getAttribute("aria-describedby")).toContain("budget-usd-error");
    fireEvent.change(input, { target: { value: "" } });
    expect(setBudget).toHaveBeenCalledWith("");
  });

  it("moves focus to the named terminal stage and exposes one concise live status", () => {
    renderPicker([], { step: 3, targetName: "selected-target", stage: 1 });
    const heading = screen.getByRole("heading", { name: "Creating investigation · selected-target" });
    expect(document.activeElement).toBe(heading);
    expect(screen.getByRole("status").textContent).toContain("Current stage:");
  });
});
