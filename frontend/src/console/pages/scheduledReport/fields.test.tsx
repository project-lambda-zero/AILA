// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { KindCatalog } from "./fields";

afterEach(cleanup);

describe("KindCatalog request states", () => {
  it("shows parser diagnostics and retries the report-kind query", () => {
    const onRetry = vi.fn();
    render(<KindCatalog
      kinds={[]}
      loading={false}
      error="GET /scheduled-reports/kinds: expected a JSON array."
      onRetry={onRetry}
      selectedType=""
      onPick={vi.fn()}
    />);
    expect(screen.getByText(/expected a JSON array/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry report kinds" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("keeps valid kind selection intact", () => {
    const onPick = vi.fn();
    render(<KindCatalog
      kinds={[{ report_type: "fleet_health", name: "Fleet health", description: "Fleet summary", config_schema: [] }]}
      loading={false}
      error={null}
      onRetry={vi.fn()}
      selectedType=""
      onPick={onPick}
    />);
    fireEvent.click(screen.getByRole("button", { name: /Fleet health/ }));
    expect(onPick).toHaveBeenCalledWith("fleet_health");
  });
});
