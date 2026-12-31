// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LlmChatTranscript } from "./LlmLogEntry";

import { LlmLogViewer } from "./LlmLogViewer";

const clients: QueryClient[] = [];

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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

    expect(screen.getByRole("status").textContent).toContain("Retention configuration affects future calls only");
    expect(screen.getByRole("status").textContent).toContain("sensitive prompts and responses");
    expect(screen.getByRole("status").textContent).not.toContain("llm_seal_store_content_reasoning=true");
    expect(screen.getByRole("link", { name: /review Data Protection/ })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "prompt" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "response" })).toBeTruthy();
    expect(screen.getByText("user")).toBeTruthy();
    expect(screen.getByText("Inspect this target")).toBeTruthy();
    expect(screen.getByText("Result")).toBeTruthy();
    expect(screen.getByText("Evidence recorded")).toBeTruthy();
  });

  it("does not imply that future retention can recover a missing historical body", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    clients.push(client);
    client.setQueryData(["admin-llm-log-content", "row-missing"], {
      prompt_content: null,
      response_content: null,
      source: "missing",
      task_type: "reasoning",
      config_flag: "llm_seal_store_content_reasoning",
    });
    render(<QueryClientProvider client={client}><LlmLogViewer row={{ id: "row-missing" }} /></QueryClientProvider>);

    expect(screen.getByRole("status").textContent).toContain("no body or preview was retained");
    expect(screen.getByRole("status").textContent).toContain("cannot reveal this call's body");
    expect(screen.getByRole("status").textContent).toContain("backups and deletion");
  });

  it("distinguishes retained encrypted content from a missing body", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    clients.push(client);
    client.setQueryData(["admin-llm-log-content", "row-encrypted"], {
      prompt_content: null,
      response_content: null,
      source: "encrypted",
      task_type: "reasoning",
      config_flag: "llm_seal_store_content_reasoning",
    });
    render(<QueryClientProvider client={client}><LlmLogViewer row={{ id: "row-encrypted" }} /></QueryClientProvider>);

    const notice = screen.getByRole("status").textContent ?? "";
    expect(notice).toContain("retained only in encrypted form");
    expect(notice).toContain("cannot decrypt it here");
    expect(notice).not.toContain("no body or preview was retained");
    expect(notice).toContain("Retention configuration affects future calls only");
  });

  it("keeps unexpected upstream error bodies out of the trusted viewer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("sensitive-stack-canary", { status: 502 })));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    clients.push(client);
    render(<QueryClientProvider client={client}><LlmLogViewer row={{ id: "row-error" }} /></QueryClientProvider>);

    expect(await screen.findByText(/Could not load stored content for this call/)).toBeTruthy();
    expect(document.body).not.toHaveTextContent("sensitive-stack-canary");
    expect(screen.getByRole("button", { name: "Retry content request" })).toBeTruthy();
  });
});

describe("LlmChatTranscript parsing", () => {
  it("parses each distinct non-chat body once and reuses it on unchanged rerenders", () => {
    const parse = vi.spyOn(JSON, "parse");
    const objectBody = JSON.stringify({ result: "Evidence recorded" });
    const view = render(<LlmChatTranscript value={objectBody} />);
    expect(parse).toHaveBeenCalledTimes(1);
    view.rerender(<LlmChatTranscript value={objectBody} />);
    expect(parse).toHaveBeenCalledTimes(1);

    const invalidChat = JSON.stringify([{ unexpected: true }]);
    view.rerender(<LlmChatTranscript value={invalidChat} />);
    expect(parse).toHaveBeenCalledTimes(2);
    view.rerender(<LlmChatTranscript value={invalidChat} />);
    expect(parse).toHaveBeenCalledTimes(2);
  });
});
