import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import type { JSX } from "react";

import { ChipInput, FormBox, Select } from "./formControls";

function DialogHarness(): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open evidence form</button>
      <main data-testid="form-background">Background</main>
      <div data-testid="prior-inert" inert={true}>Previously inert</div>
      {open ? (
        <FormBox title="Evidence details" onCancel={() => setOpen(false)} onSubmit={() => {}} submitLabel="Save">
          <input aria-label="Evidence note" />
        </FormBox>
      ) : null}
    </>
  );
}

afterEach(cleanup);

describe("FormBox", () => {
  it("provides a named modal with focus containment, inert restoration, Escape, and invoker focus return", () => {
    render(<DialogHarness />);
    const opener = screen.getByRole("button", { name: "Open evidence form" });
    const prior = screen.getByTestId("prior-inert");
    opener.focus();
    fireEvent.click(opener);

    const dialog = screen.getByRole("dialog", { name: "Evidence details" });
    const close = screen.getByRole("button", { name: "Close Evidence details" });
    const submit = screen.getByRole("button", { name: "Save" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(close);
    expect(opener.closest("[inert]")).not.toBeNull();
    expect(prior.inert).toBe(true);

    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(submit);
    fireEvent.keyDown(submit, { key: "Tab" });
    expect(document.activeElement).toBe(close);

    fireEvent.keyDown(close, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Evidence details" })).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(opener.closest("[inert]")).toBeNull();
    expect(prior.inert).toBe(true);
  });
});

describe("Select", () => {
  it("forwards its accessible name to the native select", () => {
    render(
      <Select
        ariaLabel="Artifact family"
        value="execution"
        onChange={() => {}}
        options={[{ value: "execution", label: "execution" }]}
      />,
    );

    const select = screen.getByRole("combobox", { name: "Artifact family" });
    expect(select.getAttribute("aria-label")).toBe("Artifact family");
  });
});

describe("ChipInput", () => {
  it("keeps keyboard focus visible and gives every chip removal a record-specific name", () => {
    const onChange = vi.fn();
    render(<ChipInput values={["known-good"]} onChange={onChange} placeholder="reason…" />);
    const input = screen.getByRole("textbox", { name: "reason…" });
    input.focus();

    expect(document.activeElement).toBe(input);
    expect(input.style.outline).not.toBe("none");
    expect(input.closest(".forensics-chip-input")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Remove known-good" }));
    expect(onChange).toHaveBeenCalledWith([]);
  });
});
