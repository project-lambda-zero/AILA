// @vitest-environment jsdom

import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useDocTopics } from "./docs";

const transport = vi.hoisted(() => ({ fetch: vi.fn() }));

vi.mock("./client", () => ({ apiFetch: transport.fetch }));

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

afterEach(() => cleanup());
beforeEach(() => transport.fetch.mockReset());

describe("docs topic-list contract", () => {
  it.each([
    ["a successful HTML response", "<html><body>proxy login</body></html>"],
    ["a non-array JSON response", { data: [] }],
    ["an invalid topic entry", [{ slug: "deployment", title: 42 }]],
  ])("rejects %s instead of returning it as topics", async (_name, response) => {
    transport.fetch.mockResolvedValue(response);
    const { result } = renderHook(() => useDocTopics(), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toBe("GET /docs/topics returned a malformed topic list");
    expect(result.current.data).toBeUndefined();
  });
});
