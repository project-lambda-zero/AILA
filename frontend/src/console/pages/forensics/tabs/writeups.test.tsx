import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WriteupsTab } from "./writeups";

const MARKDOWN = "# Persistence\n\nSee [the artifact](https://example.test/artifact).";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("WriteupsTab content", () => {
  it("renders Markdown by default and exposes the exact raw source on demand", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [{
      id: "writeup-1",
      investigation_id: "inv-1",
      title: "Persistence timeline",
      content_markdown: MARKDOWN,
      methodology: "timeline review",
      artifacts_referenced: ["artifact-1"],
      created_at: "2026-12-25T00:00:00Z",
    }] }), { status: 200, headers: { "content-type": "application/json" } })));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <WriteupsTab projectId="p1" onOpenInvestigation={() => {}} />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole("row", { name: /Persistence timeline/ }));
    expect(await screen.findByRole("heading", { name: "Persistence" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "the artifact" }).getAttribute("href")).toBe("https://example.test/artifact");
    expect(screen.queryByText(MARKDOWN, { selector: "pre" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Raw Markdown" }));
    const raw = document.querySelector("pre.forensics-writeup-content");
    expect(raw?.textContent).toBe(MARKDOWN);
    expect(screen.queryByRole("heading", { name: "Persistence" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Rendered" }));
    expect(await screen.findByRole("heading", { name: "Persistence" })).toBeTruthy();
    client.clear();
  });
});
