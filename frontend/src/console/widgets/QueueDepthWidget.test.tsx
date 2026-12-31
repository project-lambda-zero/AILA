// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useAuth } from "../../api/auth";
import { apiFetch } from "../../api/client";
import type * as ApiClient from "../../api/client";
import QueueDepthWidget from "./QueueDepthWidget";

vi.mock("../../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof ApiClient>();
  return { ...actual, apiFetch: vi.fn() };
});

const apiFetchMock = vi.mocked(apiFetch);
const clients: QueryClient[] = [];

function renderWidget(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <QueueDepthWidget moduleId="vr" boundId={null} onOpenPage={vi.fn()} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  apiFetchMock.mockReset();
  useAuth.setState({ user: null });
});

describe("QueueDepthWidget authorization", () => {
  it("does not request the shared queue for a team-scoped admin", () => {
    useAuth.setState({ user: { id: "team-admin", role: "admin", team_id: "team-a" } });

    renderWidget();

    expect(screen.getByText("available to platform admins only")).toBeTruthy();
    expect(screen.queryByText("failed to load")).toBeNull();
    expect(screen.queryByText("no active tasks")).toBeNull();
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it("requests and renders queue counts for a platform admin", async () => {
    useAuth.setState({ user: { id: "platform-admin", role: "admin", team_id: null } });
    apiFetchMock.mockResolvedValue({ queued: 2, running: 1, dead_letter: 513 });

    renderWidget();

    expect(await screen.findByText("queued")).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy();
    expect(screen.getByText("running")).toBeTruthy();
    expect(screen.getByText("1")).toBeTruthy();
    expect(screen.getByText("dead_letter")).toBeTruthy();
    expect(screen.getByText("513")).toBeTruthy();
    expect(apiFetchMock).toHaveBeenCalledWith("/tasks/queue-depth", { signal: expect.any(AbortSignal) });
  });

  it("surfaces queue request errors and retries on demand", async () => {
    useAuth.setState({ user: { id: "platform-admin", role: "admin", team_id: null } });
    apiFetchMock.mockRejectedValueOnce(new Error("queue unavailable")).mockResolvedValueOnce({ queued: 4 });
    renderWidget();

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("queue unavailable"));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("queued")).toBeTruthy();
    expect(screen.getByText("4")).toBeTruthy();
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
  });
});
