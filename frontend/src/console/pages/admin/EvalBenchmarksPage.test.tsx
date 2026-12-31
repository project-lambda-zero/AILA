// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import EvalBenchmarksPage from "./EvalBenchmarksPage";

vi.mock("../../../api/admin", () => ({
  useEvalRuns: () => ({ data: [], isLoading: false, isFetching: false, error: null }),
  usePromptKeys: () => ({ data: [], isLoading: false, error: null }),
  useRegisterBenchmark: () => ({ isPending: false, mutate: vi.fn() }),
  useStartEvalRun: () => ({ isPending: false, mutate: vi.fn() }),
}));

afterEach(cleanup);

function renderPage(): void {
  render(<EvalBenchmarksPage windowId="eval" title="eval" section={null} onNavigate={() => undefined} onBack={() => undefined} onMinimize={() => undefined} />);
}

describe("EvalBenchmarksPage case removal focus", () => {
  it("moves focus to the next or previous surviving case and finally the remaining disabled row", () => {
    renderPage();
    const add = screen.getByRole("button", { name: "+ case" });
    fireEvent.click(add);
    fireEvent.click(add);
    expect(screen.getAllByRole("button", { name: /Remove case/ })).toHaveLength(3);

    fireEvent.click(screen.getByRole("button", { name: "Remove case 1" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove case 1" }));
    fireEvent.click(add);
    fireEvent.click(screen.getByRole("button", { name: "Remove case 2" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove case 2" }));
    fireEvent.click(add);
    fireEvent.click(screen.getByRole("button", { name: "Remove case 3" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove case 2" }));

    fireEvent.click(screen.getByRole("button", { name: "Remove case 1" }));
    const remaining = screen.getByRole("button", { name: "Remove case 1" });
    expect(document.activeElement).toBe(remaining);
    expect(remaining).toBeDisabled();
  });
});
