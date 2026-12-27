// @vitest-environment jsdom

import { QueryClient, QueryClientProvider, type UseQueryResult } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useKnowledgeEntries, useKnowledgeStats } from "./knowledge";

const clients: QueryClient[] = [];

function query<T>(data: unknown, hook: () => UseQueryResult<T>) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data, error: null, meta: {} })));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(hook, { wrapper });
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

describe("knowledge response validation", () => {
  it("rejects malformed histogram arrays instead of rendering empty charts", async () => {
    const { result } = query({
      total_entries: 3,
      edge_count: 1,
      by_namespace: {},
      by_source_type: [],
      by_model: [],
    }, () => useKnowledgeStats());

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toContain("GET /platform/knowledge/stats.by_namespace: expected a JSON array");
  });

  it("rejects an entries page without its total instead of displaying zero", async () => {
    const { result } = query({ items: [] }, () => useKnowledgeEntries({}));

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toContain("GET /platform/knowledge/entries.total: expected a non-negative integer");
    expect(result.current.data).toBeUndefined();
  });

  it("accepts valid corpus totals and histogram buckets", async () => {
    const { result } = query({
      total_entries: 3,
      edge_count: 1,
      by_namespace: [{ key: "vr.operator_note", count: 2 }],
      by_source_type: [{ key: "operator_note", count: 3 }],
      by_model: [],
    }, () => useKnowledgeStats());

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toMatchObject({ total_entries: 3, edge_count: 1 });
    expect(result.current.data?.by_namespace[0].count).toBe(2);
  });

  it("accepts a valid entries page and preserves its pagination total", async () => {
    const { result } = query({
      items: [{
        id: "entry-1",
        namespace: "vr.operator_note",
        content: "Remember the verified remediation.",
        source_type: "operator_note",
        model_id: null,
        created_at: "2026-12-25T00:00:00Z",
        entry_metadata: { title: "Remediation" },
      }],
      total: 51,
    }, () => useKnowledgeEntries({ limit: 50, offset: 0 }));

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.total).toBe(51);
    expect(result.current.data?.items[0].entry_metadata).toEqual({ title: "Remediation" });
  });
});
