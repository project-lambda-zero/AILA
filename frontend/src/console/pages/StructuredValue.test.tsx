// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import StructuredValue from "./StructuredValue";

afterEach(cleanup);

describe("StructuredValue shared tables", () => {
  it("names the focusable table region and expands omitted detail in bounded increments", async () => {
    const user = userEvent.setup();
    const rows = Array.from({ length: 81 }, (_, index) => ({
      alpha: index,
      beta: `b-${index}`,
      gamma: "g",
      delta: "d",
      epsilon: "e",
      zeta: "z",
      eta: "h",
      theta: "t",
      omitted_column: "not shown",
      ...Object.fromEntries(Array.from({ length: 8 }, (_, field) => [`extra_${field + 1}`, "x"])),
    }));
    render(<StructuredValue value={[...rows, "non-object", 42]} />);

    const region = screen.getByRole("region", { name: "Structured records" });
    expect(region.tabIndex).toBe(0);
    const table = within(region).getByRole("table", { name: "Structured records" });
    expect(table).toBeTruthy();
    expect(within(table).getAllByRole("columnheader")).toHaveLength(8);
    expect(within(table).getAllByRole("row")).toHaveLength(41);
    expect(within(table).queryByRole("columnheader", { name: "Omitted column" })).toBeNull();

    expect(screen.getByText(/41 object rows omitted by the row limit/)).toBeTruthy();
    expect(screen.getByText(/9 columns omitted by the column limit/)).toBeTruthy();
    expect(screen.getByText(/2 non-object items omitted from the table/)).toBeTruthy();

    const numericHeader = within(table).getByRole("columnheader", { name: "Alpha" });
    const numericCell = within(table).getByText("0").closest("td");
    expect(numericHeader).toHaveProperty("scope", "col");
    expect(numericCell).toBeTruthy();

    expect(screen.queryByRole("button", { name: /^Show all / })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show next 40 rows (41 remaining)" }));
    expect(within(table).getAllByRole("row")).toHaveLength(81);
    expect(screen.getByText(/1 object row omitted by the row limit/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Show next 8 fields (9 remaining)" }));
    expect(within(table).getAllByRole("columnheader")).toHaveLength(16);
    expect(screen.getByText(/1 column omitted by the column limit/)).toBeTruthy();
    expect(within(table).getByRole("columnheader", { name: "Omitted column" })).toBeTruthy();
  });

  it("uses one coherent missing-value treatment for absent fields", () => {
    render(<StructuredValue value={[{ present: "yes" }, { other: 2 }]} />);
    const table = screen.getByRole("table", { name: "Structured records" });
    const rows = within(table).getAllByRole("row");
    const secondRow = rows[2];
    if (!(secondRow instanceof HTMLTableRowElement)) throw new Error("second structured row not rendered");
    const missing = within(secondRow).getByTitle("No value");
    expect(missing.textContent).toBe("Not provided");
    expect(missing.closest("td")).toBe(secondRow.cells[0]);
  });

  it("renders nested evidence fields and suppresses only internal identifiers", () => {
    const findingId = "123e4567-e89b-42d3-a456-426614174000";
    const artifactId = "123e4567-e89b-42d3-a456-426614174001";
    render(<StructuredValue value={{
      "observation: technology.observed": "React",
      finding_id: findingId,
      cve_id: "CVE-2026-1234",
      quote: JSON.stringify({ evidence_class: "technology", artifact_id: artifactId, version: "19.2.0" }),
    }} />);

    expect(screen.getByText("Technology observed")).toBeTruthy();
    expect(screen.getByText("CVE ID")).toBeTruthy();
    expect(screen.getByText("CVE-2026-1234")).toBeTruthy();
    expect(screen.getByText("Evidence class")).toBeTruthy();
    expect(screen.getByText("19.2.0")).toBeTruthy();
    expect(screen.queryByText(findingId)).toBeNull();
    expect(screen.queryByText(artifactId)).toBeNull();
    expect(screen.queryByText(/"evidence_class"|\{"evidence/)).toBeNull();
  });

  it("uses a concise summary instead of raw JSON at the depth limit", () => {
    render(<StructuredValue depth={4} value={{ evidence_class: "technology", technology: "React" }} />);
    expect(screen.getByText("2 fields")).toBeTruthy();
    expect(screen.queryByText(/evidence_class|React/)).toBeNull();
  });

  it("bounds long text until the operator expands it", async () => {
    const user = userEvent.setup();
    const text = "x".repeat(4001);
    render(<StructuredValue value={{ notes: text }} />);

    const expand = screen.getByRole("button", { name: "Show full text" });
    expect(expand).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(text)).toBeNull();
    await user.click(expand);

    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true");
  });

  it("reveals exact raw JSON only on explicit disclosure", async () => {
    const user = userEvent.setup();
    const value = { finding: "SQL injection", confirmed: true, attempts: 2 };
    const raw = JSON.stringify(value, null, 2);
    render(<StructuredValue value={value} />);

    const disclosure = screen.getByText("Raw JSON");
    const details = disclosure.closest("details");
    expect(details?.querySelector("pre code")).toBeNull();
    await user.click(disclosure);

    expect(details).toHaveAttribute("open");
    await waitFor(() => expect(details?.querySelector("pre code")?.textContent).toBe(raw));

    await user.click(disclosure);
    expect(details).not.toHaveAttribute("open");
    await waitFor(() => expect(details?.querySelector("pre code")).toBeNull());
  });
});
