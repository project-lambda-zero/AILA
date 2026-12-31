// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FuzzTelemetryPoint } from "../../api/fuzz";
import FuzzTelemetryChart from "./FuzzTelemetryChart";

const points: FuzzTelemetryPoint[] = Array.from({ length: 30 }, (_, index) => ({
  id: `sample-${index}`,
  campaign_id: "campaign-1",
  measured_at: new Date(1_800_000_000_000 + index * 1000).toISOString(),
  execs_per_sec: index === 10 ? 42 : index,
  coverage_pct: index,
  corpus_size: index * 2,
  crashes_found: 0,
  total_execs: index * 100,
}));

const state = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../../api/fuzz", () => ({ useFuzzTelemetry: () => state.current }));

beforeEach(() => {
  state.current = { data: points, isLoading: false, isError: false, isFetching: false, error: null, refetch: vi.fn() };
});
afterEach(cleanup);

describe("FuzzTelemetryChart exact sample inspection", () => {
  it("exposes a mid-series spike by keyboard focus and in the matching exact-value table", () => {
    render(<FuzzTelemetryChart campaignId="campaign-1" live={false} />);
    const iso = points[10].measured_at;
    fireEvent.focus(screen.getByRole("button", { name: `Inspect exec/s 42 at ${iso}` }));
    expect(screen.getByLabelText("Selected telemetry sample")).toHaveTextContent(`${iso} · exec/s = 42`);
    const table = screen.getByRole("region", { name: "Exact exec/s samples" });
    expect(within(table).getAllByRole("row")).toHaveLength(31);
    expect(within(table).getByText("42")).toBeTruthy();
  });

  it("zooms the chart and exact table to the same latest-sample range", () => {
    render(<FuzzTelemetryChart campaignId="campaign-1" live={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Latest 25" }));
    expect(screen.getByRole("group", { name: /exec\/s over 25 samples/ })).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Exact exec/s samples" })).getAllByRole("row")).toHaveLength(26);
    expect(screen.getByRole("button", { name: "Download chart samples as CSV" })).toBeTruthy();
  });
});
