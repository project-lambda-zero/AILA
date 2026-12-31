// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import TaskQueuePage from "./TaskQueuePage";

vi.mock("../TaskTransitionsDetail", () => ({
  TaskTransitionsDetail: ({ row }: { row: Record<string, unknown> }) => (
    <div>task transitions for {String(row.task_id)}</div>
  ),
}));

const clients: QueryClient[] = [];
let fetchMock: ReturnType<typeof vi.fn>;
let queueDepthFails = false;
let currentQueued = 3;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderPage(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <TaskQueuePage
        windowId="admin-task-queue"
        title="Task queue"
        section={null}
        onNavigate={vi.fn()}
        onBack={vi.fn()}
        onMinimize={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  queueDepthFails = false;
  currentQueued = 3;
  fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const method = init?.method ?? "GET";
    if (method === "GET" && path.endsWith("/tasks/queue-depth")) {
      return queueDepthFails
        ? jsonResponse({ detail: "unavailable" }, 503)
        : jsonResponse({ data: { queued: currentQueued, failed: 99 } });
    }
    if (method === "GET" && path.endsWith("/tasks")) {
      return jsonResponse({
        data: [{ task_id: "task-1", track: "default", status: "queued", fn_path: "aila.tests.task", created_at: null }],
        meta: { total: 1, offset: 0, limit: 50 },
      });
    }
    if (method === "POST" && path.endsWith("/tasks/drain")) {
      return jsonResponse({ data: { pending: 3, draining: true } });
    }
    if (method === "POST" && path.endsWith("/tasks/requeue-failed")) {
      return jsonResponse({ data: { requeued: 2 } });
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

describe("TaskQueuePage destructive-action confirmation", () => {
  it("confirms drain with the queued count from queue-depth and posts the real drain action", async () => {
    renderPage();

    expect(await screen.findByText("3 queued tasks")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "drain" }));
    const dialog = await screen.findByRole("alertdialog", { name: "drain" });
    expect(await within(dialog).findByText(/Current queue depth: 3 queued tasks/)).toBeTruthy();
    expect(within(dialog).getByText(/New task submissions from every caller are rejected/)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "drain" }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input, init]) => (
        new URL(String(input)).pathname.endsWith("/tasks/drain") && init?.method === "POST"
      ))).toBe(true);
    });
  });

  it("confirms only the requeue endpoint's 24-hour scope and posts that action", async () => {
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "requeue failed" }));
    const dialog = await screen.findByRole("alertdialog", { name: "requeue failed" });
    expect(within(dialog).getByText(/failed within the last 24 hours/)).toBeTruthy();
    expect(within(dialog).queryByText(/99/)).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "requeue failed" }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input, init]) => (
        new URL(String(input)).pathname.endsWith("/tasks/requeue-failed") && init?.method === "POST"
      ))).toBe(true);
    });
  });

  it("retains the task transition history drill-down", async () => {
    renderPage();

    fireEvent.click(await screen.findByText("task-1"));
    expect(await screen.findByText("task transitions for task-1")).toBeTruthy();
  });

  it("revalidates a changed count before allowing the destructive confirmation", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "drain" }));
    const dialog = await screen.findByRole("alertdialog", { name: "drain" });
    expect(within(dialog).getByText(/Current queue depth: 3 queued tasks/)).toBeTruthy();

    currentQueued = 5;
    fireEvent.click(within(dialog).getByRole("button", { name: "drain" }));
    expect(await within(dialog).findByText(/Current queue depth: 5 queued tasks/)).toBeTruthy();
    expect(fetchMock.mock.calls.some(([input, init]) => (
      new URL(String(input)).pathname.endsWith("/tasks/drain") && init?.method === "POST"
    ))).toBe(false);

    fireEvent.click(within(dialog).getByRole("button", { name: "drain" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([input, init]) => (
      new URL(String(input)).pathname.endsWith("/tasks/drain") && init?.method === "POST"
    ))).toBe(true));
  });

  it("keeps drain unavailable during a depth outage and recovers with a fresh count", async () => {
    queueDepthFails = true;
    renderPage();

    expect(await screen.findByRole("alert")).toHaveTextContent("Queue depth unavailable");
    expect(screen.queryByRole("button", { name: "drain" })).toBeNull();
    expect(fetchMock.mock.calls.some(([input, init]) => (
      new URL(String(input)).pathname.endsWith("/tasks/drain") && init?.method === "POST"
    ))).toBe(false);

    queueDepthFails = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry queue depth" }));
    fireEvent.click(await screen.findByRole("button", { name: "drain" }));
    const dialog = await screen.findByRole("alertdialog", { name: "drain" });
    expect(within(dialog).getByText(/Current queue depth: 3 queued tasks/)).toBeTruthy();
  });
});
