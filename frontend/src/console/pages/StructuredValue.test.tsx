import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { StructuredValue } from "./StructuredValue";

describe("StructuredValue", () => {
  it("leads with structured fields and reveals exact raw JSON only on disclosure", async () => {
    const user = userEvent.setup();
    const value = { finding: "SQL injection", confirmed: true, attempts: 2 };
    const raw = JSON.stringify(value, null, 2);
    render(<StructuredValue value={value} />);

    expect(screen.getByText("Finding")).toBeInTheDocument();
    expect(screen.getByText("SQL injection")).toBeInTheDocument();
    expect(screen.getByText("Yes")).toBeInTheDocument();

    const disclosure = screen.getByText("Raw JSON");
    const details = disclosure.closest("details");
    expect(details?.querySelector("pre code")).toBeNull();
    await user.click(disclosure);

    expect(details).toHaveAttribute("open");
    await waitFor(() => expect(details?.querySelector("pre code")?.textContent).toBe(raw));

    await user.click(disclosure);
    expect(details).not.toHaveAttribute("open");
    await waitFor(() => expect(details?.querySelector("pre code")).toBeNull());
  });
});
