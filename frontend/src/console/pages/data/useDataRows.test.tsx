// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PAGE_CONFIGS } from "../configs";
import { PAGE_SIZE, useDataRows } from "./useDataRows";

let queryClient: QueryClient;
let requested: URL[];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  requested = [];
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    requested.push(url);
    if (url.pathname === "/malware/targets") {
      return jsonResponse({
        data: [
          { id: "target-1", display_name: "Target one" },
          { id: "target-2", display_name: "Target two" },
        ],
        meta: { total: 2, offset: 0, limit: PAGE_SIZE },
      });
    }
    if (url.pathname === "/malware/observations") {
      const target = url.searchParams.get("target_id");
      if (target !== "target-1" && target !== "target-2") {
        return jsonResponse({ detail: "target_id required" }, 422);
      }
      const offset = Number(url.searchParams.get("offset") ?? "0");
      const limit = Number(url.searchParams.get("limit") ?? String(PAGE_SIZE));
      const rows = Array.from({ length: 120 }, (_, index) => ({
        id: `${target}-obs-${String(index + 1).padStart(3, "0")}`,
        kind: "function_named",
        target_id: target,
      }));
      return jsonResponse({
        data: rows.slice(offset, offset + limit),
        meta: { total: rows.length, offset, limit },
      });
    }
    return jsonResponse({ detail: "not found" }, 404);
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  window.history.replaceState(null, "", "/");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useDataRows scope", () => {
  it("resets malware observations from page 2 to page 1 and offset 0 on scope change", async () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useDataRows(PAGE_CONFIGS["malware:observations"]), { wrapper });

    await waitFor(() => expect(result.current.rows[0]?.["id"]).toBe("target-1-obs-001"));
    expect(result.current.activeScope).toBe("target-1");
    expect(result.current.page).toBe(1);

    act(() => result.current.setPage(2));
    await waitFor(() => expect(result.current.rows[0]?.["id"]).toBe(`target-1-obs-${String(PAGE_SIZE + 1).padStart(3, "0")}`));
    expect(result.current.page).toBe(2);

    act(() => result.current.setScope("target-2"));
    expect(result.current.page).toBe(1);
    expect(result.current.activeScope).toBe("target-2");
    await waitFor(() => expect(result.current.rows[0]?.["id"]).toBe("target-2-obs-001"));

    const scopedRequests = requested.filter((url) =>
      url.pathname === "/malware/observations" && url.searchParams.get("target_id") === "target-2",
    );
    expect(scopedRequests.length).toBeGreaterThan(0);
    expect(scopedRequests.at(-1)?.searchParams.get("offset")).toBe("0");
    expect(scopedRequests.at(-1)?.searchParams.get("limit")).toBe(String(PAGE_SIZE));
    expect(scopedRequests.some((url) => url.searchParams.get("offset") === String(PAGE_SIZE))).toBe(false);
  });
});

const hookWrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

