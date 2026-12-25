// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import PlatformHealthStatus from "./PlatformHealthStatus";

const clients: QueryClient[] = [];

function renderStatus(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <PlatformHealthStatus />
    </QueryClientProvider>,
  );
}

function health(status: "healthy" | "degraded" | "unhealthy"): Response {
  return Response.json({
    data: {
      status,
      checks: {
        database: { status: "up", latency_ms: 2, message: null },
        redis: { status: status === "healthy" ? "up" : "degraded", latency_ms: 90, message: status === "healthy" ? null : "Redis latency is elevated" },
      },
    },
    error: null,
    meta: {},
  });
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

describe("PlatformHealthStatus", () => {
  it("surfaces a degraded 200 health response and its affected check", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => health("degraded")));
    renderStatus();

    expect(await screen.findByRole("alert", { name: "Platform health: degraded" })).toBeTruthy();
    expect(screen.getByText("degraded", { selector: "strong" })).toBeTruthy();
    expect(screen.getByText("redis: degraded")).toBeTruthy();
    expect(screen.getByText("-- Redis latency is elevated")).toBeTruthy();
  });

  it("renders health request errors with a working retry instead of an empty state", async () => {
    let attempt = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      attempt += 1;
      return attempt === 1
        ? Response.json({ detail: "health probe unavailable" }, { status: 500 })
        : health("healthy");
    }));
    renderStatus();

    expect(await screen.findByText("Could not load platform health.")).toBeTruthy();
    expect(screen.queryByText("No health checks reported.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByRole("status", { name: "Platform health: healthy" })).toBeTruthy();
    expect(attempt).toBe(2);
  });

  it("rejects malformed check collections and retries without inventing healthy checks", async () => {
    let attempt = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      attempt += 1;
      return attempt === 1
        ? Response.json({ data: { status: "healthy", checks: [] }, error: null, meta: {} })
        : health("healthy");
    }));
    renderStatus();

    expect(await screen.findByText(/GET \/health\.checks: expected a JSON object/)).toBeTruthy();
    expect(screen.queryByText("No health checks reported.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByRole("status", { name: "Platform health: healthy" })).toBeTruthy();
    expect(attempt).toBe(2);
  });
});
