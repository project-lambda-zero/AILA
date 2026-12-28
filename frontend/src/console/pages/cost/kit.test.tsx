import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { BreakdownBars } from "./kit";

describe("BreakdownBars", () => {
  it("gives composite drill-in controls an action, value, and call count", async () => {
    const onPick = vi.fn();
    const user = userEvent.setup();
    render(
      <BreakdownBars
        title="By model"
        items={[{ key: "model-a", label: "model-a", value: 12.5, count: 4 }]}
        onPick={onPick}
      />,
    );

    const control = screen.getByRole("button", {
      name: "Filter by model: model-a. Cost $12.50, 4 calls.",
    });
    expect(control).toHaveTextContent("model-a");
    expect(control).toHaveTextContent("$12.50");
    expect(control).toHaveTextContent("4 calls");
    await user.click(control);
    expect(onPick).toHaveBeenCalledWith("model-a");
  });
});
