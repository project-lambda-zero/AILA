// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import FieldForm from "./FieldForm";
import type { FormSpec } from "./FieldForm";

const SPEC: FormSpec = {
  title: "Create integration",
  endpoint: "/integrations",
  method: "POST",
  fields: [{ name: "name", label: "Name", type: "text", required: true, placeholder: "display name", help: "Shown to operators" }],
};

afterEach(cleanup);

describe("FieldForm operational primitives", () => {
  it("labels controls and exposes a semantic validation error", () => {
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <FieldForm spec={SPEC} initial={null} onCancel={() => {}} />
      </QueryClientProvider>,
    );

    const input = screen.getByRole("textbox", { name: "Name" });
    const close = screen.getByRole("button", { name: "close" });
    const create = screen.getByRole("button", { name: "create" });
    expect(input.getAttribute("aria-describedby")).toBe(screen.getByText("Shown to operators").id);
    expect(close).toBeTruthy();

    fireEvent.click(create);
    const error = screen.getByRole("alert");
    expect(error.textContent).toBe("Name is required.");
    queryClient.clear();
  });
});
