// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { apiFetch } from "../../api/client";
import type * as ApiClient from "../../api/client";
import McpHealthWidget from "./McpHealthWidget";

vi.mock("../../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof ApiClient>();
  return { ...actual, apiFetch: vi.fn() };
});

const apiFetchMock = vi.mocked(apiFetch);
const clients: QueryClient[] = [];

function server(error: string | null, status = "unreachable") {
  return {
    id: "mcp-1",
    name: "edge",
    status,
    latency_ms: null,
    last_probed_at: "2026-12-30T00:00:00Z",
    tool_count: 3,
    error,
    module_scope: "platform",
  };
}

function renderWidget(onOpenPage = vi.fn()): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <McpHealthWidget moduleId="admin" boundId={null} onOpenPage={onOpenPage} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  apiFetchMock.mockReset();
});

describe("McpHealthWidget diagnostics", () => {
  it("preserves diagnostics beyond 500 characters, redacts secrets, and links to remediation", async () => {
    const onOpenPage = vi.fn();
    apiFetchMock.mockResolvedValue([server(`${"x".repeat(650)} END-MARKER password=supersecret https://user:pass@example.com`)]);
    renderWidget(onOpenPage);

    const summary = await screen.findByText(/error details \(/);
    fireEvent.click(summary);
    const details = summary.closest("details");
    expect(details?.open).toBe(true);
    expect(details?.textContent).toContain("END-MARKER");
    expect(details?.textContent).toContain("password=[redacted]");
    expect(details?.textContent).toContain("https://[redacted]@example.com");
    expect(details?.textContent).not.toContain("supersecret");
    expect(details?.textContent).not.toContain("user:pass");
    expect(screen.getByRole("note").textContent).toContain("Complete sanitized diagnostic shown; 4000-character display limit not reached.");
    expect(screen.getByRole("note").textContent).toContain("Check network reachability, server configuration, and credentials");

    fireEvent.click(screen.getByRole("button", { name: "Open MCP server settings for edge" }));
    expect(onOpenPage).toHaveBeenCalledWith("admin", "mcp-servers", "MCP servers");
  });

  it("enforces the explicit 4000-character bound and reports the omitted count", async () => {
    apiFetchMock.mockResolvedValue([server(`${"a".repeat(4000)}TAIL-MARKER`)]);
    renderWidget();

    const summary = await screen.findByText(/error details \(/);
    fireEvent.click(summary);
    const details = summary.closest("details");
    expect(details?.querySelector("p")?.textContent).toHaveLength(4000);
    expect(details?.textContent).not.toContain("TAIL-MARKER");
    expect(screen.getByRole("note").textContent).toContain("Diagnostic truncated: showing the first 4000 of 4011 sanitized characters; 11 omitted.");
  });

  it("retries transport failures and preserves server and instance navigation", async () => {
    const onOpenPage = vi.fn();
    apiFetchMock.mockRejectedValueOnce(new Error("probe offline")).mockResolvedValueOnce([server(null, "reachable")]);
    renderWidget(onOpenPage);

    expect((await screen.findByRole("alert")).textContent).toContain("probe offline");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    fireEvent.click(await screen.findByRole("button", { name: "edge" }));
    expect(onOpenPage).toHaveBeenCalledWith("admin", "mcp-servers", "MCP servers");
    fireEvent.click(screen.getByRole("button", { name: "3 tools" }));
    expect(onOpenPage).toHaveBeenCalledWith("admin", "mcp-instances", "MCP instances");
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
  });
});
