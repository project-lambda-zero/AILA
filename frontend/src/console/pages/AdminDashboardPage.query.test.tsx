// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import AdminDashboardPage from "./AdminDashboardPage";

const dashboardResponse = {
  data: {
    generated_at: "2026-12-16T00:00:00Z",
    risk_score: 5.5,
    fleet_stats: {
      total_systems: 3,
      online_systems: 3,
      total_findings: 4,
      critical_findings: 1,
      high_findings: 1,
      medium_findings: 1,
      low_findings: 1,
    },
    module_data: {},
  },
  error: null,
  meta: { closed_last_30d: 2 },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AdminDashboardPage dashboard query", () => {
  it("renders the DataEnvelope DashboardResponse through the real API parser", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(dashboardResponse), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <AdminDashboardPage
          windowId="admin-dashboard"
          title="Admin dashboard"
          onBack={vi.fn()}
          onMinimize={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("3")).toBeTruthy();
    expect(screen.getByText("systems")).toBeTruthy();
    expect(screen.getByText("findings")).toBeTruthy();
    expect(screen.getByText("5.5")).toBeTruthy();
    expect(screen.getByText("risk score")).toBeTruthy();
    expect(screen.getAllByText("2")).not.toHaveLength(0);
    expect(screen.queryByText("No dashboard data returned.")).toBeNull();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:8000/dashboard",
      expect.objectContaining({ headers: expect.any(Headers) }),
    );
  });
});
