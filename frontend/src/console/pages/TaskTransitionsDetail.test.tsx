import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TaskTransitionsDetail } from "./TaskTransitionsDetail";

const transitions = [
  { run_id: "task-1", seq: 1, from_state: "queued", to_state: "running", event: "start", duration_ms: 25, error_class: null, error_message: null, happened_at: "2026-12-25T10:00:00Z", task_id: "task-1" },
  { run_id: "task-1", seq: 2, from_state: "running", to_state: "succeeded", event: "finish", duration_ms: 1200, error_class: null, error_message: null, happened_at: "2026-12-25T10:01:00Z", task_id: "task-1" },
];

function envelope(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(status === 200 ? { data: value } : value), { status, headers: { "Content-Type": "application/json" } });
}

function renderDetail(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><TaskTransitionsDetail row={{ task_id: "task-1", status: "running", track: "default" }} /></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TaskTransitionsDetail", () => {
  it("shows chronological transitions and task fields", async () => {
    const fetchMock = vi.fn().mockResolvedValue(envelope(transitions));
    vi.stubGlobal("fetch", fetchMock);
    renderDetail();

    const history = await screen.findByRole("list", { name: "Workflow transition history" });
    const items = within(history).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain("#1");
    expect(items[0].textContent).toContain("queued → running");
    expect(items[1].textContent).toContain("#2");
    expect(items[1].textContent).toContain("running → succeeded");
    expect(screen.getByText("default")).toBeTruthy();
    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://localhost:8000/tasks/task-1/transitions");
  });

  it("surfaces transition-history errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(envelope({ detail: "Task history unavailable" }, 500)));
    renderDetail();

    expect(await screen.findByText("The service could not complete the request (HTTP 500).")).toBeTruthy();
    expect(screen.queryByText("Task history unavailable")).toBeNull();
    expect(screen.getByText("could not load task transitions")).toBeTruthy();
  });
});
