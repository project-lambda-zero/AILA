// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useTarget, useTargetSearch } from "./intake";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("target search transport", () => {
  it("sends search and filters, pages by server offset, and resolves direct prefill by ID", async () => {
    const requested: URL[] = [];
    let firstSignal: AbortSignal | null | undefined;
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (requested.length === 0) firstSignal = init?.signal;
      requested.push(url);
      if (url.pathname === "/vr/targets/target-direct") return Response.json({ data: { id: "target-direct", display_name: "Direct target", kind: "elf" } });
      if (url.pathname === "/vr/targets") {
        const offset = Number(url.searchParams.get("offset") ?? "0");
        const q = url.searchParams.get("q") ?? "";
        const rows = Array.from({ length: 60 }, (_, index) => ({ id: `target-${index}`, display_name: `${q}-${index}`, kind: "elf" }));
        return Response.json({ data: rows.slice(offset, offset + 50), meta: { total: 60, offset, limit: 50 } });
      }
      return Response.json({ detail: "not found" }, { status: 404 });
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const search = renderHook(() => useTargetSearch("vr", { query: "needle", workspaceId: "ws-1", kind: "elf" }), { wrapper });
    await waitFor(() => expect(search.result.current.isSuccess, search.result.current.error?.message).toBe(true));
    expect(search.result.current.data?.pages[0]?.items).toHaveLength(50);
    const first = requested[0];
    expect(firstSignal).toBeInstanceOf(AbortSignal);
    expect(first.searchParams.get("q")).toBe("needle");
    expect(first.searchParams.get("workspace_id")).toBe("ws-1");
    expect(first.searchParams.get("kind")).toBe("elf");
    expect(first.searchParams.get("limit")).toBe("50");
    expect(search.result.current.data?.pages[0]?.total).toBe(60);
    await search.result.current.fetchNextPage();
    await waitFor(() => expect(search.result.current.data?.pages).toHaveLength(2));
    expect(search.result.current.hasNextPage).toBe(false);
    expect(requested.at(-1)?.searchParams.get("offset")).toBe("50");
    const direct = renderHook(() => useTarget("vr", "target-direct"), { wrapper });
    await waitFor(() => expect(direct.result.current.data?.display_name).toBe("Direct target"));
    expect(requested.at(-1)?.pathname).toBe("/vr/targets/target-direct");
    client.clear();
  });
});
