// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DataPagination } from "./DataPagination";

afterEach(cleanup);

describe("DataPagination", () => {
  it("uses the configured page size and collection total and requests adjacent pages", () => {
    const setPage = vi.fn();
    const { rerender } = render(
      <DataPagination label="Findings pagination" page={1} pageCount={5} pageSize={50} total={250} setPage={setPage} />,
    );

    const pagination = screen.getByLabelText("Findings pagination");
    expect(pagination.textContent).toContain("1–50 of 250 records");
    expect(pagination.textContent).toContain("Page 1 of 5");
    expect((screen.getByRole("combobox", { name: "Rows per page" }) as HTMLSelectElement).value).toBe("50");
    expect((screen.getByRole("button", { name: "Previous" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(setPage).toHaveBeenLastCalledWith(2);

    rerender(
      <DataPagination label="Findings pagination" page={5} pageCount={5} pageSize={50} total={250} setPage={setPage} />,
    );
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(setPage).toHaveBeenLastCalledWith(4);
  });
});
