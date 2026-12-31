// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useDataRows } from "./useDataRows";

let client: QueryClient;
let requested: URL[];
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
const response = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  requested = [];
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("useDataRows global ordering and bounded scans", () => {
  it("sends allowlisted sort before pagination and resets to page one", async () => {
    vi.stubGlobal("fetch", async (input: string) => {
      const url = new URL(input);
      requested.push(url);
      const rows = [{ id: "low", score: 1 }, { id: "global-max", score: 100 }, { id: "middle", score: 50 }];
      const direction = url.searchParams.get("order") === "desc" ? -1 : 1;
      rows.sort((a, b) => (a.score - b.score) * direction || a.id.localeCompare(b.id));
      const offset = Number(url.searchParams.get("offset") ?? "0");
      return response({ data: rows.slice(offset, offset + 2), meta: { total: 3, offset, limit: 2 } });
    });
    const { result } = renderHook(() => useDataRows({
      title: "sortable", endpoint: "/sortable",
      columns: [{ field: "id", label: "id" }, { field: "score", label: "score" }],
      pagination: true, paginationParams: "offset", serverSort: { fields: ["score"] },
    }), { wrapper });
    await waitFor(() => expect(result.current.rows).toHaveLength(2));
    act(() => result.current.setPage(2));
    await waitFor(() => expect(result.current.page).toBe(2));
    act(() => result.current.cycleSort("score"));
    await waitFor(() => expect(requested.some((url) => url.searchParams.get("sort_by") === "score" && url.searchParams.get("order") === "asc")));
    expect(result.current.page).toBe(1);
    expect(result.current.sortScope).toBe("server");
    act(() => result.current.cycleSort("score"));
    await waitFor(() => expect(result.current.rows[0]?.["id"]).toBe("global-max"));
    const descending = requested.at(-1)!;
    expect(descending.searchParams.get("sort_by")).toBe("score");
    expect(descending.searchParams.get("order")).toBe("desc");
    expect(descending.searchParams.get("offset")).toBe("0");
    act(() => result.current.cycleSort("score"));
    await waitFor(() => expect(result.current.sort).toBeNull());
  });

  it("rejects a restored sort outside the server allowlist", async () => {
    window.history.replaceState(null, "", "/?dp_test%3Asort=" + encodeURIComponent(JSON.stringify({
      sort: { field: "score", direction: "descending" }, page: 1, pageSize: 1000,
    })));
    vi.stubGlobal("fetch", async (input: string) => {
      requested.push(new URL(input));
      return response({ data: [{ name: "Alpha", score: 3 }], meta: { total: 300 } });
    });
    const { result } = renderHook(() => useDataRows({
      title: "allowlist", endpoint: "/allowlist",
      columns: [{ field: "name", label: "name" }, { field: "score", label: "score" }],
      serverSort: { fields: ["name"] }, pagination: true,
    }, "test:sort"), { wrapper });
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    expect(result.current.sort).toBeNull();
    expect(result.current.page).toBe(1);
    expect(result.current.pageSize).toBe(50);
    expect(requested[0].searchParams.has("sort_by")).toBe(false);
  });

  it("caps client-only scans at 1,000 rows with four concurrent requests and no full 15-second rescan", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    vi.stubGlobal("fetch", async (input: string) => {
      const url = new URL(input);
      requested.push(url);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      const offset = Number(url.searchParams.get("offset") ?? "0");
      const limit = Number(url.searchParams.get("limit") ?? "50");
      const rows = Array.from({ length: 10_000 }, (_, index) => ({ id: `row-${index}`, name: index % 2 ? "match" : "other" }));
      return response({ data: rows.slice(offset, offset + limit), meta: { total: rows.length, offset, limit } });
    });
    const { result } = renderHook(() => useDataRows({
      title: "bounded", endpoint: "/bounded",
      columns: [{ field: "id", label: "id" }, { field: "name", label: "name" }],
      pagination: true, paginationParams: "offset", filters: [{ name: "name", label: "name", type: "text" }],
    }), { wrapper });
    await waitFor(() => expect(result.current.rows).toHaveLength(50));
    const baseline = requested.length;
    vi.useFakeTimers();
    act(() => result.current.setFilter("name", "match"));
    await act(async () => { await vi.advanceTimersByTimeAsync(15_250); });
    vi.useRealTimers();
    await waitFor(() => expect(result.current.scanTruncated).toBe(true));
    const scanRequests = requested.slice(baseline);
    expect(scanRequests.map((url) => url.searchParams.get("offset"))).toEqual(["0", "200", "400", "600", "800"]);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(result.current.allRows).toHaveLength(1000);
    expect(result.current.total).toBe(500);
  });

  it("restores a validated view and clears all filters without a stale query string", async () => {
    window.history.replaceState(null, "", "/?dp_test%3Aview=" + encodeURIComponent(JSON.stringify({
      filters: { name: "match", unknown: "discard" }, sort: { field: "name", direction: "descending" }, page: 2, pageSize: 25,
    })));
    const { result } = renderHook(() => useDataRows({
      title: "restorable", endpoint: "/restorable", columns: [{ field: "name", label: "name" }],
      filters: [{ name: "name", label: "name", type: "text", server: true }], pagination: true,
    }, "test:view"), { wrapper });
    expect(result.current.filterVals).toEqual({ name: "match" });
    expect(result.current.page).toBe(2);
    expect(result.current.pageSize).toBe(25);
    expect(result.current.sort).toEqual({ field: "name", direction: "descending" });
    act(() => result.current.clearFilters());
    await waitFor(() => expect(result.current.activeFilterCount).toBe(0));
    const params = new URLSearchParams(window.location.search);
    expect(JSON.parse(params.get("dp_test:view") ?? "{}").filters).toEqual({});
    expect(result.current.page).toBe(1);
  });
});
