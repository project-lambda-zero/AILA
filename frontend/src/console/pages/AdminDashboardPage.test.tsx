// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import AdminDashboardPage from "./AdminDashboardPage";

const queryState = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => queryState.current,
}));

const dashboard = {
  data: {
    generated_at: "2026-12-16T00:00:00Z",
    risk_score: 2.5,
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
  meta: { closed_last_30d: 2 },
};

beforeEach(() => {
  queryState.current = { data: dashboard, isLoading: false, isError: false, isFetching: false, error: null, refetch: vi.fn() };
});

afterEach(cleanup);

function renderPage() {
  return render(<AdminDashboardPage windowId="admin-dashboard" title="Admin dashboard" onBack={vi.fn()} onMinimize={vi.fn()} />);
}

describe("AdminDashboardPage query states", () => {
  it("distinguishes loading, retryable failure, empty payload, and loaded metrics", () => {
    queryState.current = { data: undefined, isLoading: true, isError: false, isFetching: true, error: null, refetch: vi.fn() };
    const view = renderPage();
    expect(screen.getByText("Loading dashboard…")).toBeTruthy();

    const refetch = vi.fn();
    queryState.current = { data: undefined, isLoading: false, isError: true, isFetching: false, error: new Error("dashboard offline"), refetch };
    view.rerender(<AdminDashboardPage windowId="admin-dashboard" title="Admin dashboard" onBack={vi.fn()} onMinimize={vi.fn()} />);
    expect(screen.getByRole("alert").textContent).toContain("Could not load the dashboard");
    expect(screen.getByRole("alert").textContent).toContain("dashboard offline");
    expect(screen.queryByText("No dashboard data returned.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry dashboard query" }));
    expect(refetch).toHaveBeenCalledOnce();

    queryState.current = { data: undefined, isLoading: false, isError: false, isFetching: false, error: null, refetch };
    view.rerender(<AdminDashboardPage windowId="admin-dashboard" title="Admin dashboard" onBack={vi.fn()} onMinimize={vi.fn()} />);
    expect(screen.getByText("No dashboard data returned.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();

    queryState.current = { data: dashboard, isLoading: false, isError: false, isFetching: false, error: null, refetch };
    view.rerender(<AdminDashboardPage windowId="admin-dashboard" title="Admin dashboard" onBack={vi.fn()} onMinimize={vi.fn()} />);
    expect(screen.getByText("systems")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByText("risk score")).toBeTruthy();
  });

  it("uses canonical module labels without changing provider grouping", () => {
    queryState.current = {
      data: {
        ...dashboard,
        data: {
          ...dashboard.data,
          module_data: { "vr.summary": 2, "pentest.live": 1 },
        },
      },
      isLoading: false,
      isError: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    };
    renderPage();

    expect(screen.getByText("vulnerability research")).toBeTruthy();
    expect(screen.getByText("Agent Endpoint Tests")).toBeTruthy();
    expect(screen.queryByText("vr")).toBeNull();
    expect(screen.queryByText("pentest")).toBeNull();
    expect(screen.getByText("summary")).toBeTruthy();
    expect(screen.getByText("live")).toBeTruthy();
  });
});
