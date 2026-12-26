import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { FieldHelp } from "./WizardShell";

describe("FieldHelp", () => {
  it("opens from the keyboard and dismisses on blur without trapping focus", async () => {
    const user = userEvent.setup();
    render(
      <>
        <FieldHelp label="About the investigation budget" text="The budget caps total investigation spend." />
        <button type="button">Next step</button>
      </>,
    );

    const trigger = screen.getByRole("button", { name: "About the investigation budget" });
    trigger.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("note")).toHaveTextContent("The budget caps total investigation spend.");

    await user.tab();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next step" })).toHaveFocus();
  });
});
