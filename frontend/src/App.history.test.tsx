// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import App from "./App";
import type { ModulePageProps } from "./console/contract";

const queryClients: QueryClient[] = [];

function renderApp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClients.push(client);
  return render(<QueryClientProvider client={client}><App /></QueryClientProvider>);
}

vi.mock("./api/auth", () => {
  const state = {
    status: "authed",
    user: { id: "user-1", username: "operator", role: "operator", team_id: "team-1" },
  };
  return { useAuth: Object.assign(<T,>(selector: (current: typeof state) => T): T => selector(state), { subscribe: () => () => {} }) };
});
vi.mock("./api/admin", () => ({ useTeamScope: () => ({ query: { isPending: false, isError: false }, teams: [{ id: "team-1", name: "Team One" }], teamId: "team-1", isPlatformAdmin: false, canSwitchTeam: false, ready: true, generation: 0 }) }));
vi.mock("./api/onboarding", () => ({ usePlatformSchema: () => ({ data: { onboardingCompleted: true } }) }));
vi.mock("./api/cost", () => ({
  useCostRoi: () => ({ data: { run_count: 0, roi_percentage: 0, llm_cost_usd: 0 } }),
}));
vi.mock("./api/liveEvents", () => ({
  LiveEventsProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("./console/workstreams/WorkstreamChat", () => ({ default: () => <div>chat fixture</div> }));
vi.mock("./console/widgets/WidgetHost", () => ({ default: () => null }));
vi.mock("./console/pages/registry", () => ({
  resolvePage: (key: string) => {
    if (!["platform:docs", "platform:not-found", "pentest:assessments", "xray"].includes(key)) return null;
    return {
      title: key === "platform:docs" ? "docs" : key === "platform:not-found" ? "Page Not Found" : key === "xray" ? "x-ray" : "Agent Endpoint Test",
      render: (props: ModulePageProps) => (
        <div
          data-testid="page-fixture"
          data-registry-key={key}
          data-window-id={props.windowId}
          data-entity-id={props.investigationId ?? ""}
        >
          <span data-testid="page-section">{props.section ?? ""}</span>
          <button type="button" onClick={props.onMinimize}>minimize page</button>
          <button type="button" onClick={props.onBack}>close page</button>
          {key === "pentest:assessments" ? (
            <>
              <button
                type="button"
                onClick={() => props.onNavigate("assessments:results:run-42")}
              >
                select run
              </button>
              <button
                type="button"
                onClick={() => props.onNavigate("assessments:results:run-42:attempt-7")}
              >
                select attempt
              </button>
            </>
          ) : null}
        </div>
      ),
    };
  },
}));
vi.mock("./console/IntakeWizard", () => ({ default: () => null }));
vi.mock("./console/LeftRail", () => ({
  default: ({ moduleId, onOpenPage }: {
    moduleId: string;
    onOpenPage: (module: string, section: string, label: string) => void;
  }) => (
    <>
      <span data-testid="rail-module">{moduleId}</span>
      <button type="button" onClick={() => onOpenPage("platform", "docs", "docs")}>open docs</button>
      <button
        type="button"
        onClick={() => onOpenPage("pentest", "assessments:target", "assessments")}
      >
        open assessments
      </button>
    </>
  ),
}));
vi.mock("./console/Login", () => ({ default: () => <div>login fixture</div> }));
vi.mock("./console/NotificationsCenter", () => ({ default: () => null }));
vi.mock("./console/SettingsOverlay", () => ({ default: () => <div data-testid="settings-fixture" /> }));
vi.mock("./console/toast", () => ({ ToastViewport: () => null, clearToasts: () => {} }));
vi.mock("./console/CommandPalette", () => ({ default: () => null }));
vi.mock("./console/wizards", () => ({ resolveWizard: () => null }));

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: { total: 0, items: [] } }), {
    headers: { "content-type": "application/json" },
  })));
  window.history.replaceState(null, "", "/");
  vi.stubGlobal("matchMedia", vi.fn((media: string) => ({
    media,
    matches: false,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })));
});

