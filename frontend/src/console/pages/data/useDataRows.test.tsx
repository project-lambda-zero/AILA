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
