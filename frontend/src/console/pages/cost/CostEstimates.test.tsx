import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import CostEstimates from "./CostEstimates";

function renderEstimates() {
  const queryClient = new QueryClient();
  const onViewRoi = vi.fn();
  render(
    <QueryClientProvider client={queryClient}>
      <CostEstimates onViewRoi={onViewRoi} />
    </QueryClientProvider>,
  );
  return { queryClient, onViewRoi };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CostEstimates", () => {
  it("posts team-scoped pre-scan inputs and renders historical and worst-case breakdown rows", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      data: {
        estimated_cost_usd: 2.34567,
        confidence: "worst_case",
        breakdown: [
          { task_type: "vr.static_analysis", avg_cost_usd: 0.123456, sample_count: 7 },
          { task_type: "malware.triage", avg_cost_usd: 0.4096, sample_count: 0 },
        ],
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderEstimates();

    const targetCount = screen.getByLabelText("Pre-scan target count");
    await user.clear(targetCount);
    await user.type(targetCount, "12");
    await user.type(screen.getByLabelText("Task types"), "vr.static_analysis, malware.triage");
    await user.click(screen.getByRole("button", { name: "Estimate pre-scan cost" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:8000/cost/estimate",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          target_count: 12,
          task_types: ["vr.static_analysis", "malware.triage"],
        }),
      }),
    );

    expect(await screen.findByText("$2.35")).toBeInTheDocument();
    expect(screen.getByText("Worst case")).toBeInTheDocument();
    expect(screen.getByText("At least one task type has no team history")).toBeInTheDocument();
    const historicalRow = screen.getByRole("row", { name: /vr\.static_analysis/ });
    expect(historicalRow).toHaveTextContent("Historical average");
    expect(historicalRow).toHaveTextContent("$0.1235");
    expect(historicalRow).toHaveTextContent("7");
    const fallbackRow = screen.getByRole("row", { name: /malware\.triage/ });
    expect(fallbackRow).toHaveTextContent("Worst-case fallback");
    expect(fallbackRow).toHaveTextContent("$0.4096");
    expect(fallbackRow).toHaveTextContent("0");
  });

  it("posts completed-run details, renders the human estimate, refreshes ROI, and opens the ROI overview", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      data: {
        estimated_hours: 3.25,
        human_cost_usd: 487.5,
        confidence: "medium",
        reasoning: "Manual triage and validation would require two analyst passes.",
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    const { queryClient, onViewRoi } = renderEstimates();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");

    await user.type(screen.getByLabelText("Completed run ID"), "run-complete-42");
    const targetCount = screen.getByLabelText("Completed-run target count");
    await user.clear(targetCount);
    await user.type(targetCount, "4");
    const findings = screen.getByLabelText("Finding count");
    await user.clear(findings);
    await user.type(findings, "7");
    await user.type(screen.getByLabelText("Task types performed"), "vr.static_analysis, vr.dynamic_analysis");
    const duration = screen.getByLabelText("Scan duration (minutes)");
    await user.clear(duration);
    await user.type(duration, "12.5");
    await user.click(screen.getByRole("button", { name: "Estimate human cost" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:8000/cost/estimate-human",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          run_id: "run-complete-42",
          target_count: 4,
          finding_count: 7,
          task_types_performed: ["vr.static_analysis", "vr.dynamic_analysis"],
          scan_duration_minutes: 12.5,
        }),
      }),
    );

    expect(await screen.findByText("$487.50")).toBeInTheDocument();
    expect(screen.getByText("3.25 estimated hours")).toBeInTheDocument();
    expect(screen.getByText("medium")).toBeInTheDocument();
    expect(screen.getByText("Manual triage and validation would require two analyst passes.")).toBeInTheDocument();
    await waitFor(() => expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["cost", "roi"] }));

    await user.click(screen.getByRole("button", { name: "View ROI overview" }));
    expect(onViewRoi).toHaveBeenCalledTimes(1);
  });

  it("surfaces pre-scan and human-estimate API errors", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "Team context required for cost estimation" }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "LLM client unavailable" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderEstimates();

    await user.type(screen.getByLabelText("Task types"), "vr.static_analysis");
    await user.click(screen.getByRole("button", { name: "Estimate pre-scan cost" }));
    const scanError = await screen.findByRole("alert");
    expect(within(scanError).getByText("Team context required for cost estimation")).toBeInTheDocument();
    expect(screen.queryByText("Estimated LLM cost")).not.toBeInTheDocument();

    await user.type(screen.getByLabelText("Completed run ID"), "missing-run");
    await user.type(screen.getByLabelText("Task types performed"), "vr.static_analysis");
    await user.click(screen.getByRole("button", { name: "Estimate human cost" }));
    expect(await screen.findByText("The service could not complete the request (HTTP 503).")).toBeInTheDocument();
    expect(screen.queryByText("Human-equivalent cost")).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