describe("useDataRows data truthfulness", () => {
  it("infers numeric alignment from every loaded row when the first value is null", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse([
      { score: null, mixed: 1, numeric_strings: "1", forced: null, cost: null },
      { score: 7, mixed: "not numeric", numeric_strings: "2", forced: null, cost: null },
      { score: "8.5", mixed: null, numeric_strings: "3", forced: null, cost: null },
    ]));
    const { result } = renderHook(() => useDataRows({
      title: "numeric inference",
      endpoint: "/numeric-inference",
      columns: [
        { field: "score", label: "score" },
        { field: "mixed", label: "mixed" },
        { field: "numeric_strings", label: "numeric strings" },
        { field: "forced", label: "forced", numeric: true },
        { field: "cost", label: "cost", kind: "cost" },
      ],
    }), { wrapper: hookWrapper });

    await waitFor(() => expect(result.current.rows).toHaveLength(3));

    expect(result.current.numericFields.has("score")).toBe(true);
    expect(result.current.numericFields.has("mixed")).toBe(false);
    expect(result.current.numericFields.has("numeric_strings")).toBe(false);
    expect(result.current.numericFields.has("forced")).toBe(true);
    expect(result.current.numericFields.has("cost")).toBe(true);
  });

  it("surfaces a parent-scope failure instead of resolving to an empty collection", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse({ detail: "scope unavailable" }, 503));
    const { result } = renderHook(() => useDataRows({
      title: "scoped rows",
      endpoint: "/scoped-rows",
      scopeFrom: { endpoint: "/scope-error" },
      columns: [{ field: "id", label: "id" }],
    }), { wrapper: hookWrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(result.current.error?.message).toContain("HTTP 503");
    expect(result.current.isLoading).toBe(false);
    expect(result.current.rows).toEqual([]);
  });

  it("exposes live fetching and placeholder status while retaining the previous page", async () => {
    let releasePage: () => void = () => undefined;
    const pageGate = new Promise<void>((resolve) => {
      releasePage = resolve;
    });
    vi.stubGlobal("fetch", async (input: string) => {
      const url = new URL(input);
      const offset = Number(url.searchParams.get("offset") ?? "0");
      if (offset === PAGE_SIZE) await pageGate;
      const rows = Array.from({ length: PAGE_SIZE * 2 }, (_, index) => ({ id: `retained-${index + 1}` }));
      return jsonResponse({
        data: rows.slice(offset, offset + PAGE_SIZE),
        meta: { total: rows.length, offset, limit: PAGE_SIZE },
      });
    });
    const { result } = renderHook(() => useDataRows({
      title: "retained rows",
      endpoint: "/retained-rows",
      pagination: true,
      paginationParams: "offset",
      columns: [{ field: "id", label: "id" }],
    }), { wrapper: hookWrapper });

    await waitFor(() => expect(result.current.rows[0]?.["id"]).toBe("retained-1"));
    act(() => result.current.setPage(2));

    await waitFor(() => {
      expect(result.current.isFetching).toBe(true);
      expect(result.current.isPlaceholderData).toBe(true);
    });
    expect(result.current.rows[0]?.["id"]).toBe("retained-1");

    releasePage();
    await waitFor(() => expect(result.current.rows[0]?.["id"]).toBe(`retained-${PAGE_SIZE + 1}`));
    expect(result.current.isFetching).toBe(false);
    expect(result.current.isPlaceholderData).toBe(false);
  });

  it("clamps an out-of-range page only after the fresh shrunken collection arrives", async () => {
    let total = PAGE_SIZE * 3;
    let releasePage: () => void = () => undefined;
    const pageGate = new Promise<void>((resolve) => {
      releasePage = resolve;
    });
    vi.stubGlobal("fetch", async (input: string) => {
      const url = new URL(input);
      const offset = Number(url.searchParams.get("offset") ?? "0");
      if (offset === PAGE_SIZE * 2) await pageGate;
      const rows = Array.from({ length: total }, (_, index) => ({ id: `shrinking-${index + 1}` }));
      return jsonResponse({
        data: rows.slice(offset, offset + PAGE_SIZE),
        meta: { total, offset, limit: PAGE_SIZE },
      });
    });
    const { result } = renderHook(() => useDataRows({
      title: "shrinking rows",
      endpoint: "/shrinking-rows",
      pagination: true,
      paginationParams: "offset",
      columns: [{ field: "id", label: "id" }],
    }), { wrapper: hookWrapper });

    await waitFor(() => expect(result.current.rows[0]?.["id"]).toBe("shrinking-1"));
    total = PAGE_SIZE;
    act(() => result.current.setPage(3));

    await waitFor(() => expect(result.current.isPlaceholderData).toBe(true));
    expect(result.current.page).toBe(3);
    expect(result.current.rows[0]?.["id"]).toBe("shrinking-1");

    releasePage();
    await waitFor(() => {
      expect(result.current.page).toBe(1);
      expect(result.current.pageCount).toBe(1);
      expect(result.current.rows[0]?.["id"]).toBe("shrinking-1");
    });
  });
});
