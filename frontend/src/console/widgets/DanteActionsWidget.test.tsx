// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SessionOperationAction } from "../../api/operations";
import { useChatSession } from "../chatSessionStore";
import DanteActionsWidget from "./DanteActionsWidget";

function action(id: string, status: SessionOperationAction["status"]): SessionOperationAction {
  return {
    id,
    kind: "operation",
    operation_id: `http.${id}`,
    label: id,
    summary: `${id} summary`,
    arguments: {},
    risk: "write",
    delivery: "json",
    fingerprint: "fp",
    idempotency_key: `key-${id}`,
    status,
    result: null,
    error: null,
    created_at: "2026-12-08T00:00:00Z",
    updated_at: "2026-12-08T00:00:00Z",
    confirmed_at: null,
    completed_at: null,
  };
}

afterEach(() => {
  cleanup();
  useChatSession.setState({ sessionId: null });
  vi.unstubAllGlobals();
});

describe("DanteActionsWidget durable operation backlog", () => {
  it("filters only by server status, without an acted-message override", async () => {
    useChatSession.setState({ sessionId: "session-1" });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      total: 1,
      page: 1,
      page_size: 50,
      pages: 1,
      items: [{
        message_id: "message-1",
        role: "assistant",
        content: "operations",
        actions: [action("needs-approval", "pending"), action("finished", "completed"), action("needs-browser", "requires_ui")],
      }],
    }), { status: 200, headers: { "Content-Type": "application/json" } })));

    render(
      <QueryClientProvider client={client}>
        <DanteActionsWidget moduleId="new_module" boundId={null} onOpenPage={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("needs-approval")).toBeTruthy();
    expect(screen.getByText("needs-browser")).toBeTruthy();
    expect(screen.queryByText("finished")).toBeNull();
    client.clear();
  });
});
