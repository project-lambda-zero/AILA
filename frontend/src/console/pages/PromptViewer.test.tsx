// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { AgentPromptViewer, PromptBodyDetail, PromptFullViewer, type PromptDetailPayload } from "./PromptViewer";

const clients: QueryClient[] = [];

function client(): QueryClient {
  const value = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(value);
  return value;
}

afterEach(() => {
  cleanup();
  for (const value of clients.splice(0)) value.clear();
});

describe("PromptViewer", () => {
  it("renders cached prompt metadata and body with an accessible copy action", () => {
    const queryClient = client();
    queryClient.setQueryData<PromptDetailPayload>(["admin-prompt-body", "agent.prompt"], {
      key: "agent.prompt",
      version: "v3",
      body: "Inspect the supplied evidence.",
      content_hash: "hash",
      author: "operator",
      notes: "",
      aliases: ["agent.default"],
      created_at: "2026-12-17T00:00:00Z",
    });
    render(
      <QueryClientProvider client={queryClient}>
        <AgentPromptViewer row={{ prompt_key: "agent.prompt", name: "researcher" }} close={() => {}} />
      </QueryClientProvider>,
    );

    expect(screen.getByText("Inspect the supplied evidence.")).toBeTruthy();
    expect(screen.getByText("v3")).toBeTruthy();
    expect(screen.getByText("agent.default")).toBeTruthy();
    expect(screen.getByRole("button", { name: "copy prompt" })).toBeTruthy();
  });

  it("uses the shared empty state when no prompt text exists", () => {
    const queryClient = client();
    render(
      <QueryClientProvider client={queryClient}>
        <PromptFullViewer row={{ key: "", body: "" }} close={() => {}} />
      </QueryClientProvider>,
    );
    expect(screen.getByText("no prompt text")).toBeTruthy();
  });

  it("keeps the detail copy action and verbatim body", () => {
    render(<PromptBodyDetail body={"first line\nsecond line"} />);
    expect(screen.getByRole("button", { name: "copy prompt" })).toBeTruthy();
    expect(screen.getByText(/first line/)).toHaveProperty("tagName", "PRE");
  });
});
