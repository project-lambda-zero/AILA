// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import EvalSuitesPage from "./EvalSuitesPage";

const { run } = vi.hoisted(() => ({
  run: {
    id: "run-1",
    suite: "cybench",
    status: "completed",
    solved_count: 1,
    total_count: 1,
    total_cost_usd: 0.00000456,
    created_at: "2026-12-16T09:00:00Z",
    finished_at: "2026-12-16T09:01:00Z",
    results: [],
  },
}));

vi.mock("../../../api/admin", () => ({
  useEvalSuiteLeaderboard: () => ({
    data: [{ suite: "cybench", solved_count: 1, total_count: 1, solve_rate: 1, avg_cost_usd: 0.00000123, last_run_at: null }],
    isLoading: false,
    error: null,
  }),
  useEvalSuiteRuns: () => ({ data: [run], isLoading: false, error: null, refetch: vi.fn() }),
  useEvalSuiteRun: () => ({
    data: {
      ...run,
      total_cost_usd: 0.00000567,
      results: [{
        task_id: "task-1",
        name: "Sub-cent task",
        category: null,
        investigation_id: null,
        status: "scored",
        solved: true,
        cost_usd: 0.00000789,
        polarity: null,
      }],
    },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
  useStartEvalSuiteRun: () => ({ isPending: false, mutate: vi.fn() }),
  useCollectEvalSuiteRun: () => ({ isPending: false, mutate: vi.fn() }),
}));

afterEach(cleanup);

describe("EvalSuitesPage cost fields", () => {
  it("preserves sub-cent precision in leaderboard, run, detail, and task grids", () => {
    render(
      <EvalSuitesPage
        windowId="admin-eval-suites"
        title="Evaluation suites"
        section={null}
        onNavigate={vi.fn()}
        onBack={vi.fn()}
        onMinimize={vi.fn()}
      />,
    );

    expect(screen.getByText("$0.00000123")).toBeTruthy();
    expect(screen.getByText("$0.00000456")).toBeTruthy();
    expect(screen.getByText("$0.00000567")).toBeTruthy();
    expect(screen.getByText("$0.00000789")).toBeTruthy();
  });
});
