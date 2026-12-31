// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StructuredData } from "./StructuredData";

afterEach(cleanup);

describe("StructuredData bounded rendering", () => {
  it("loads large nested tables in bounded increments and retains complete raw JSON", async () => {
    const rows = Array.from({ length: 10_000 }, (_, index) => ({ id: index, nested: [index] }));
    const { container } = render(<StructuredData label="Evidence" value={rows} />);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(50);
    expect(screen.getByRole("button", { name: "Show next 50 rows (9950 remaining)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show next 50 rows (9950 remaining)" }));
    expect(container.querySelectorAll("tbody tr")).toHaveLength(100);
    expect(screen.getByText("Show next 50 rows (9900 remaining)")).toBeTruthy();
    fireEvent.click(screen.getByText("Raw JSON"));
    expect(await screen.findByRole("button", { name: "Copy JSON" })).toBeTruthy();
  });

  it("does not expand every primitive badge or list item at once", () => {
    const { container } = render(<StructuredData label="Primitive evidence" value={Array.from({ length: 120 }, (_, index) => index)} detail />);
    expect(container.querySelectorAll("[data-slot='badge']")).toHaveLength(50);
    fireEvent.click(screen.getByRole("button", { name: "Show next 50 items (70 remaining)" }));
    expect(container.querySelectorAll("[data-slot='badge']")).toHaveLength(100);
  });

  it("memoizes unchanged structured event strings and their parsed value", () => {
    const parse = vi.spyOn(JSON, "parse");
    const value = '{"event":"stable","nested":[1,2]}';
    const { rerender, unmount } = render(<StructuredData label="Event" value={value} />);
    const calls = parse.mock.calls.length;
    rerender(<StructuredData label="Event" value={value} />);
    expect(parse.mock.calls.length).toBe(calls);
    unmount();
    render(<StructuredData label="Event" value={value} />);
    expect(parse.mock.calls.length).toBe(calls);
    parse.mockRestore();
  });
});
