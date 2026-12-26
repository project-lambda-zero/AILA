import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { QueryState } from "./QueryState";

describe("QueryState", () => {
  it("prioritizes a busy loading status over errors, empty content, and children", () => {
    render(
      <QueryState loading error={new Error("stale failure")} empty onRetry={() => undefined}>
        <p>Cached records</p>
      </QueryState>,
    );

    const status = screen.getByRole("status");
    expect(status.parentElement).toHaveAttribute("aria-busy", "true");
    expect(status).toHaveTextContent("Loading…");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    expect(screen.queryByText("Cached records")).not.toBeInTheDocument();
    expect(screen.queryByText("Nothing here yet")).not.toBeInTheDocument();
  });

  it("announces a readable error and retries only through an explicit action", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    render(
      <QueryState error={new Error("Request timed out")} empty emptyText="No records" onRetry={onRetry}>
        <p>Records</p>
      </QueryState>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Request timed out");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByText("No records")).not.toBeInTheDocument();
    expect(screen.queryByText("Records")).not.toBeInTheDocument();
    expect(onRetry).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("distinguishes a filtered empty state and restores children when data arrives", () => {
    const { rerender } = render(
      <QueryState empty emptyTitle="No matching findings" emptyText="Adjust the filters to widen the result set.">
        <p>25 findings</p>
      </QueryState>,
    );

    const emptyStatus = screen.getByRole("status");
    expect(emptyStatus).toHaveTextContent("No matching findings");
    expect(emptyStatus).toHaveTextContent("Adjust the filters to widen the result set.");
    expect(screen.queryByText("25 findings")).not.toBeInTheDocument();

    rerender(<QueryState empty={false}><p>25 findings</p></QueryState>);
    expect(screen.getByText("25 findings")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
