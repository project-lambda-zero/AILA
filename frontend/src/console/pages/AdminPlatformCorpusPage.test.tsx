// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import AdminPlatformCorpusPage from "./AdminPlatformCorpusPage";

const states = vi.hoisted(() => ({
  corpus: { current: {} as Record<string, unknown> },
  task: { current: {} as Record<string, unknown> },
  mutation: { current: {} as Record<string, unknown> },
  client: { invalidateQueries: vi.fn() },
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) => queryKey[0] === "admin" ? states.corpus.current : states.task.current,
  useMutation: () => states.mutation.current,
  useQueryClient: () => states.client,
}));

const stats = {
  has_corpus: true,
  corpus_dir: "/tmp/corpus",
  sft_path: "/tmp/corpus/sft.jsonl",
  dpo_path: "/tmp/corpus/dpo.jsonl",
  manifest_path: "/tmp/corpus/manifest.json",
  generated_at: null,
  sft_count: 12,
  dpo_count: 4,
  investigations: 3,
  module_breakdown: { malware: 8, vr: 4 },
  modules: ["malware", "vr"],
  min_turns: 2,
  max_field_chars: 4000,
  skipped_short_branches: 1,
  skipped_unparseable_decisions: 0,
  detail: null,
};

beforeEach(() => {
  states.corpus.current = { data: stats, isPending: false, isError: false, isFetching: false, error: null, refetch: vi.fn() };
  states.task.current = { data: undefined, isPending: false, isError: false, error: null, refetch: vi.fn() };
  states.mutation.current = { isPending: false, mutate: vi.fn(), error: null };
});

afterEach(cleanup);

function renderPage() {
  return render(
    <AdminPlatformCorpusPage
      windowId="platform-corpus"
      title="Platform corpus"
      onBack={vi.fn()}
      onMinimize={vi.fn()}
    />,
  );
}

describe("AdminPlatformCorpusPage module table", () => {
  it("renders populated module rows with numeric values", () => {
    renderPage();
    const region = screen.getByRole("region", { name: "Corpus module breakdown" });
    expect(region.tabIndex).toBe(0);
    expect(screen.getByRole("table", { name: "Corpus module breakdown" })).toBeTruthy();
    expect(screen.getAllByText("malware")).toHaveLength(2);
    expect(screen.getByText("Direct Preference Optimization (DPO) rows")).toBeTruthy();
    expect(screen.getByText("Supervised fine-tuning (SFT) rows")).toBeTruthy();
    expect(screen.getByText(/DPO stores ordered response pairs/)).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Rows" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "8" })).toBeTruthy();
  });

  it("shows a real request error and retries the stats query", () => {
    const refetch = vi.fn();
    states.corpus.current = { data: undefined, isPending: false, isError: true, isFetching: false, error: new Error("offline"), refetch };
    renderPage();
    expect(screen.getByText("Could not load corpus stats")).toBeTruthy();
    expect(screen.getByText(/offline/)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Corpus module breakdown" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalledOnce();
  });
});
