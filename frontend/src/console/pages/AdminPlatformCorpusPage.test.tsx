// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import AdminPlatformCorpusPage from "./AdminPlatformCorpusPage";

const states = vi.hoisted(() => ({
  corpus: { current: {} as Record<string, unknown> },
  task: { current: {} as Record<string, unknown> },
  mutation: { current: {} as Record<string, unknown> },
  client: { invalidateQueries: vi.fn() },
  godTier: { current: true },
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) => queryKey[0] === "admin" ? states.corpus.current : states.task.current,
  useMutation: () => states.mutation.current,
  useQueryClient: () => states.client,
}));

vi.mock("../../api/admin", () => ({
  useIsGodTierAdmin: () => states.godTier.current,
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
  states.godTier.current = true;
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

describe("AdminPlatformCorpusPage build policy", () => {
  it("keeps one build entry point and shows the resolved output path in review", () => {
    states.corpus.current = {
      data: { ...stats, has_corpus: false, sft_path: null, dpo_path: null, manifest_path: null },
      isPending: false,
      isError: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    };
    renderPage();

    const builds = screen.getAllByRole("button", { name: "build corpus" });
    expect(builds).toHaveLength(1);
    expect(screen.getAllByText(/resolved output path: .*\/tmp\/corpus/)).toHaveLength(1);
    fireEvent.click(builds[0]!);
    fireEvent.click(screen.getByRole("button", { name: "next" }));
    fireEvent.click(screen.getByRole("button", { name: "next" }));
    expect(screen.getByText("resolved output path")).toBeTruthy();
    expect(screen.getByText("resolved output path").parentElement?.textContent).toContain("/tmp/corpus");
  });

  it("applies the platform-admin export policy to every build control", () => {
    states.godTier.current = false;
    renderPage();

    expect((screen.getByRole("button", { name: "build corpus" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Platform administrator access required")).toBeTruthy();
    expect(screen.queryByText("Corpus module breakdown")).toBeNull();
  });
});
