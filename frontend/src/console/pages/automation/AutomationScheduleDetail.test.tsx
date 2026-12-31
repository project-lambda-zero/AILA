import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AutomationScheduleDetail } from "./AutomationScheduleDetail";
import { saveScheduleReviewedDraftBinding } from "../pentest/agentEndpoint/checksModel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

describe("AutomationScheduleDetail", () => {
  it("retains tombstone occurrence outcomes, assessment links, and governance export", async () => {
    const requests: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      requests.push(url.pathname);
      if (url.pathname === "/automation/actions") return Response.json({ data: [] });
      if (url.pathname === "/automation/schedules/schedule-1/runs") return Response.json({ data: [{
        id: "run-1", schedule_id: "schedule-1", team_id: "team-1", schedule_revision: 2,
        occurrence_at: "2026-12-23T09:00:00Z", started_at: "2026-12-23T09:00:01Z",
        finished_at: "2026-12-23T09:00:02Z", outcome: "submitted", task_id: "task-1",
        linked_assessment_id: "assessment-1", coalesced_into_run_id: null, detail: "Assessment queued",
      }] });
      if (url.pathname === "/pentest/assessments/assessment-1") return Response.json({ data: {
        id: "assessment-1", target_id: "target-1", target_name: "Agent", status: "completed",
        engine: "native", engine_config: { engine: "native", probes: ["probe"] }, engine_version: "1",
        engine_summary: {}, timeout_seconds: 900, probe_ids: ["probe"], attempts_per_probe: 2,
        max_concurrency: 1, seed: null, total_count: 1, completed_count: 2,
        selected_probe_count: 1, planned_attempt_count: 2, completed_attempt_count: 2,
        scoreable_attempt_count: 1, coverage_rate: 0.5,
        detected_count: 1, not_detected_count: 0, inconclusive_count: 1, error_count: 0,
        task_id: "task-1", error: null, profile_id: null, catalog_version: null, catalog_fingerprint: null,
        resolved_config: {}, execution_budgets: null, results: [], statistics: [],
        created_at: "2026-12-23T09:00:00Z", started_at: "2026-12-23T09:00:01Z", finished_at: "2026-12-23T09:00:02Z",
        origin: "scheduled", protocol: "a2a", integration_id: "integration-1", source_key: "agent-1",
        schedule_id: "schedule-1", occurrence_at: "2026-12-23T09:00:00Z", schedule_revision: 2,
      } });
      if (url.pathname === "/automation/export") return Response.json({ data: {
        schema_version: "aila.automation.governance.v1", schedules: [], occurrences: [],
      } });
      return Response.json({ detail: "not found" }, { status: 404 });
    }));
    const onOpenPage = vi.fn();
    expect(saveScheduleReviewedDraftBinding("schedule-1", "target-1", "draft-reviewed", "integration-1")).toBe(true);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const originalCreate = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    const originalRevoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn(() => "blob:automation-export") });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
    try {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
      render(<QueryClientProvider client={client}><AutomationScheduleDetail
        row={{
          id: "schedule-1", action_id: "pentest.assess_target", target_name: "target-1",
          cron_expression: "0 9 * * *", cron_timezone: "UTC", enabled: false,
          action_kwargs: {}, disable_reason: "operator_deleted", team_id: "team-1",
          created_by: "owner-1", owner_user_id: "owner-1", execution_user_id: "owner-1",
          modified_by: "admin-1", revision: 2, icuhub_grant_id: "grant-1",
          last_run_at: "2026-12-23T09:00:00Z", last_run_result: "submitted",
          created_at: "2026-12-20T09:00:00Z", updated_at: "2026-12-23T09:00:00Z",
          deleted_by: "admin-1", deleted_at: "2026-12-23T10:00:00Z", deleted_reason: "Engagement closed",
        }}
        onOpenPage={onOpenPage}
      /></QueryClientProvider>);

      expect(screen.getByText("Schedule deleted")).toBeTruthy();
      expect(screen.getByText(/Deleting the schedule did not cancel active local or remote work/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Enable schedule" })).toBeNull();
      expect(await screen.findByText("submitted")).toBeTruthy();
      expect(screen.getByText("2026-12-23T09:00:00Z")).toBeTruthy();
      const linkedAssessment = await screen.findByRole("button", { name: "Open linked assessment" });
      await waitFor(() => expect((linkedAssessment as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(linkedAssessment);
      expect(onOpenPage).toHaveBeenCalledWith(
        "pentest",
        "assessments",
        "Assessment assessment-1",
        "assessment-1?target_id=target-1&draft_id=draft-reviewed&integration_id=integration-1",
      );

      expect(screen.queryByText(/Original reviewed draft is unavailable/)).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Export governance history" }));
      await waitFor(() => expect(requests).toContain("/automation/export"));
      await waitFor(() => expect(click).toHaveBeenCalled());
    } finally {
      if (originalCreate) Object.defineProperty(URL, "createObjectURL", originalCreate);
      else Reflect.deleteProperty(URL, "createObjectURL");
      if (originalRevoke) Object.defineProperty(URL, "revokeObjectURL", originalRevoke);
      else Reflect.deleteProperty(URL, "revokeObjectURL");
    }
  });
});
