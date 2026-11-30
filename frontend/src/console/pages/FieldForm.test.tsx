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
  it("uses readable inputs, token-sized controls, and a semantic validation error", () => {
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <FieldForm spec={SPEC} initial={null} onCancel={() => {}} />
      </QueryClientProvider>,
    );

    const input = screen.getByPlaceholderText("display name");
    const close = screen.getByRole("button", { name: "close" });
    const create = screen.getByRole("button", { name: "create" });
    expect(input.style.fontSize).toBe("13px");
    expect(input.style.minHeight).toBe("var(--control-h)");
    expect(input.style.outline).toBe("");
    expect(screen.getByText("Shown to operators").style.fontSize).toBe("12px");
    expect(close.style.minHeight).toBe("var(--control-h)");
    expect(close.style.minWidth).toBe("var(--control-h)");
    expect(create.style.minHeight).toBe("var(--control-h)");
    expect(create.style.fontSize).toBe("12px");

    fireEvent.click(create);
    const error = screen.getByRole("alert");
    expect(error.textContent).toBe("Name is required.");
    expect(error.style.fontSize).toBe("12px");
    expect(error.style.color).toBe("var(--status-err)");
    queryClient.clear();
  });
});
