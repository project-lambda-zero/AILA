// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DataPagination } from "./DataPagination";

afterEach(cleanup);

describe("DataPagination", () => {
  it("uses the configured page size and collection total and requests adjacent pages", async () => {
    const setPage = vi.fn();
    const setPageSize = vi.fn();
    const { rerender } = render(
      <DataPagination label="Findings pagination" page={1} pageCount={5} pageSize={50} total={250} setPage={setPage} setPageSize={setPageSize} />,
    );

    const pagination = screen.getByLabelText("Findings pagination");
    expect(pagination.textContent).toContain("1–50 of 250 records");
    expect(pagination.textContent).toContain("Page 1 of 5");
    expect(within(screen.getByRole("combobox", { name: "Rows per page" })).getByText("50")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Rows per page" })).toHaveProperty("disabled", false);
    expect(screen.getByRole("link", { name: "Previous" }).getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(screen.getByRole("link", { name: "Next" }));
    expect(setPage).toHaveBeenLastCalledWith(2);

    rerender(
      <DataPagination label="Findings pagination" page={5} pageCount={5} pageSize={50} total={250} setPage={setPage} setPageSize={setPageSize} />,
    );
    expect(screen.getByRole("link", { name: "Next" }).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByRole("link", { name: "Previous" }));
    expect(setPage).toHaveBeenLastCalledWith(4);
    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox", { name: "Rows per page" }));
    await user.click(await screen.findByRole("option", { name: "25" }));
    expect(setPageSize).toHaveBeenCalledWith(25);
  });

  it("preserves direct selection of any server page", async () => {
    const setPage = vi.fn();
    const setPageSize = vi.fn();
    const user = userEvent.setup();
    render(<DataPagination label="Findings pagination" page={1} pageCount={20} pageSize={50} total={1000} setPage={setPage} setPageSize={setPageSize} />);

    await user.click(screen.getByRole("combobox", { name: "Page of 20 pages" }));
    await user.click(await screen.findByRole("option", { name: "Page 12" }));
    expect(setPage).toHaveBeenCalledWith(12);
  });
});
