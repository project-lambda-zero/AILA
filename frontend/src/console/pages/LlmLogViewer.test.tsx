// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { LlmLogViewer } from "./LlmLogViewer";

const clients: QueryClient[] = [];

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
});

describe("LlmLogViewer summary", () => {
  it("keeps sub-cent call spend visible in the cost field", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    clients.push(client);

    render(
      <QueryClientProvider client={client}>
        <LlmLogViewer row={{ model: "test-model", cost_usd: 0.00000123 }} />
      </QueryClientProvider>,
    );

    expect(screen.getByText("cost")).toBeTruthy();
    expect(screen.getByText("$0.00000123")).toBeTruthy();
  });
});
