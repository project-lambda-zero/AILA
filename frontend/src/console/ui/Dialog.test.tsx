import { useState } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { expectNoAxeViolations } from "../../test/axe";
import { Dialog } from "./Dialog";

beforeEach(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      writable: true,
      value(this: HTMLDialogElement) {
        this.setAttribute("open", "");
      },
    });
  }
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(() => {
    const rect = new DOMRect(0, 0, 120, 24);
    return Object.assign([rect], { item: (index: number) => index === 0 ? rect : null });
  });
});

function DialogFixture({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = useState(false);
  const close = () => {
    onClose();
    setOpen(false);
  };
  return (
    <main>
      <button type="button" onClick={() => setOpen(true)}>Inspect finding</button>
      {open ? (
        <Dialog
          title="Finding details"
          onClose={close}
          footer={<button type="button">Save inspection</button>}
        >
          <p>Finding description</p>
          <button type="button">Previous finding</button>
          <button type="button">Next finding</button>
        </Dialog>
      ) : null}
    </main>
  );
}

describe("Dialog", () => {
  it("labels the modal, contains initial focus, traps Tab, and passes an axe smoke check", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { container } = render(<DialogFixture onClose={onClose} />);
    const invoker = screen.getByRole("button", { name: "Inspect finding" });
    await user.click(invoker);

    const dialog = screen.getByRole("dialog", { name: "Finding details" });
    const closeButton = within(dialog).getByRole("button", { name: /close/i });
    const saveButton = within(dialog).getByRole("button", { name: "Save inspection" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    await waitFor(() => {
      const active = document.activeElement;
      if (!(active instanceof HTMLElement)) throw new Error("Dialog did not focus an HTML element");
      expect(dialog).toContainElement(active);
    });
    expect(invoker).not.toHaveFocus();

    saveButton.focus();
    await user.tab();
    expect(closeButton).toHaveFocus();
    closeButton.focus();
    await user.tab({ shift: true });
    expect(saveButton).toHaveFocus();

    await expectNoAxeViolations(container);
    await user.click(closeButton);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(invoker).toHaveFocus();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("dismisses with Escape once and restores focus to the invoker", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<DialogFixture onClose={onClose} />);
    const invoker = screen.getByRole("button", { name: "Inspect finding" });
    await user.click(invoker);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(invoker).toHaveFocus();
  });
});