afterEach(() => {
  cleanup();
  for (const client of queryClients.splice(0)) client.clear();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

function expectSection(section: string): void {
  expect(screen.getByTestId("page-section").textContent).toBe(section);
}

function expectChatRoute(): void {
  const params = new URLSearchParams(window.location.search);
  expect(params.get("page")).toBeNull();
  expect(params.get("module")).toBeTruthy();
  expect(params.get("workstream")).toBeTruthy();
  expect(screen.getByText("chat fixture")).toBeTruthy();
  expect(screen.queryByTestId("page-fixture")).toBeNull();
}

describe("console page browser history", () => {
  it("retains an ICUHUB email capability across a reload before connector consumption", async () => {
    window.history.replaceState(
      null,
      "",
      "/?settings=icuhub&icuhub_auth=verify#token=email-capability&request_id=opaque-request",
    );

    const first = renderApp();
    expect(await screen.findByTestId("settings-fixture")).toBeTruthy();
    expect(window.location.search).toContain("settings=icuhub");
    expect(window.location.search).toContain("icuhub_auth=verify");
    expect(window.location.search).toContain("module=");
    expect(window.location.search).toContain("workstream=");
    expect(window.location.hash).toBe("#token=email-capability&request_id=opaque-request");
    first.unmount();

    renderApp();
    expect(await screen.findByTestId("settings-fixture")).toBeTruthy();
    expect(window.location.search).toContain("settings=icuhub");
    expect(window.location.search).toContain("icuhub_auth=verify");
    expect(window.location.search).toContain("module=");
    expect(window.location.search).toContain("workstream=");
    expect(window.location.hash).toBe("#token=email-capability&request_id=opaque-request");
  });

  it("restores a registered initial route with stage, run, attempt, and entity", () => {
    window.history.replaceState(
      null,
      "",
      "/?module=pentest&page=pentest%3Aassessments&section=assessments%3Aresults%3Arun-42%3Aattempt-7&entity=endpoint-9",
    );

    renderApp();

    expectSection("assessments:results:run-42:attempt-7");
    expect(screen.getByTestId("page-fixture").getAttribute("data-entity-id")).toBe("endpoint-9");
    expect(screen.getByTestId("rail-module").textContent).toBe("pentest");
    expect(screen.queryByText("chat fixture")).toBeNull();
    expect(window.location.search).toContain("page=pentest%3Aassessments");
  });

  it("replaces a phantom investigation deep link with Page Not Found instead of rendering its cockpit", async () => {
    window.history.replaceState(
      null,
      "",
      "/?module=vr&page=xray&section=overview&entity=00000000-0000-0000-0000-000000000000",
    );

    renderApp();

    await waitFor(() => expect(screen.getByTestId("page-fixture").getAttribute("data-registry-key")).toBe("platform:not-found"));
    expect(window.location.search).not.toContain("00000000");
    expect(window.location.search).toContain("page=platform%3Anot-found");
    expect(screen.queryByText("chat fixture")).toBeNull();
  });

  it("replaces an unknown page key with Page Not Found in the UI and URL", async () => {
    window.history.replaceState(null, "", "/?module=vr&page=not-a-real-page&section=bogus");

    renderApp();

    await waitFor(() => expect(screen.getByTestId("page-fixture").getAttribute("data-registry-key")).toBe("platform:not-found"));
    expect(window.location.search).toContain("page=platform%3Anot-found");
    expect(window.location.search).not.toContain("not-a-real-page");
    expect(window.location.search).not.toContain("bogus");
    expect(screen.queryByText("chat fixture")).toBeNull();
  });

  it("pushes section selections and browser back restores the attempt and selected run", async () => {
    window.history.replaceState(
      null,
      "",
      "/?module=pentest&page=pentest%3Aassessments&section=assessments%3Atarget",
    );
    renderApp();
    const initialLength = window.history.length;
    const windowId = screen.getByTestId("page-fixture").getAttribute("data-window-id");

    fireEvent.click(screen.getByRole("button", { name: "select run" }));
    expectSection("assessments:results:run-42");
    expect(window.history.length).toBe(initialLength + 1);
    fireEvent.click(screen.getByRole("button", { name: "select attempt" }));
    expectSection("assessments:results:run-42:attempt-7");
    expect(window.history.length).toBe(initialLength + 2);
    fireEvent.click(screen.getByRole("button", { name: "select run" }));
    expectSection("assessments:results:run-42");
    expect(window.history.length).toBe(initialLength + 3);

    act(() => window.history.back());
    await waitFor(() => expectSection("assessments:results:run-42:attempt-7"));
    expect(window.location.search).toContain("attempt-7");
    expect(screen.getByTestId("page-fixture").getAttribute("data-window-id")).toBe(windowId);

    act(() => window.history.back());
    await waitFor(() => expectSection("assessments:results:run-42"));
    expect(window.location.search).not.toContain("attempt-7");
    expect(screen.getByTestId("page-fixture").getAttribute("data-window-id")).toBe(windowId);

    act(() => window.history.back());
    await waitFor(() => expectSection("assessments:target"));
    expect(window.location.search).not.toContain("run-42");
  });

  it("canonical-chat back hides the active page and forward restores its existing window", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "docs" }));
    expect(screen.getByTestId("page-fixture").getAttribute("data-registry-key")).toBe("platform:docs");
    const windowId = screen.getByTestId("page-fixture").getAttribute("data-window-id");

    act(() => window.history.back());
    await waitFor(expectChatRoute);

    act(() => window.history.forward());
    await waitFor(() => expect(screen.queryByTestId("page-fixture")).not.toBeNull());
    expect(screen.getByTestId("page-fixture").getAttribute("data-window-id")).toBe(windowId);
    expect(window.location.search).toContain("page=platform%3Adocs");

    fireEvent.click(screen.getByRole("button", { name: "close page" }));
    expectChatRoute();
    act(() => window.history.back());
    await waitFor(() => expect(screen.queryByTestId("page-fixture")).not.toBeNull());
    expect(screen.getByTestId("page-fixture").getAttribute("data-registry-key")).toBe("platform:docs");
    expect(screen.getByTestId("page-fixture").getAttribute("data-window-id")).toBe(windowId);
  });

  it("returns to chat without a dock and restores the same focused page", () => {
    window.history.replaceState(null, "", "/?module=platform&page=platform%3Adocs&section=docs");
    renderApp();
    const windowId = screen.getByTestId("page-fixture").getAttribute("data-window-id");

    fireEvent.click(screen.getByRole("button", { name: "minimize page" }));
    expectChatRoute();
    expect(document.querySelector(".shell-dock")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "docs" }));
    expect(window.location.search).toContain("page=platform%3Adocs");
    expect(screen.getByTestId("page-fixture").getAttribute("data-window-id")).toBe(windowId);
    expect(document.querySelectorAll(".workstream-surface")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "close page" }));
    expectChatRoute();
  });
});
