import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import type { JSX } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { ChipInput, FormBox, Select } from "./formControls";

function DialogHarness(): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" onClick={() => setOpen(true)}>Open evidence form</Button>
      <main data-testid="form-background">Background</main>
      <div data-testid="prior-inert" inert={true}>Previously inert</div>
      {open ? (
        <FormBox title="Evidence details" onCancel={() => setOpen(false)} onSubmit={() => {}} submitLabel="Save">
          <Input aria-label="Evidence note" />
        </FormBox>
      ) : null}
    </>
  );
}

function DirtyDialogHarness({ onCancel }: { onCancel: () => void }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  return (
    <>
      <Button type="button" onClick={() => setOpen(true)}>Open private evidence form</Button>
      {open ? (
        <FormBox title="Private evidence" onCancel={() => { onCancel(); setOpen(false); }} onSubmit={() => {}} submitLabel="Save">
          <Input aria-label="Private note" value={note} onChange={(event) => setNote(event.target.value)} />
        </FormBox>
      ) : null}
    </>
  );
}

afterEach(cleanup);

describe("FormBox", () => {
  it("provides a named modal with focus containment, inert restoration, Escape, and invoker focus return", async () => {
    const user = userEvent.setup();
    render(<DialogHarness />);
    const opener = screen.getByRole("button", { name: "Open evidence form" });
    const prior = screen.getByTestId("prior-inert");
    opener.focus();
    fireEvent.click(opener);

    const dialog = await screen.findByRole("dialog", { name: "Evidence details" });
    const close = screen.getByRole("button", { name: "Close Evidence details" });
    const submit = screen.getByRole("button", { name: "Save" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(close));
    expect(opener.closest("[data-base-ui-inert]")).not.toBeNull();
    expect(prior.inert).toBe(true);

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(submit);
    await user.tab();
    await waitFor(() => expect(document.activeElement).toBe(close));

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Evidence details" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
    expect(opener.closest("[data-base-ui-inert]")).toBeNull();
    expect(prior.inert).toBe(true);
  });

  it("closes a pristine form through Cancel without a discard prompt", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    render(<DirtyDialogHarness onCancel={onCancel} />);
    await user.click(screen.getByRole("button", { name: "Open private evidence form" }));
    await screen.findByRole("dialog", { name: "Private evidence" });
    await user.click(screen.getByRole("button", { name: "cancel" }));

    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Private evidence" })).toBeNull();
  });

  it("confirms keyboard-first dirty Escape/Cancel, restores the invoking field, and discards exactly once", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    render(<DirtyDialogHarness onCancel={onCancel} />);
    const opener = screen.getByRole("button", { name: "Open private evidence form" });
    await user.click(opener);
    const note = await screen.findByRole("textbox", { name: "Private note" });
    await user.tab();
    expect(note).toHaveFocus();
    await user.keyboard("chain-of-custody notes");
    await user.keyboard("{Escape}");

    const prompt = await screen.findByRole("alertdialog", { name: "Discard unsaved changes?" });
    expect(prompt.textContent).toContain("Private evidence");
    const continueEditing = screen.getByRole("button", { name: "Continue editing" });
    await waitFor(() => expect(continueEditing).toHaveFocus());
    expect((note as HTMLInputElement).value).toBe("chain-of-custody notes");
    await user.click(continueEditing);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(note).toHaveFocus();
    expect(onCancel).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "cancel" }));
    await screen.findByRole("alertdialog", { name: "Discard unsaved changes?" });
    await user.click(screen.getByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Private evidence" })).toBeNull());
    expect(onCancel).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(opener).toHaveFocus());
  });
});

describe("Select", () => {
  it("forwards its accessible name to the stock combobox trigger", () => {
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
  it.each(["Enter", ","])("commits a new chip with %s without moving focus", (key) => {
    const onChange = vi.fn();
    render(<ChipInput values={["known-good"]} onChange={onChange} placeholder="reason…" />);
    const input = screen.getByRole("textbox", { name: "reason…" });

    input.focus();
    fireEvent.change(input, { target: { value: "test-artifact" } });
    fireEvent.keyDown(input, { key });

    expect(onChange).toHaveBeenCalledWith(["known-good", "test-artifact"]);
    expect(document.activeElement).toBe(input);
    expect((input as HTMLInputElement).value).toBe("");
  });

  it("removes the last chip with Backspace only while the draft is empty", () => {
    const onChange = vi.fn();
    render(<ChipInput values={["known-good", "duplicate"]} onChange={onChange} placeholder="reason…" />);
    const input = screen.getByRole("textbox", { name: "reason…" });

    fireEvent.change(input, { target: { value: "draft" } });
    fireEvent.keyDown(input, { key: "Backspace" });
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "" } });
    fireEvent.keyDown(input, { key: "Backspace" });
    expect(onChange).toHaveBeenCalledWith(["known-good"]);
  });

  it("keeps keyboard focus visible and gives every chip removal a record-specific name", () => {
    const onChange = vi.fn();
    render(<ChipInput values={["known-good"]} onChange={onChange} placeholder="reason…" />);
    const input = screen.getByRole("textbox", { name: "reason…" });
    input.focus();

    expect(document.activeElement).toBe(input);
    expect(input.style.outline).not.toBe("none");

    fireEvent.click(screen.getByRole("button", { name: "Remove known-good" }));
    expect(onChange).toHaveBeenCalledWith([]);
  });
});
