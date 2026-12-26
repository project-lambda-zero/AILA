// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { KeyvalEditor, TypedArgsForm, parseParamSchema } from "./args";

afterEach(cleanup);

describe("automation argument forms", () => {
  it("preserves typed number, empty-value, and boolean schema conversions", () => {
    const onChange = vi.fn();
    const schema = parseParamSchema({
      properties: {
        retries: { type: "integer", description: "retry ceiling" },
        verbose: { type: "boolean" },
      },
      required: ["retries"],
    });
    if (!schema) throw new Error("schema did not parse");
    render(<TypedArgsForm schema={schema} values={{ retries: 2, verbose: false }} onChange={onChange} />);

    const retries = screen.getByRole("spinbutton", { name: "retries (required)" });
    fireEvent.change(retries, { target: { value: "4" } });
    expect(onChange).toHaveBeenCalledWith("retries", 4);
    fireEvent.change(retries, { target: { value: "" } });
    expect(onChange).toHaveBeenCalledWith("retries", undefined);
    expect(screen.getByText("retry ceiling")).toBeTruthy();

    fireEvent.click(screen.getByRole("checkbox", { name: "verbose" }));
    expect(onChange).toHaveBeenCalledWith("verbose", true);
  });

  it("keeps keyval row ordering and removal behavior", () => {
    const onChange = vi.fn();
    render(<KeyvalEditor rows={[{ key: "region", value: "eu" }]} onChange={onChange} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Argument 1 key" }), { target: { value: "zone" } });
    expect(onChange).toHaveBeenCalledWith([{ key: "zone", value: "eu" }]);
    fireEvent.click(screen.getByRole("button", { name: "add pair" }));
    expect(onChange).toHaveBeenCalledWith([{ key: "region", value: "eu" }, { key: "", value: "" }]);
    fireEvent.click(screen.getByRole("button", { name: "remove" }));
    expect(onChange).toHaveBeenCalledWith([]);
  });
});
