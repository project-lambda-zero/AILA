// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { usePersonaRegistry } from "./personaRouting";

const clients: QueryClient[] = [];

function registryQuery(data: unknown) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data, error: null, meta: {} })));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => usePersonaRegistry(), { wrapper });
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

describe("persona routing response validation", () => {
  it("rejects malformed persona arrays before the routing editor maps them", async () => {
    const { result } = registryQuery([{ module_id: "vr", module_label: "VR", personas: {} }]);

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toContain("GET /platform/agents/persona-registry[0].personas: expected a JSON array");
    expect(result.current.data).toBeUndefined();
  });

  it("accepts registered modules and bounded task-type options", async () => {
    const { result } = registryQuery([{
      module_id: "vr",
      module_label: "Vulnerability research",
      personas: [{ voice: "maddie", role: "researcher", task_type_options: ["vr_research", "vr_critic"] }],
    }]);

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.[0].personas[0].task_type_options).toEqual(["vr_research", "vr_critic"]);
  });
});
