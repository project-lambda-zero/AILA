// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RecipientsEditor } from "./RecipientsEditor";

afterEach(cleanup);

describe("RecipientsEditor", () => {
  it("retains invalid input, adds valid recipients with Enter, and removes chips", () => {
    const onChange = vi.fn();
    const view = render(<RecipientsEditor recipients={[]} onChange={onChange} />);
    const input = screen.getByRole("textbox", { name: "Recipient email" });

    fireEvent.change(input, { target: { value: "not-an-email" } });
    (input as HTMLInputElement).focus();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText("Enter a valid email address, such as name@example.com.")).toBeTruthy();
    expect(screen.getAllByText(/Each recipient receives the generated report after every scheduled run/)).toHaveLength(1);
    expect((input as HTMLInputElement).value).toBe("not-an-email");
    expect(document.activeElement).toBe(input);

    fireEvent.change(input, { target: { value: "ops@example.com" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith(["ops@example.com"]);
    expect((input as HTMLInputElement).value).toBe("");

    view.rerender(<RecipientsEditor recipients={["ops@example.com"]} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "remove ops@example.com" }));
    expect(onChange).toHaveBeenCalledWith([]);
  });
});
