// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OperationDescriptor } from "../../api/operations";
import type { ModulePageProps } from "../contract";
import { ADMIN_CATS } from "../nav";
import OperationsPage from "./OperationsPage";
import { PAGE_REGISTRY } from "./registry";

vi.mock("../window", () => ({
  ConsoleWindow: ({ children }: { children: ReactNode }) => <section>{children}</section>,
}));

const clients: QueryClient[] = [];
const READ: OperationDescriptor = {
  operation_id: "http.inspect_target",
  origin: "http",
  module_id: "operations",
  server_id: null,
  summary: "Inspect target",
  description: "Inspect one authorized target",
  examples: [],
  input_schema: { type: "object", properties: {} },
  output_schema: null,
  risk: "read",
  delivery: "json",
  required_role: null,
  grant_required: false,
  fingerprint: "fp-inspect",
  presentation: "structured",
  binding: { method: "GET", path: "/operations/inspect" },
};

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function dataJson(value: unknown, status = 200): Response {
  return json({ data: value, error: null, meta: {} }, status);
}

function pageProps(): ModulePageProps {
  return {
    windowId: "operations",
    title: "admin · operations",
    section: null,
    investigationId: null,
    onBack: vi.fn(),
    onMinimize: vi.fn(),
    onNavigate: vi.fn(),
  };
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

describe("OperationsPage", () => {
  it("is registered on the real operations surface", () => {
    expect(ADMIN_CATS.find((group) => group.cat === "operations")?.items).toContain("operations");
    expect(PAGE_REGISTRY["admin:operations"]).toBeDefined();
  });

  it("opens and browses without a session, then creates one for the first invocation", async () => {
    const requests: { method: string; pathname: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url, "http://test");
      const method = (init?.method ?? "GET").toUpperCase();
      requests.push({ method, pathname: url.pathname });
      if (method === "GET" && url.pathname === "/operations") {
        return dataJson({ items: [READ], total: 1, module_counts: { operations: 1 }, origin_counts: { http: 1 } });
      }
      if (method === "GET" && url.pathname === `/operations/${READ.operation_id}`) return dataJson(READ);
      if (method === "POST" && url.pathname === "/sessions") {
        return dataJson({ session_id: "session-new", user_id: "operator-1", title: "Operations", created_at: "2026-12-16T00:00:00Z" }, 201);
      }
      if (method === "POST" && url.pathname === `/sessions/session-new/operations/${READ.operation_id}/invoke`) {
        return dataJson({
          action: null,
          result: { status: "completed", operation_id: READ.operation_id, data: { value: "ready" }, error: null, proposal: null },
          message: null,
        });
      }
      return json({ detail: "not found" }, 404);
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    clients.push(client);
    render(
      <QueryClientProvider client={client}>
        <OperationsPage {...pageProps()} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("1 shown · 1 matching operations")).toBeTruthy();
    expect(requests.filter((request) => request.method === "POST" && request.pathname === "/sessions")).toHaveLength(0);
    expect(requests.filter((request) => request.pathname === "/operations")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: /Inspect target/ }));
    expect(await screen.findByRole("button", { name: "run read operation" })).toBeTruthy();
    expect(requests.filter((request) => request.method === "POST" && request.pathname === "/sessions")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "run read operation" }));
    await waitFor(() => {
      expect(requests).toContainEqual({
        method: "POST",
        pathname: `/sessions/session-new/operations/${READ.operation_id}/invoke`,
      });
    });
    expect(requests.filter((request) => request.method === "POST" && request.pathname === "/sessions")).toHaveLength(1);
  });

  it("turns malformed catalog success payloads into a retryable named error", async () => {
    let attempt = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      attempt += 1;
      return dataJson(attempt === 1
        ? { items: {}, total: 0, module_counts: {}, origin_counts: {} }
        : { items: [READ], total: 1, module_counts: { operations: 1 }, origin_counts: { http: 1 } });
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    clients.push(client);
    render(
      <QueryClientProvider client={client}>
        <OperationsPage {...pageProps()} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Operation catalog unavailable")).toBeTruthy();
    expect(screen.getByText(/GET \/operations\.items: expected a JSON array/)).toBeTruthy();
    expect(screen.queryByText("No operations found")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "retry operation search" }));

    expect(await screen.findByText("1 shown · 1 matching operations")).toBeTruthy();
    expect(attempt).toBe(2);
  });
});
