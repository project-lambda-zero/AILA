// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useAutomationActions } from "./automation";

const clients: QueryClient[] = [];

function actionsQuery(data: unknown) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data, error: null, meta: {} })));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useAutomationActions(), { wrapper });
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

describe("automation action response validation", () => {
  it("rejects an object instead of presenting an empty action catalog", async () => {
    const { result } = actionsQuery({ actions: [] });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toBe("Invalid automation action catalog: expected an array.");
    expect(result.current.data).toBeUndefined();
  });

  it("accepts a valid empty action catalog", async () => {
    const { result } = actionsQuery([]);

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual([]);
  });
});
