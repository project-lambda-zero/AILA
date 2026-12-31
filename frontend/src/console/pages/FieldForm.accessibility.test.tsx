// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import FieldForm from "./FieldForm";
import type { FormSpec } from "./FieldForm";
import { CREATE_FORMS } from "./formSpecs";

let client: QueryClient;
function renderForm(spec: FormSpec) {
  client = new QueryClient();
  return render(<QueryClientProvider client={client}><FieldForm spec={spec} initial={null} onCancel={vi.fn()} /></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  client?.clear();
});

describe("FieldForm field-scoped accessibility", () => {
  it("marks every required family and links its error, help, invalid state, and focus", async () => {
    renderForm({
      title: "All required controls", endpoint: "/records", method: "POST",
      fields: [
        { name: "name", label: "Name", type: "text", required: true, help: "Public display name" },
        { name: "mode", label: "Mode", type: "select", required: true, options: [{ value: "safe", label: "Safe" }] },
        { name: "tags", label: "Tags", type: "tags", required: true },
        { name: "metadata", label: "Metadata", type: "keyval", required: true },
        { name: "steps", label: "Steps", type: "steps", required: true },
      ],
    });
    const name = screen.getByRole("textbox", { name: "Name" });
    const mode = screen.getByRole("combobox", { name: "Mode" });
    const tags = screen.getByRole("textbox", { name: "Tags" });
    expect(name).toHaveProperty("required", true);
    expect(mode.getAttribute("aria-required")).toBe("true");
    expect(tags).toHaveProperty("required", true);
    expect(screen.getByRole("group", { name: "Metadata" }).getAttribute("aria-required")).toBe("true");
    expect(screen.getByRole("group", { name: "Steps" }).getAttribute("aria-required")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "create" }));
    await waitFor(() => expect(document.activeElement).toBe(name));
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(name.getAttribute("aria-describedby")).toContain("-help");
    expect(name.getAttribute("aria-describedby")).toContain("-error");
    expect(mode.getAttribute("aria-describedby")).toContain("-error");
    expect(tags.getAttribute("aria-describedby")).toContain("-error");
    expect(screen.getByRole("group", { name: "Metadata" }).getAttribute("aria-describedby")).toContain("-error");
    fireEvent.change(name, { target: { value: "Corrected" } });
    expect(name.getAttribute("aria-invalid")).toBeNull();
    expect(name.getAttribute("aria-describedby")).not.toContain("-error");
    expect(name.getAttribute("aria-describedby")).toContain("-help");
  });

  it("allows Tab and Shift+Tab to leave a nonempty tag draft while preserving commit semantics", async () => {
    const user = userEvent.setup();
    renderForm({ title: "Tags", endpoint: "/records", method: "POST", fields: [{ name: "tags", label: "Tags", type: "tags" }] });
    const input = screen.getByRole("textbox", { name: "Tags" });
    await user.type(input, "alpha");
    const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    input.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    await user.tab();
    expect(document.activeElement).not.toBe(input);
    expect(document.activeElement).toBeInstanceOf(HTMLButtonElement);
    expect(screen.getByText("alpha")).toBeTruthy();
    await user.tab({ shift: true });
    await user.type(input, "beta");
    const reverse = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true });
    input.dispatchEvent(reverse);
    expect(reverse.defaultPrevented).toBe(false);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByText("beta")).toBeTruthy();
  });

  it("gives repeated tag, key/value, and step actions field- and row-specific names", () => {
    renderForm({
      title: "Unique actions", endpoint: "/records", method: "POST",
      fields: [
        { name: "tags", label: "Tags", type: "tags" },
        { name: "metadata", label: "Metadata", type: "keyval" },
        { name: "steps", label: "Steps", type: "steps" },
      ],
    });
    const tag = screen.getByRole("textbox", { name: "Tags" });
    fireEvent.change(tag, { target: { value: "alpha" } });
    fireEvent.keyDown(tag, { key: "Enter" });
    expect(screen.getByRole("button", { name: "Remove Tags tag alpha" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add Metadata entry" }));
    fireEvent.click(screen.getByRole("button", { name: "Add Metadata entry" }));
    expect(screen.getByRole("textbox", { name: "Metadata key 1" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Metadata key 2" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove Metadata key" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove Metadata key2" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add Steps step" }));
    expect(screen.getByRole("button", { name: "Remove step 1 of 1" })).toBeTruthy();
  });

  it("uses admin account input purpose without copying new-password into edit workflows", () => {
    renderForm(CREATE_FORMS["admin:users"]);
    expect(screen.getByRole("textbox", { name: "username" }).getAttribute("autocomplete")).toBe("username");
    const email = screen.getByRole("textbox", { name: "email" });
    expect(email.getAttribute("type")).toBe("email");
    expect(email.getAttribute("autocomplete")).toBe("email");
    expect(document.querySelector("input[type='password']")?.getAttribute("autocomplete")).toBe("new-password");
  });
});
