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

  it("renders cached transcripts and the preview source notice", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    clients.push(client);
    client.setQueryData(["admin-llm-log-content", "row-1"], {
      prompt_content: JSON.stringify([{ role: "user", content: "Inspect this target" }]),
      response_content: JSON.stringify({ result: "Evidence recorded" }),
      source: "preview",
      task_type: "reasoning",
      config_flag: "llm_seal_store_content_reasoning",
    });

    render(
      <QueryClientProvider client={client}>
        <LlmLogViewer row={{ id: "row-1", model: "test-model" }} />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("status").textContent).toContain("llm_seal_store_content_reasoning=true");
    expect(screen.getByRole("heading", { name: "prompt" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "response" })).toBeTruthy();
    expect(screen.getByText("user")).toBeTruthy();
    expect(screen.getByText("Inspect this target")).toBeTruthy();
    expect(screen.getByText("Result")).toBeTruthy();
    expect(screen.getByText("Evidence recorded")).toBeTruthy();
  });
});
