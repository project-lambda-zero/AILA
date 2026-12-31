import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";

import XRayPage from "./XRayPage";

const INVESTIGATION_ID = "synthetic-vr-investigation";
const DETAIL_PATH = `/vr/investigations/${INVESTIGATION_ID}`;
const clients: QueryClient[] = [];

type FetchInput = RequestInfo | URL;
type FetchMock = Mock<(input: FetchInput, init?: RequestInit) => Promise<Response>>;

function requestUrl(input: FetchInput): URL {
  if (typeof input === "string") return new URL(input);
  if (input instanceof URL) return input;
  return new URL(input.url);
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function successPayload(path: string, branches: Record<string, unknown>[]): unknown {
  if (path === "/me/integrations/icuhub") return { status: "unlinked", grant_id: null };
  if (path.endsWith("/branches")) return branches;
  if (/\/(hypotheses|messages|ledger|mcp-calls)$/.test(path)) return [];
  if (path.endsWith("/dispatch")) return { phases: [], visited: [], current: [] };
  return {};
}

function stubApi(
  detail: () => Response | Promise<Response>,
  messagesFail: () => boolean = () => false,
  branches: Record<string, unknown>[] = [],
) {
  const fetchMock: FetchMock = vi.fn((input: FetchInput, init?: RequestInit): Promise<Response> => {
    const path = requestUrl(input).pathname;
    if (path === DETAIL_PATH && (!init?.method || init.method === "GET")) return Promise.resolve(detail());
    if (path === `${DETAIL_PATH}/messages` && messagesFail()) {
      return Promise.resolve(jsonResponse({ detail: "synthetic messages failure" }, 500));
    }
    if (init?.method === "POST" || init?.method === "PATCH") return Promise.resolve(jsonResponse({}));
    return Promise.resolve(jsonResponse(successPayload(path, branches)));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderPage(investigationId: string | null = INVESTIGATION_ID, section = "overview"): void {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <XRayPage
        section={section}
        investigationId={investigationId}
        windowId="synthetic-vr-xray-window"
        title="synthetic VR x-ray"
        isFocused
        onNavigate={vi.fn()}
        onBack={vi.fn()}
        onMinimize={vi.fn()}
        onToggleFullscreen={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

function statusBadge(label: string): HTMLElement {
  return screen.getByRole("status", { name: `run status ${label}` });
}

function openPalette(): HTMLElement {
  fireEvent.keyDown(window, { key: "/" });
  return screen.getByRole("dialog", { name: "X-Ray command palette" });
}

function expectNoRunCommands(palette: HTMLElement): void {
  for (const label of [
    "pause investigation",
    "resume investigation",
    "generate narrative",
    "re-verify outcome",
    "export report (json)",
    "favorite",
    "unfavorite",
    "reset investigation",
    "re-enqueue investigation",
  ]) {
    expect(within(palette).queryByText(label)).toBeNull();
  }
}

function expectNoMutations(fetchMock: FetchMock): void {
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST" || init?.method === "PATCH")).toBe(false);
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const UNRESOLVED_DETAILS: Array<[string, Record<string, unknown>, string]> = [
  ["statusless", { id: INVESTIGATION_ID, title: "Statusless investigation" }, "unknown"],
  ["unrecognized", { id: INVESTIGATION_ID, title: "Unknown-state investigation", status: "unrecognized_state" }, "unrecognized_state"],
];

describe("XRayPage investigation detail lifecycle", () => {
  it("reports a rejected detail without a live cockpit and recovers through Retry", async () => {
    let rejected = true;
    const fetchMock = stubApi(() =>
      rejected
        ? jsonResponse({ detail: "synthetic detail failure" }, 500)
        : jsonResponse({ id: INVESTIGATION_ID, title: "Recovered investigation", status: "running", outcome_count: 1 }),
    );
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load investigation.");
    expect(alert.textContent).toContain("The service could not complete the request (HTTP 500).");
    expect(alert.textContent).not.toContain("synthetic detail failure");
    expect(alert.textContent).not.toContain('{"detail":');
    expect(statusBadge("error").getAttribute("data-status-tone")).toBe("inactive");
    expect(screen.queryByRole("status", { name: "run status running" })).toBeNull();
    expect(screen.queryByText(/No turn-by-turn transcript/)).toBeNull();
    for (const name of ["pause", "resume", "narrative", "re-verify", "export", "reset", "re-enqueue"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect((screen.getByRole("button", { name: "send" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.keyDown(window, { key: "p" });
    const palette = openPalette();
    expect(within(palette).getByText("layout · overview")).not.toBeNull();
    expectNoRunCommands(palette);
    expectNoMutations(fetchMock);
    expect(fetchMock.mock.calls.map(([input]) => requestUrl(input).pathname)).toEqual([DETAIL_PATH]);
    fireEvent.keyDown(screen.getByRole("combobox", { name: "command palette query" }), { key: "Escape" });

    rejected = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    const pause = await screen.findByRole("button", { name: "pause" });
    expect((pause as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(statusBadge("running").getAttribute("data-status-tone")).toBe("active");
    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(([input, init]) => requestUrl(input).pathname === DETAIL_PATH && (!init?.method || init.method === "GET"))).toHaveLength(2);
    });
  });

  it("rejects a mismatched entity response without fanout or enabled destructive actions", async () => {
    const fetchMock = stubApi(() => jsonResponse({ id: "different-investigation", title: "Wrong investigation", status: "running", outcome_count: 1 }));
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Investigation not found.");
    expect(alert.textContent).toContain(INVESTIGATION_ID);
    expect(alert.textContent).not.toContain('{"data":');
    expect(alert.textContent).not.toContain("different-investigation");
    expect(screen.queryByRole("button", { name: "reset" })).toBeNull();
    expect(screen.queryByRole("button", { name: "re-enqueue" })).toBeNull();
    expect(screen.queryByText("Wrong investigation")).toBeNull();
    expect(statusBadge("error").getAttribute("data-status-tone")).toBe("inactive");

    const palette = openPalette();
    expectNoRunCommands(palette);
    expectNoMutations(fetchMock);
    expect(fetchMock.mock.calls.map(([input]) => requestUrl(input).pathname)).toEqual([DETAIL_PATH]);
  });

  it("keeps loading inactive and exposes no run commands", () => {
    const fetchMock = stubApi(() => new Promise<Response>(() => {}));
    renderPage();

    expect(screen.getByText("loading investigation…")).not.toBeNull();
    expect(statusBadge("loading").getAttribute("data-status-tone")).toBe("inactive");
    expect(statusBadge("loading").getAttribute("data-status-state")).toBe("muted");
    expect(screen.queryByRole("status", { name: "run status running" })).toBeNull();

    fireEvent.keyDown(window, { key: "p" });
    const palette = openPalette();
    expectNoRunCommands(palette);
    expectNoMutations(fetchMock);
  });

  it("surfaces a dependent-feed failure instead of an empty cockpit and retries it", async () => {
    let messagesFail = true;
    const fetchMock = stubApi(
      () => jsonResponse({ id: INVESTIGATION_ID, title: "Loaded investigation", status: "running", outcome_count: 0 }),
      () => messagesFail,
    );
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load investigation data.");
    expect(alert.textContent).toContain("messages: The service could not complete the request (HTTP 500).");
    expect(alert.textContent).not.toContain("synthetic messages failure");
    expect(alert.textContent).not.toContain('{"detail":');
    expect(screen.queryByText(/No turn-by-turn transcript/)).toBeNull();

    messagesFail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry investigation data" }));
    expect(await screen.findByRole("button", { name: "pause" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(([input]) => requestUrl(input).pathname === `${DETAIL_PATH}/messages`)).toHaveLength(2);
    });
  });

  it("renders a successful empty transcript without confusing it with an error", async () => {
    stubApi(() => jsonResponse({ id: INVESTIGATION_ID, title: "Empty investigation", status: "created", outcome_count: 0 }));
    renderPage();

    expect(await screen.findByText(/No turn-by-turn transcript was recorded/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByRole("button", { name: "reset" }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "re-enqueue" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("requires a case/team-sensitive review before raw export", async () => {
    stubApi(() => jsonResponse({ id: INVESTIGATION_ID, title: "Sensitive investigation", status: "completed", outcome_count: 0 }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    renderPage();
    expect(await screen.findByText(/No turn-by-turn transcript was recorded/)).toBeTruthy();

    const palette = openPalette();
    fireEvent.click(within(palette).getByText("Export raw investigation data (JSON)"));
    const confirmation = await screen.findByRole("alertdialog", { name: "Export raw investigation data?" });
    expect(confirmation.textContent).toContain("Case VR-");
    expect(confirmation.textContent).toContain("Sensitive investigation");
    expect(confirmation.textContent).toContain("team");
    expect(confirmation.textContent).toContain("No redaction is applied");
    expect(confirmation.textContent).toContain("retention controls");
    expect(click).not.toHaveBeenCalled();

    fireEvent.click(within(confirmation).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog", { name: "Export raw investigation data?" })).toBeNull());
    expect(click).not.toHaveBeenCalled();
  });

  it("keeps an unbound page unknown rather than running", () => {
    const fetchMock = stubApi(() => jsonResponse({}));
    renderPage(null);

    expect(screen.getByText(/no investigation bound/i)).not.toBeNull();
    expect(statusBadge("unknown").getAttribute("data-status-tone")).toBe("inactive");
    expect(screen.queryByRole("status", { name: "run status running" })).toBeNull();
    fireEvent.keyDown(window, { key: "p" });
    expectNoMutations(fetchMock);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(UNRESOLVED_DETAILS)("keeps a %s detail inactive and blocks keyboard and palette run commands", async (_label, detail, badgeLabel) => {
    const fetchMock = stubApi(() => jsonResponse(detail));
    renderPage();

    const pause = await screen.findByRole("button", { name: "pause" });
    expect((pause as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "reset" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "re-enqueue" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "favorite investigation" }) as HTMLButtonElement).disabled).toBe(true);
    expect(statusBadge(badgeLabel).getAttribute("data-status-tone")).toBe("inactive");
    expect(statusBadge(badgeLabel).getAttribute("data-status-state")).toBe("muted");
    expect(screen.queryByRole("status", { name: "run status running" })).toBeNull();

    fireEvent.keyDown(window, { key: "p" });
    const palette = openPalette();
    expectNoRunCommands(palette);
    expectNoMutations(fetchMock);
  });

  it.each([
    ["running", "pause", "pause investigation", "resume investigation"],
    ["paused", "resume", "resume investigation", "pause investigation"],
  ])("preserves %s controls, palette commands, and the p shortcut", async (status, controlName, presentCommand, absentCommand) => {
    const fetchMock = stubApi(() => jsonResponse({ id: INVESTIGATION_ID, title: "Loaded investigation", status, outcome_count: 1 }));
    renderPage();

    const controlButton = await screen.findByRole("button", { name: controlName });
    expect((controlButton as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "narrative" }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "re-verify" }) as HTMLButtonElement).disabled).toBe(false);
    expect(statusBadge(status).getAttribute("data-status-tone")).toBe("active");

    const palette = openPalette();
    expect(within(palette).getByText(presentCommand)).not.toBeNull();
    expect(within(palette).queryByText(absentCommand)).toBeNull();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "command palette query" }), { key: "Escape" });
    fireEvent.keyDown(window, { key: "p" });
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input, init]) => requestUrl(input).pathname === `${DETAIL_PATH}/${controlName}` && init?.method === "POST"),
      ).toBe(true);
    });
  });

  it.each(["completed", "failed"])("keeps %s details controllable without offering pause or resume", async (status) => {
    const fetchMock = stubApi(() => jsonResponse({ id: INVESTIGATION_ID, title: "Finished investigation", status, outcome_count: 1 }));
    renderPage();

    const pause = await screen.findByRole("button", { name: "pause" });
    expect((pause as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "reset" }) as HTMLButtonElement).disabled).toBe(false);
    expect(statusBadge(status).getAttribute("data-status-tone")).toBe("active");

    fireEvent.keyDown(window, { key: "p" });
    const palette = openPalette();
    expect(within(palette).queryByText("pause investigation")).toBeNull();
    expect(within(palette).queryByText("resume investigation")).toBeNull();
    expect(within(palette).getByText("reset investigation")).not.toBeNull();
    expectNoMutations(fetchMock);
  });

  it("shows branch closure reasons without labeling paused branches as live", async () => {
    stubApi(
      () => jsonResponse({ id: INVESTIGATION_ID, title: "Paused investigation", status: "paused", outcome_count: 0 }),
      () => false,
      [{
        id: "branch-1",
        investigation_id: INVESTIGATION_ID,
        persona_voice: "halvar",
        status: "abandoned",
        closed_reason: "reviewer_rejected",
        turn_count: 3,
      }],
    );
    renderPage(INVESTIGATION_ID, "graphs");

    expect(await screen.findByText("abandoned · reviewer_rejected")).toBeTruthy();
    expect(screen.getAllByText("1 branches").length).toBeGreaterThan(0);
    expect(screen.queryByText("1 live loops")).toBeNull();
  });
});
