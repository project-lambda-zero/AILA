// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import OperationDialogShell from "./OperationDialogShell";

afterEach(cleanup);

describe("OperationDialogShell", () => {
  it("exposes a named modal dialog and closes through its stock close control", () => {
    const onClose = vi.fn();
    render(
      <OperationDialogShell title="Review operation" onClose={onClose}>
        <p>Operation details</p>
      </OperationDialogShell>,
    );

    expect(screen.getByRole("dialog", { name: "Review operation" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "close operation dialog" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("locks Escape and the close control while work is pending", () => {
    const onClose = vi.fn();
    const rendered = render(
      <OperationDialogShell title="Confirm operation" onClose={onClose} busy>
        <p>Confirmation pending</p>
      </OperationDialogShell>,
    );

    const dialog = screen.getByRole("dialog", { name: "Confirm operation" });
    expect(dialog.getAttribute("aria-busy")).toBe("true");
    expect((screen.getByRole("button", { name: "close operation dialog" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    rendered.rerender(
      <OperationDialogShell title="Confirm operation" onClose={onClose}>
        <p>Confirmation ready</p>
      </OperationDialogShell>,
    );
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Confirm operation" }), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
