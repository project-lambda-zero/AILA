// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import PatchAttemptsPage from "./PatchAttemptsPage";

const { attempt, listFilters } = vi.hoisted(() => ({
  attempt: {
    id: "attempt-1",
    investigation_id: "inv-1",
    outcome_id: "outcome-1",
    module_id: "vr",
    team_id: "team-1",
    finding_ref: "finding-42",
    synth_model: "model-x",
    synth_task_type: "patch_synthesis",
    synth_prompt_tokens: 1200,
    synth_completion_tokens: 300,
    synth_cost_usd: 0.25,
    patch_diff: "diff --git a/src/fix.ts b/src/fix.ts\n+const fixed = true;",
    patch_files: ["src/fix.ts"],
    verify_status: "rejected",
    verify_backend: "pytest",
    verify_exit_code: 1,
    verify_stdout: "1 failed, 4 passed",
    verify_stderr: "assertion failed",
    verify_duration_s: 2.5,
    verify_reason: "regression test failed",
    harness: { command: "pytest tests/test_fix.ts", sandbox: "isolated" },
    total_cost_usd: 1.25,
    created_at: "2026-12-25T10:00:00Z",
    updated_at: "2026-12-25T10:01:00Z",
  },
  listFilters: [] as Record<string, unknown>[],
}));

vi.mock("../../../api/platformAdmin", () => ({
  usePatchAttempts: (filters: Record<string, unknown>) => {
    listFilters.push(filters);
    return {
      data: { attempts: [attempt], count: 1, limit: 50, offset: 0 },
      isLoading: false,
      isFetching: false,
      error: null,
    };
  },
  usePatchAttempt: (id: string | null) => ({
    data: id === "attempt-1" ? attempt : undefined,
    isLoading: false,
    error: null,
  }),
}));

beforeEach(() => { listFilters.length = 0; });
afterEach(cleanup);

function renderPage(): void {
  render(
    <PatchAttemptsPage
      windowId="admin-patch-attempts"
      title="Patch attempts"
      section={null}
      onNavigate={vi.fn()}
      onBack={vi.fn()}
      onMinimize={vi.fn()}
    />,
  );
}

describe("PatchAttemptsPage", () => {
  it("shows attempts and drills into diff, verifier, harness, and cost evidence", async () => {
    renderPage();

    expect(screen.getByText("finding-42")).toBeTruthy();
    expect(screen.getAllByText("rejected").length).toBeGreaterThan(0);
    expect(screen.getByText("$1.25")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Inspect attempt-1" }));

    expect(await screen.findByText(/const fixed = true/)).toBeTruthy();
    expect(screen.getByText("1 failed, 4 passed")).toBeTruthy();
    expect(screen.getByText("assertion failed")).toBeTruthy();
    expect(screen.getByText("regression test failed")).toBeTruthy();
    expect(screen.getByText("$0.25")).toBeTruthy();
    expect(screen.getByText("1,200")).toBeTruthy();
    expect(screen.getByText("pytest tests/test_fix.ts")).toBeTruthy();
  });

  it("applies all server-side filters and resets pagination", async () => {
    renderPage();

    fireEvent.change(screen.getByPlaceholderText("all investigations"), { target: { value: " inv-9 " } });
    fireEvent.change(screen.getByPlaceholderText("all modules"), { target: { value: " malware " } });
    fireEvent.change(screen.getByDisplayValue("all verdicts"), { target: { value: "error" } });
    fireEvent.click(screen.getByRole("button", { name: "apply filters" }));

    await waitFor(() => {
      expect(listFilters.at(-1)).toMatchObject({
        investigationId: "inv-9",
        moduleId: "malware",
        verifyStatus: "error",
        offset: 0,
        limit: 50,
      });
    });
  });
});
