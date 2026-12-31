// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";

import VRTargetDetail from "./VRTargetDetail";

const TARGET_ID = "00000000-0000-0000-0000-000000000000";
const TARGET_PATH = `/vr/targets/${TARGET_ID}`;
const clients: QueryClient[] = [];

type FetchMock = Mock<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>;

const row = {
  id: TARGET_ID,
  display_name: "Recovered target",
  kind: "source_repo",
  status: "active",
  analysis_state: "ready",
  analysis_stages: {},
  tags: [],
  secondary_languages: [],
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(status === 200 ? { data } : { detail: data }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function requestPath(input: RequestInfo | URL): string {
  return new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).pathname;
}

function renderDetail() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { retry: false } } });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <VRTargetDetail row={row} onOpenXray={vi.fn()} />
    </QueryClientProvider>,
  );
}

function expectNoTargetActions() {
  for (const name of ["edit", "retry analysis", "re-analyze", "re-rank", "refresh source", "SAST prepared audit", "delete", "Open X-Ray"]) {
    expect(screen.queryByRole("button", { name })).toBeNull();
  }
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("VRTargetDetail entity resolution", () => {
  it("shows a retryable not-found error for a phantom id without fanout or ghost mutations, then recovers", async () => {
    let missing = true;
    const fetchMock: FetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = requestPath(input);
      if (path === TARGET_PATH && (!init?.method || init.method === "GET")) {
        return Promise.resolve(missing ? jsonResponse("target missing", 404) : jsonResponse(row));
      }
      return Promise.resolve(jsonResponse([]));
    });
    vi.stubGlobal("fetch", fetchMock);
    renderDetail();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load target");
    expect(alert.textContent).toContain("target missing");
    expect(alert.textContent).not.toContain('{"detail":');
    expect(screen.queryByText("Recovered target")).toBeNull();
    expectNoTargetActions();
    expect(fetchMock.mock.calls.map(([input]) => requestPath(input))).toEqual([TARGET_PATH]);
    expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);

    missing = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry target query" }));
    const title = await screen.findByRole("button", { name: "Recovered target" });
    fireEvent.click(title);
    expect((screen.getByRole("button", { name: "retry analysis" }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "delete" }) as HTMLButtonElement).disabled).toBe(false);
    expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
  });

  it("rejects a successful response whose id does not match the requested entity", async () => {
    const fetchMock: FetchMock = vi.fn((input: RequestInfo | URL) => {
      if (requestPath(input) === TARGET_PATH) return Promise.resolve(jsonResponse({ ...row, id: "different-target" }));
      return Promise.resolve(jsonResponse([]));
    });
    vi.stubGlobal("fetch", fetchMock);
    renderDetail();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Target not found");
    expect(alert.textContent).toContain(TARGET_ID);
    expect(alert.textContent).not.toContain('{"data":');
    expect(alert.textContent).not.toContain("different-target");
    expect(screen.queryByText("Recovered target")).toBeNull();
    expectNoTargetActions();
    expect(fetchMock.mock.calls.map(([input]) => requestPath(input))).toEqual([TARGET_PATH]);
  });

  it("does not render pending phases when the investigation feed fails, and retries that feed", async () => {
    let investigationsFail = true;
    const fetchMock: FetchMock = vi.fn((input: RequestInfo | URL) => {
      const path = requestPath(input);
      if (path === TARGET_PATH) return Promise.resolve(jsonResponse(row));
      if (path === "/vr/investigations") {
        return Promise.resolve(investigationsFail ? jsonResponse("investigations offline", 500) : jsonResponse([]));
      }
      return Promise.resolve(jsonResponse([]));
    });
    vi.stubGlobal("fetch", fetchMock);
    renderDetail();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load target investigations");
    expect(alert.textContent).toContain("The service could not complete the request (HTTP 500).");
    expect(alert.textContent).not.toContain("investigations offline");
    expect(alert.textContent).not.toContain('{"detail":');
    expect(screen.queryByText("Recovered target")).toBeNull();
    expectNoTargetActions();

    investigationsFail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry investigations query" }));
    expect(await screen.findByRole("button", { name: "Recovered target" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the unresolved loading state free of target actions and dependent reads", () => {
    const fetchMock: FetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    renderDetail();

    expect(screen.getByText("Loading target…")).toBeTruthy();
    expectNoTargetActions();
    expect(fetchMock.mock.calls.map(([input]) => requestPath(input))).toEqual([TARGET_PATH]);
  });
});
