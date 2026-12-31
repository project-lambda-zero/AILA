// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import LifecyclePage from "./LifecyclePage";

vi.mock("../../../api/admin", () => ({
  usePromptKeys: () => ({ data: [] }),
  useVersionMetrics: () => ({
    data: [{
      key: "vr.researcher.system",
      version: "v1",
      latest_stage: "shadow",
      eval_verdict: "pass",
      eval_run_id: null,
      eval_created_at: null,
      approver_count: 1,
      evaluated_count: 1,
      quorum_accept_rate: 1,
      cost_usd_total: 0.00000123,
      cost_call_count: 2,
      drift_status: "stable",
      drift_last_recorded: null,
    }],
    isLoading: false,
    error: null,
  }),
  useLifecycleTransitions: () => ({ data: [], isLoading: false, error: null }),
  useShadowReport: () => ({ data: null, isLoading: false, error: null, isSuccess: false }),
  useCohortRoute: () => ({ data: null, isLoading: false, error: null, isFetching: false }),
  useLifecycleAction: () => ({ isPending: false, variables: null, mutate: vi.fn() }),
  useCanarySignal: () => ({ isPending: false, mutate: vi.fn() }),
  useShadowRun: () => ({ isPending: false, mutate: vi.fn() }),
}));

afterEach(cleanup);

function renderPage() {
  return render(
    <LifecyclePage
      windowId="admin-lifecycle"
      title="Lifecycle"
      section={null}
      onNavigate={vi.fn()}
      onBack={vi.fn()}
      onMinimize={vi.fn()}
    />,
  );
}

describe("LifecyclePage cost grid", () => {
  it("renders precise sub-cent version spend", async () => {
    renderPage();

    fireEvent.change(screen.getByPlaceholderText("e.g. vr.researcher.system"), {
      target: { value: "vr.researcher.system" },
    });
    fireEvent.click(screen.getByRole("button", { name: "load" }));

    expect(await screen.findByText("$0.00000123 (2)")).toBeTruthy();
    const viewVersion = screen.getByRole("button", { name: "View version v1" });
    expect(viewVersion).toHaveTextContent("View");
    fireEvent.click(viewVersion);
    expect(screen.getByLabelText("version")).toHaveProperty("value", "v1");
  });
});
