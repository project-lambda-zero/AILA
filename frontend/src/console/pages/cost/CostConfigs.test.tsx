// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CostConfigRow } from "../../../api/cost";
import CostConfigs from "./CostConfigs";

const longEnv = "AILA_LLM_COST_PER_1K_PROMPT_" + "VERY_LONG_MODEL_SEGMENT_".repeat(45);
const longValue = "value-" + "1234567890".repeat(60);
const rows: CostConfigRow[] = [
  {
    namespace: "platform",
    key: "llm_cost_per_1k_prompt_model_with_an_extremely_long_unbroken_identifier",
    value_type: "str",
    effective_value: longValue,
    effective_source: "env",
    overridden_by_env: true,
    env_key: longEnv,
  },
  {
    namespace: "platform",
    key: "llm_cost_per_1k_completion_editable",
    value_type: "str",
    effective_value: longValue,
    effective_source: "db",
    overridden_by_env: false,
    env_key: "AILA_LLM_COST_PER_1K_COMPLETION_EDITABLE",
  },
];

vi.mock("../../../api/cost", () => ({
  useCostConfig: () => ({ data: rows, isLoading: false, error: null }),
  useUpdateCostConfig: () => ({ mutate: vi.fn() }),
}));

afterEach(cleanup);

describe("CostConfigs narrow-container containment", () => {
  it("wraps unbroken environment explanations and contains family, grid, and root widths", () => {
    render(<CostConfigs />);
    const envCode = screen.getByText(longEnv);
    const explanation = envCode.closest("p");
    const row = explanation?.parentElement;
    const family = screen.getByRole("heading", { name: "per-model pricing" }).closest("section");
    const rootLabel = screen.getByText("cost configuration");
    const root = rootLabel.closest("header")?.parentElement;
    const scroller = root?.lastElementChild;

    expect(family?.className).toContain("min-w-0");
    expect(family?.className).toContain("@container");
    expect(row?.className).toContain("min-w-0");
    expect(explanation?.className).toContain("min-w-0");
    expect(explanation?.className).toContain("[overflow-wrap:anywhere]");
    expect(envCode.className).toContain("break-all");
    expect(envCode.className).toContain("[overflow-wrap:anywhere]");
    expect(root?.className).toContain("min-w-0");
    expect(root?.className).toContain("overflow-hidden");
    expect(scroller?.className).toContain("min-w-0");
    expect(scroller?.className).toContain("min-h-0");
    expect(scroller?.className).toContain("overflow-auto");
  });

  it("preserves native editable input behavior for long values", () => {
    render(<CostConfigs />);
    const input = screen.getByRole("textbox", { name: "Value for llm_cost_per_1k_completion_editable" });
    expect(input.className).toContain("min-w-0");
    expect(input.className).toContain("w-full");
    expect(input).not.toBeDisabled();
    expect(input).not.toHaveAttribute("readonly");
    fireEvent.change(input, { target: { value: `${longValue}-edited` } });
    expect(input).toHaveProperty("value", `${longValue}-edited`);
  });
});
