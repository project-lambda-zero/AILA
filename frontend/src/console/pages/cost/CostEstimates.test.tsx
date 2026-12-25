// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import CostEstimates from "./CostEstimates";

const states = vi.hoisted(() => ({
  machine: { current: {} as Record<string, unknown> },
  human: { current: {} as Record<string, unknown> },
  config: { current: {} as Record<string, unknown> },
}));

vi.mock("../../../api/cost", () => ({
  useCostEstimate: () => states.machine.current,
  useHumanCostEstimate: () => states.human.current,
  useCostConfig: () => states.config.current,
}));

beforeEach(() => {
  states.machine.current = { data: undefined, error: null, isPending: false, mutate: vi.fn() };
  states.human.current = { data: undefined, error: null, isPending: false, mutate: vi.fn() };
  states.config.current = {
    isLoading: false,
    error: null,
    data: [
      { key: "llm_cost_estimate_fallback_max_tokens", effective_value: "4096" },
      { key: "llm_cost_estimate_fallback_price_per_1k", effective_value: "0.03" },
    ],
  };
});

afterEach(cleanup);

describe("CostEstimates", () => {
  it("submits the exact visible machine and human assumptions", () => {
    render(<CostEstimates />);

    expect(screen.getByText("4096")).toBeTruthy();
    expect(screen.getByText("0.03")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("target count", { selector: "#machine-target-count" }), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("task types · comma separated"), { target: { value: " vr.research, malware.analysis " } });
    fireEvent.click(screen.getByRole("button", { name: "estimate machine cost" }));
    expect(states.machine.current.mutate).toHaveBeenCalledWith({
      target_count: 5,
      task_types: ["vr.research", "malware.analysis"],
    });

    fireEvent.change(screen.getByLabelText("completed run ID"), { target: { value: " run-42 " } });
    fireEvent.change(screen.getByLabelText("target count", { selector: "#human-target-count" }), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("finding count"), { target: { value: "7" } });
    fireEvent.change(screen.getByLabelText("task types performed · comma separated"), { target: { value: "vr.research, malware.analysis" } });
    fireEvent.change(screen.getByLabelText("scan duration · minutes"), { target: { value: "90.5" } });
    fireEvent.click(screen.getByRole("button", { name: "estimate human cost" }));
    expect(states.human.current.mutate).toHaveBeenCalledWith({
      run_id: "run-42",
      target_count: 5,
      finding_count: 7,
      task_types_performed: ["vr.research", "malware.analysis"],
      scan_duration_minutes: 90.5,
    });
  });

  it("renders both validated response forms with their assumptions and reasoning", () => {
    states.machine.current = {
      ...states.machine.current,
      data: {
        estimated_cost_usd: 12.5,
        confidence: "historical",
        breakdown: [{ task_type: "vr.research", avg_cost_usd: 2.5, sample_count: 9 }],
      },
    };
    states.human.current = {
      ...states.human.current,
      data: {
        estimated_hours: 18.5,
        human_cost_usd: 2775,
        confidence: "medium",
        reasoning: "Manual triage dominates the estimate.",
      },
    };
    render(<CostEstimates />);

    const machine = screen.getByRole("region", { name: "machine estimate result" });
    expect(machine.textContent).toContain("$12.50");
    expect(machine.textContent).toContain("vr.research");
    expect(machine.textContent).toContain("9 configured-price samples");
    const human = screen.getByRole("region", { name: "human estimate result" });
    expect(human.textContent).toContain("18.5");
    expect(human.textContent).toContain("$2775.00");
    expect(human.textContent).toContain("medium confidence");
    expect(human.textContent).toContain("Manual triage dominates the estimate.");
  });

  it("exposes pending and failed request states without a fallback result", () => {
    states.machine.current = { ...states.machine.current, isPending: true };
    states.human.current = { ...states.human.current, error: new Error("LLM client unavailable") };
    render(<CostEstimates />);

    expect(screen.getByRole("button", { name: "estimating…" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("alert").textContent).toContain("LLM client unavailable");
    expect(screen.queryByRole("region", { name: "machine estimate result" })).toBeNull();
    expect(screen.queryByRole("region", { name: "human estimate result" })).toBeNull();
  });
});
