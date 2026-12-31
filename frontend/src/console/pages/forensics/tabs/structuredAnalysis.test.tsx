import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NetworkAnalysisTab } from "./structuredAnalysis";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("structured analysis field disclosure", () => {
  it("states its projection and exposes late, omitted, and nested fields in every full record", async () => {
    const rows = Array.from({ length: 61 }, (_, index) => Object.fromEntries([
      ...Array.from({ length: 11 }, (__, field) => [`field_${field + 1}`, `value-${index + 1}-${field + 1}`]),
      ...(index === 60 ? [["late_field", "after-sixty"], ["nested_record", { detail: "nested-value" }]] : []),
    ]));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: { protocol_hierarchy: rows } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <NetworkAnalysisTab projectId="p1" onOpenInvestigation={() => {}} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(/Showing 10 of 13 fields/)).toBeTruthy();
    expect(screen.queryByRole("columnheader", { name: "late field" })).toBeNull();
    const summary = screen.getByText("Full record 61");
    const disclosure = summary.closest("details");
    expect(disclosure).not.toBeNull();
    fireEvent.click(summary);
    expect(await screen.findByText("late_field")).toBeTruthy();
    expect(screen.getByText("after-sixty")).toBeTruthy();
    expect(screen.getByText("nested_record")).toBeTruthy();
    client.clear();
  });
});
