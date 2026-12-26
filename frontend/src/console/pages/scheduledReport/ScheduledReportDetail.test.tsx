// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ScheduledReportDetail } from "./ScheduledReportDetail";

const apiFetch = vi.hoisted(() => vi.fn());

vi.mock("../../../api/client", () => ({ apiFetch }));

vi.mock("../../../api/scheduledReports", () => ({
  TASK_TERMINAL: { done: true, failed: true, cancelled: true },
  useScheduledReportTask: () => ({ data: undefined }),
}));

afterEach(cleanup);

function renderDetail() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ScheduledReportDetail row={{
        id: "report-1",
        name: "Fleet health",
        report_type: "fleet_health",
        cron_expression: "0 9 * * *",
        is_active: true,
        last_run_at: null,
        created_by: "operator",
        recipient_emails_json: "[\"ops@example.com\"]",
        config_json: "{}",
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      }} />
    </QueryClientProvider>,
  );
}

describe("ScheduledReportDetail trigger confirmation", () => {
  it("requires confirmation and preserves the manual trigger request", async () => {
    apiFetch.mockResolvedValue({ task_id: "manual" });
    renderDetail();

    fireEvent.click(screen.getByRole("button", { name: "trigger now" }));
    expect(await screen.findByRole("alertdialog", { name: "Trigger this report now?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(apiFetch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "trigger now" }));
    fireEvent.click(await screen.findByRole("button", { name: "Trigger report" }));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/scheduled-reports/report-1/trigger", { method: "POST" }));
    expect(await screen.findByText(/queued -- no worker attached/)).toBeTruthy();
  });
});
