// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import CrossTeamHeatmapPage from "./CrossTeamHeatmapPage";

vi.mock("../../../api/admin", () => ({
  useIsGodTierAdmin: () => true,
  useCrossTeamStats: () => ({
    data: [{ team_id: "team-1", team_name: "Alpha", systems_count: 7, runs_count: 2, members_count: 1 }],
    isLoading: false,
    error: null,
  }),
}));

afterEach(cleanup);

describe("CrossTeamHeatmapPage readable values", () => {
  it("keeps the maximum value on card/foreground and exposes 85% only in the adjacent meter", () => {
    render(<CrossTeamHeatmapPage windowId="heatmap" title="heatmap" section={null} onNavigate={() => undefined} onBack={() => undefined} onMinimize={() => undefined} />);
    const cell = screen.getByText("7").parentElement;
    expect(cell?.className).toContain("bg-card");
    expect(cell?.className).toContain("text-foreground");
    expect(cell?.getAttribute("style")).toBeNull();
    const meter = cell?.querySelector("[aria-hidden='true']");
    expect(meter?.firstElementChild?.getAttribute("style")).toContain("width: 85%");
  });
});
